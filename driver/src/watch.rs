use std::time::{Duration, Instant};

use crate::protocol::{Rect, WatchAddParams, WatchOnHit, WatchPredicate};

#[derive(Debug, Clone)]
struct ActiveWatch {
    watch_id: String,
    epoch: u64,
    roi: Rect,
    predicate: WatchPredicate,
    expires_at: Instant,
    on_hit: Option<WatchOnHit>,
    baseline_luma: Option<Vec<u8>>,
    streak: u32,
}

#[derive(Debug, Clone)]
pub struct WatchHit {
    pub watch_id: String,
    pub epoch: u64,
    pub metric: f32,
    pub on_hit: Option<WatchOnHit>,
}

#[derive(Debug, Default)]
pub struct WatchEvalResult {
    pub hits: Vec<WatchHit>,
    pub expired: Vec<String>,
}

/// One-shot ROI monitor (frame diff / mean color / consecutive frame confirmation).
#[derive(Debug, Default)]
pub struct WatchRegistry {
    watches: Vec<ActiveWatch>,
}

impl WatchRegistry {
    pub fn add(&mut self, spec: WatchAddParams, now: Instant) {
        self.watches.retain(|w| w.watch_id != spec.watch_id);
        let ttl = Duration::from_millis(spec.ttl_ms.clamp(50, 600_000));
        self.watches.push(ActiveWatch {
            watch_id: spec.watch_id,
            epoch: spec.epoch,
            roi: spec.roi,
            predicate: spec.predicate,
            expires_at: now + ttl,
            on_hit: spec.on_hit,
            baseline_luma: None,
            streak: 0,
        });
    }

    pub fn cancel(&mut self, watch_id: &str) -> bool {
        let before = self.watches.len();
        self.watches.retain(|w| w.watch_id != watch_id);
        self.watches.len() != before
    }

    pub fn clear_all(&mut self) {
        self.watches.clear();
    }

    pub fn drain_expired(&mut self, now: Instant) -> Vec<String> {
        let mut expired = Vec::new();
        self.watches.retain(|w| {
            if now >= w.expires_at {
                expired.push(w.watch_id.clone());
                false
            } else {
                true
            }
        });
        expired
    }

    pub fn evaluate_frame(
        &mut self,
        pixels: &[u8],
        width: u32,
        height: u32,
        stride: usize,
        is_bgra: bool,
        now: Instant,
    ) -> WatchEvalResult {
        let mut out = WatchEvalResult::default();
        let mut keep = Vec::with_capacity(self.watches.len());

        for mut w in self.watches.drain(..) {
            if now >= w.expires_at {
                out.expired.push(w.watch_id);
                continue;
            }
            let x0 = w.roi.x.min(width);
            let y0 = w.roi.y.min(height);
            let x1 = (w.roi.x.saturating_add(w.roi.w)).min(width);
            let y1 = (w.roi.y.saturating_add(w.roi.h)).min(height);
            if x1 <= x0 || y1 <= y0 {
                keep.push(w);
                continue;
            }

            let (matched, metric, required) = match &w.predicate {
                WatchPredicate::FrameDiff {
                    threshold,
                    consecutive_frames,
                } => {
                    let count = ((x1 - x0) * (y1 - y0)) as usize;
                    let mut luma = Vec::with_capacity(count);
                    for y in y0..y1 {
                        let row = (y as usize) * stride;
                        for x in x0..x1 {
                            let off = row + (x as usize) * 4;
                            if off + 3 >= pixels.len() {
                                continue;
                            }
                            let (r, g, b) = if is_bgra {
                                (pixels[off + 2], pixels[off + 1], pixels[off])
                            } else {
                                (pixels[off], pixels[off + 1], pixels[off + 2])
                            };
                            let y_val = ((77u32 * r as u32 + 150u32 * g as u32 + 29u32 * b as u32)
                                >> 8) as u8;
                            luma.push(y_val);
                        }
                    }
                    // Compare against the initial baseline frame of the watch (not the immediately
                    // preceding frame), so both one-frame popups and gradual fade-ins satisfy
                    // consecutive_frames >= 2 once the region diverges from baseline.
                    let (matched, diff) = if let Some(base) = &w.baseline_luma {
                        if base.len() == luma.len() && !luma.is_empty() {
                            let sum: u64 = base
                                .iter()
                                .zip(luma.iter())
                                .map(|(a, b)| a.abs_diff(*b) as u64)
                                .sum();
                            let d = sum as f32 / luma.len() as f32;
                            (d >= *threshold, d)
                        } else {
                            (false, 0.0)
                        }
                    } else {
                        w.baseline_luma = Some(luma);
                        (false, 0.0)
                    };
                    (matched, diff, consecutive_frames.unwrap_or(1).max(1))
                }
                WatchPredicate::MeanColor {
                    r: rr,
                    g: rg,
                    b: rb,
                    consecutive_frames,
                } => {
                    let mut sr = 0u64;
                    let mut sg = 0u64;
                    let mut sb = 0u64;
                    let mut n = 0u64;
                    for y in y0..y1 {
                        let row = (y as usize) * stride;
                        for x in x0..x1 {
                            let off = row + (x as usize) * 4;
                            if off + 3 >= pixels.len() {
                                continue;
                            }
                            let (r, g, b) = if is_bgra {
                                (pixels[off + 2], pixels[off + 1], pixels[off])
                            } else {
                                (pixels[off], pixels[off + 1], pixels[off + 2])
                            };
                            sr += r as u64;
                            sg += g as u64;
                            sb += b as u64;
                            n += 1;
                        }
                    }
                    if n == 0 {
                        (false, 0.0, consecutive_frames.unwrap_or(1).max(1))
                    } else {
                        let mr = (sr / n) as u8;
                        let mg = (sg / n) as u8;
                        let mb = (sb / n) as u8;
                        let ok = mr >= rr[0]
                            && mr <= rr[1]
                            && mg >= rg[0]
                            && mg <= rg[1]
                            && mb >= rb[0]
                            && mb <= rb[1];
                        (ok, mr as f32, consecutive_frames.unwrap_or(1).max(1))
                    }
                }
            };

            if matched {
                w.streak += 1;
                if w.streak >= required {
                    out.hits.push(WatchHit {
                        watch_id: w.watch_id,
                        epoch: w.epoch,
                        metric,
                        on_hit: w.on_hit,
                    });
                    continue; // one-shot
                }
            } else {
                w.streak = 0;
            }
            keep.push(w);
        }

        self.watches = keep;
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mean_color_fires_once_after_consecutive_frames() {
        let mut reg = WatchRegistry::default();
        let t0 = Instant::now();
        reg.add(
            WatchAddParams {
                watch_id: "popup".into(),
                epoch: 2,
                roi: Rect {
                    x: 0,
                    y: 0,
                    w: 2,
                    h: 2,
                },
                predicate: WatchPredicate::MeanColor {
                    r: [190, 255],
                    g: [0, 20],
                    b: [0, 20],
                    consecutive_frames: Some(2),
                },
                ttl_ms: 5000,
                on_hit: None,
            },
            t0,
        );
        // RGBA 2x2 solid red
        let red = vec![220, 5, 5, 255].repeat(4);
        assert!(reg.evaluate_frame(&red, 2, 2, 8, false, t0).hits.is_empty());
        let r2 = reg.evaluate_frame(&red, 2, 2, 8, false, t0 + Duration::from_millis(16));
        assert_eq!(r2.hits.len(), 1);
        assert_eq!(r2.hits[0].watch_id, "popup");
        // Removed after firing once.
        assert!(reg
            .evaluate_frame(&red, 2, 2, 8, false, t0 + Duration::from_millis(32))
            .hits
            .is_empty());
    }

    #[test]
    fn frame_diff_uses_baseline_for_instant_and_gradual_changes_and_drains_expired() {
        let mut reg = WatchRegistry::default();
        let t0 = Instant::now();
        reg.add(
            WatchAddParams {
                watch_id: "instant".into(),
                epoch: 1,
                roi: Rect { x: 0, y: 0, w: 2, h: 2 },
                predicate: WatchPredicate::FrameDiff {
                    threshold: 20.0,
                    consecutive_frames: Some(2),
                },
                ttl_ms: 5000,
                on_hit: None,
            },
            t0,
        );
        let dark = vec![10, 10, 10, 255].repeat(4);
        let bright = vec![200, 200, 200, 255].repeat(4);
        assert!(reg.evaluate_frame(&dark, 2, 2, 8, false, t0).hits.is_empty());
        // Single-frame jump: 1st bright frame is streak 1, 2nd identical bright frame must fire!
        assert!(reg.evaluate_frame(&bright, 2, 2, 8, false, t0 + Duration::from_millis(16)).hits.is_empty());
        let hit = reg.evaluate_frame(&bright, 2, 2, 8, false, t0 + Duration::from_millis(32));
        assert_eq!(hit.hits.len(), 1);
        assert_eq!(hit.hits[0].watch_id, "instant");

        reg.add(
            WatchAddParams {
                watch_id: "ttl".into(),
                epoch: 1,
                roi: Rect { x: 0, y: 0, w: 2, h: 2 },
                predicate: WatchPredicate::FrameDiff {
                    threshold: 50.0,
                    consecutive_frames: Some(2),
                },
                ttl_ms: 100,
                on_hit: None,
            },
            t0,
        );
        let exp = reg.drain_expired(t0 + Duration::from_millis(150));
        assert_eq!(exp, vec!["ttl"]);
    }
}
