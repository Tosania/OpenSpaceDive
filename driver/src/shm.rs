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

    pub fn decode_from(buf: &[u8]) -> Option<Self> {
        if buf.len() < SHM_HEADER_BYTES {
            return None;
        }
        let u32_at = |o: usize| -> Option<u32> { Some(u32::from_le_bytes(buf[o..o + 4].try_into().ok()?)) };
        let u64_at = |o: usize| -> Option<u64> { Some(u64::from_le_bytes(buf[o..o + 8].try_into().ok()?)) };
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
}
