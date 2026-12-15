use std::time::{Duration, Instant};

use crate::protocol::Rect;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FrameDecision {
    /// Emits frame along with bounding box of changed pixels (`None` for first/resized frame).
    Changed(Option<Rect>),
    /// Nothing changed, but heartbeat interval elapsed (emit with `changed_rect = {0,0,0,0}`).
    Heartbeat,
    /// Identical frame within heartbeat interval; skip notifying renderer/core.
    Skip,
}

/// Fast cell-center grayscale grid diff with periodic heartbeat (adapted from freefall's FrameGate).
pub struct FrameGate {
    cell: u32,
    threshold: u8,
    heartbeat: Duration,
    last_w: u32,
    last_h: u32,
    cols: u32,
    rows: u32,
    prev: Vec<u8>,
    last_emit: Option<Instant>,
}

impl FrameGate {
    pub fn new(cell: u32, threshold: u8, heartbeat_ms: u64) -> Self {
        Self {
            cell: cell.max(4),
            threshold,
            heartbeat: Duration::from_millis(heartbeat_ms.max(100)),
            last_w: 0,
            last_h: 0,
            cols: 0,
            rows: 0,
            prev: Vec::new(),
            last_emit: None,
        }
    }

    pub fn evaluate(
        &mut self,
        pixels: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        is_bgra: bool,
        now: Instant,
    ) -> FrameDecision {
        if width == 0 || height == 0 {
            return FrameDecision::Skip;
        }
        let cols = width.div_ceil(self.cell);
        let rows = height.div_ceil(self.cell);
        let mut grid = Vec::with_capacity((cols * rows) as usize);

        for r in 0..rows {
            let y = (r * self.cell + self.cell / 2).min(height - 1);
            let row_off = (y as usize) * stride;
            for c in 0..cols {
                let x = (c * self.cell + self.cell / 2).min(width - 1);
                let off = row_off + (x as usize) * 4;
                let luma = if off + 2 < pixels.len() {
                    let (red, green, blue) = if is_bgra {
                        (pixels[off + 2], pixels[off + 1], pixels[off])
                    } else {
                        (pixels[off], pixels[off + 1], pixels[off + 2])
                    };
                    ((77u32 * red as u32 + 150u32 * green as u32 + 29u32 * blue as u32) >> 8) as u8
                } else {
                    0
                };
                grid.push(luma);
            }
        }

        if width != self.last_w || height != self.last_h || self.prev.len() != grid.len() {
            self.last_w = width;
            self.last_h = height;
            self.cols = cols;
            self.rows = rows;
            self.prev = grid;
            self.last_emit = Some(now);
            return FrameDecision::Changed(None);
        }

        let mut min_c = u32::MAX;
        let mut min_r = u32::MAX;
        let mut max_c = 0u32;
        let mut max_r = 0u32;
        let mut changed = false;

        for (idx, (&a, &b)) in self.prev.iter().zip(grid.iter()).enumerate() {
            if a.abs_diff(b) >= self.threshold {
                let r = (idx as u32) / cols;
                let c = (idx as u32) % cols;
                min_c = min_c.min(c);
                min_r = min_r.min(r);
                max_c = max_c.max(c);
                max_r = max_r.max(r);
                changed = true;
            }
        }

        if changed {
            self.prev = grid;
            self.last_emit = Some(now);
            let x = min_c * self.cell;
            let y = min_r * self.cell;
            let x2 = ((max_c + 1) * self.cell).min(width);
            let y2 = ((max_r + 1) * self.cell).min(height);
            return FrameDecision::Changed(Some(Rect {
                x,
                y,
                w: x2.saturating_sub(x),
                h: y2.saturating_sub(y),
            }));
        }

        if self
            .last_emit
            .map(|t| now.duration_since(t) >= self.heartbeat)
            .unwrap_or(true)
        {
            self.last_emit = Some(now);
            return FrameDecision::Heartbeat;
        }
        FrameDecision::Skip
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_local_change_skips_duplicate_and_emits_heartbeat() {
        let mut gate = FrameGate::new(16, 10, 1000);
        let t0 = Instant::now();
        let mut buf = vec![0u8; 64 * 64 * 4];
        assert_eq!(gate.evaluate(&buf, 64, 64, 256, false, t0), FrameDecision::Changed(None));
        assert_eq!(
            gate.evaluate(&buf, 64, 64, 256, false, t0 + Duration::from_millis(100)),
            FrameDecision::Skip
        );
        assert_eq!(
            gate.evaluate(&buf, 64, 64, 256, false, t0 + Duration::from_millis(1100)),
            FrameDecision::Heartbeat
        );
        // Flip cell (2, 1) -> center (40, 24)
        let off = 24 * 256 + 40 * 4;
        buf[off] = 255;
        buf[off + 1] = 255;
        buf[off + 2] = 255;
        assert_eq!(
            gate.evaluate(&buf, 64, 64, 256, false, t0 + Duration::from_millis(1200)),
            FrameDecision::Changed(Some(Rect {
                x: 32,
                y: 16,
                w: 16,
                h: 16
            }))
        );
    }
}
