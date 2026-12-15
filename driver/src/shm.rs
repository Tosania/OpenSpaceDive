use std::fs::{File, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use crate::protocol::{Rect, PROTOCOL_VERSION};

pub const SHM_MAGIC: u32 = 0x4F53_4446; // "OSDF"
pub const SHM_HEADER_BYTES: usize = 64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u32)]
pub enum PixelFormat {
    Bgra8 = 1,
    Rgba8 = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FrameHeader {
    pub version: u32,
    pub seq: u64,
    pub timestamp_us: u64,
    pub width: u32,
    pub height: u32,
    pub format: PixelFormat,
    pub changed_rect: Rect,
    pub stride: u32,
}

impl FrameHeader {
    pub fn encode_into(&self, buf: &mut [u8]) -> bool {
        if buf.len() < SHM_HEADER_BYTES {
            return false;
        }
        buf[0..4].copy_from_slice(&SHM_MAGIC.to_le_bytes());
        buf[4..8].copy_from_slice(&self.version.to_le_bytes());
        buf[8..16].copy_from_slice(&self.seq.to_le_bytes());
        buf[16..24].copy_from_slice(&self.timestamp_us.to_le_bytes());
        buf[24..28].copy_from_slice(&self.width.to_le_bytes());
        buf[28..32].copy_from_slice(&self.height.to_le_bytes());
        buf[32..36].copy_from_slice(&(self.format as u32).to_le_bytes());
        buf[36..40].copy_from_slice(&self.changed_rect.x.to_le_bytes());
        buf[40..44].copy_from_slice(&self.changed_rect.y.to_le_bytes());
        buf[44..48].copy_from_slice(&self.changed_rect.w.to_le_bytes());
        buf[48..52].copy_from_slice(&self.changed_rect.h.to_le_bytes());
        buf[52..56].copy_from_slice(&self.stride.to_le_bytes());
        buf[56..64].fill(0);
        true
    }

    #[allow(dead_code)]
    pub fn decode_from(buf: &[u8]) -> Option<Self> {
        if buf.len() < SHM_HEADER_BYTES {
            return None;
        }
        let u32_at =
            |o: usize| -> Option<u32> { Some(u32::from_le_bytes(buf[o..o + 4].try_into().ok()?)) };
        let u64_at =
            |o: usize| -> Option<u64> { Some(u64::from_le_bytes(buf[o..o + 8].try_into().ok()?)) };
        if u32_at(0)? != SHM_MAGIC || u32_at(4)? != PROTOCOL_VERSION {
            return None;
        }
        let seq = u64_at(8)?;
        if seq & 1 == 1 {
            return None;
        }
        let format = match u32_at(32)? {
            1 => PixelFormat::Bgra8,
            2 => PixelFormat::Rgba8,
            _ => return None,
        };
        Some(Self {
            version: PROTOCOL_VERSION,
            seq,
            timestamp_us: u64_at(16)?,
            width: u32_at(24)?,
            height: u32_at(28)?,
            format,
            changed_rect: Rect {
                x: u32_at(36)?,
                y: u32_at(40)?,
                w: u32_at(44)?,
                h: u32_at(48)?,
            },
            stride: u32_at(52)?,
        })
    }
}

#[cfg(unix)]
fn is_pid_alive(pid: u32) -> bool {
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    if pid == 0 || pid > i32::MAX as u32 {
        return false;
    }
    let rc = unsafe { kill(pid as i32, 0) };
    if rc == 0 {
        return true;
    }
    // EPERM (1) means the process exists under another user; treat as alive.
    io::Error::last_os_error().raw_os_error() == Some(1)
}

#[cfg(unix)]
fn cleanup_stale_slots(dir: &Path) {
    let my_pid = std::process::id();
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for ent in entries.flatten() {
        let name = ent.file_name();
        let Some(s) = name.to_str() else { continue };
        let Some(rest) = s.strip_prefix("openspacedive-frame-") else { continue };
        let Some(pid_str) = rest.strip_suffix(".shm") else { continue };
        let Ok(pid) = pid_str.parse::<u32>() else { continue };
        if pid != my_pid && !is_pid_alive(pid) {
            let _ = std::fs::remove_file(ent.path());
        }
    }
}

#[cfg(not(unix))]
fn cleanup_stale_slots(_dir: &Path) {}

/// Cross-platform latest-frame shared buffer file using an odd/even sequence lock
/// so Electron can read frames via OS page cache without a native C++ addon.
pub struct FrameSlot {
    path: PathBuf,
    file: File,
    seq: u64,
    packed: Vec<u8>,
}

impl FrameSlot {
    pub fn create_default() -> io::Result<Self> {
        let dir = std::env::temp_dir();
        cleanup_stale_slots(&dir);
        let path = dir.join(format!("openspacedive-frame-{}.shm", std::process::id()));
        Self::create_at(path)
    }

    pub fn create_at(path: PathBuf) -> io::Result<Self> {
        let mut opts = OpenOptions::new();
        opts.create(true).read(true).write(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let file = opts.open(&path)?;
        Ok(Self {
            path,
            file,
            seq: 0,
            packed: Vec::new(),
        })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    /// Writes a frame using odd-seq (writing) -> packed pixels -> even-seq (ready).
    /// Returns `(even_seq, total_bytes)`.
    pub fn write_frame(
        &mut self,
        pixels: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        format: PixelFormat,
        changed_rect: Rect,
        timestamp_us: u64,
    ) -> io::Result<(u64, usize)> {
        let row_bytes = (width as usize) * 4;
        let payload_len = row_bytes * (height as usize);
        let odd_seq = self.seq + 1;
        let even_seq = self.seq + 2;

        // 1. Mark header in-flight with odd seq.
        self.file.seek(SeekFrom::Start(8))?;
        self.file.write_all(&odd_seq.to_le_bytes())?;

        // 2. Write tightly packed pixel rows starting at offset 64.
        self.file.seek(SeekFrom::Start(SHM_HEADER_BYTES as u64))?;
        if stride == row_bytes && pixels.len() >= payload_len {
            self.file.write_all(&pixels[..payload_len])?;
        } else {
            self.packed.resize(payload_len, 0);
            for y in 0..(height as usize) {
                let src_off = y * stride;
                let dst_off = y * row_bytes;
                let avail = pixels.len().saturating_sub(src_off).min(row_bytes);
                if avail > 0 {
                    self.packed[dst_off..dst_off + avail]
                        .copy_from_slice(&pixels[src_off..src_off + avail]);
                }
            }
            self.file.write_all(&self.packed)?;
        }

        // 3. Publish complete header with even seq.
        let hdr = FrameHeader {
            version: PROTOCOL_VERSION,
            seq: even_seq,
            timestamp_us,
            width,
            height,
            format,
            changed_rect,
            stride: row_bytes as u32,
        };
        let mut hbuf = [0u8; SHM_HEADER_BYTES];
        hdr.encode_into(&mut hbuf);
        self.file.seek(SeekFrom::Start(0))?;
        self.file.write_all(&hbuf)?;
        self.file.flush()?;

        self.seq = even_seq;
        Ok((even_seq, SHM_HEADER_BYTES + payload_len))
    }
}

impl Drop for FrameSlot {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.path);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_even_seq_and_rejects_odd() {
        let mut buf = [0u8; SHM_HEADER_BYTES];
        let hdr = FrameHeader {
            version: PROTOCOL_VERSION,
            seq: 8,
            timestamp_us: 999,
            width: 1920,
            height: 1080,
            format: PixelFormat::Bgra8,
            changed_rect: Rect {
                x: 1,
                y: 2,
                w: 3,
                h: 4,
            },
            stride: 7680,
        };
        assert!(hdr.encode_into(&mut buf));
        assert_eq!(FrameHeader::decode_from(&buf), Some(hdr));
        buf[8] = 9;
        assert_eq!(FrameHeader::decode_from(&buf), None);
    }

    #[test]
    fn frame_slot_packs_stride_and_cleans_up() {
        let path = std::env::temp_dir().join(format!("osd-test-slot-{}.shm", std::process::id()));
        {
            let mut slot = FrameSlot::create_at(path.clone()).unwrap();
            // 2x2 with padded stride 12 (instead of 8)
            let pixels = [
                1, 2, 3, 4, 5, 6, 7, 8, 99, 99, 99, 99,
                9, 10, 11, 12, 13, 14, 15, 16, 99, 99, 99, 99,
            ];
            let (seq, total) = slot
                .write_frame(
                    &pixels,
                    2,
                    2,
                    12,
                    PixelFormat::Bgra8,
                    Rect { x: 0, y: 0, w: 2, h: 2 },
                    42,
                )
                .unwrap();
            assert_eq!(seq, 2);
            assert_eq!(total, SHM_HEADER_BYTES + 16);
            let bytes = std::fs::read(&path).unwrap();
            let hdr = FrameHeader::decode_from(&bytes).unwrap();
            assert_eq!(hdr.seq, 2);
            assert_eq!(hdr.stride, 8);
            assert_eq!(&bytes[64..80], &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16]);
        }
        assert!(!path.exists());
    }
}
