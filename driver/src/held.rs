use std::time::{Duration, Instant};

use crate::protocol::{MouseButton, DEFAULT_HOLD_TTL_MS, MAX_HOLD_TTL_MS};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum HeldItem {
    Key(String),
    Mouse(MouseButton),
}

impl HeldItem {
    pub fn label(&self) -> String {
        match self {
            HeldItem::Key(c) => format!("key:{c}"),
            HeldItem::Mouse(b) => format!("mouse:{}", b.as_str()),
        }
    }
}

#[derive(Debug, Clone)]
struct Entry {
    item: HeldItem,
    expires_at: Instant,
}

fn clamp_ttl(ttl_ms: Option<u64>) -> Duration {
    let ms = ttl_ms.unwrap_or(DEFAULT_HOLD_TTL_MS).clamp(1, MAX_HOLD_TTL_MS);
    Duration::from_millis(ms)
}

/// Tracks every currently held mouse button and keyboard key with renewable TTLs.
/// Guarantees reverse-order release so modifiers are released cleanly after main keys.
#[derive(Debug, Default)]
pub struct HeldInputs {
    entries: Vec<Entry>,
}

impl HeldInputs {
    pub fn press(&mut self, item: HeldItem, ttl_ms: Option<u64>, now: Instant) -> bool {
        let expires_at = now + clamp_ttl(ttl_ms);
        if let Some(existing) = self.entries.iter_mut().find(|e| e.item == item) {
            existing.expires_at = expires_at;
            return false;
        }
        self.entries.push(Entry { item, expires_at });
        true
    }

    pub fn release(&mut self, item: &HeldItem) -> bool {
        if let Some(idx) = self.entries.iter().position(|e| &e.item == item) {
            self.entries.remove(idx);
            true
        } else {
            false
        }
    }

    pub fn renew(&mut self, item: &HeldItem, ttl_ms: u64, now: Instant) -> bool {
        if let Some(existing) = self.entries.iter_mut().find(|e| &e.item == item) {
            existing.expires_at = now + clamp_ttl(Some(ttl_ms));
            true
        } else {
            false
        }
    }

    pub fn drain_expired(&mut self, now: Instant) -> Vec<HeldItem> {
        let mut expired = Vec::new();
        let mut i = self.entries.len();
        while i > 0 {
            i -= 1;
            if self.entries[i].expires_at <= now {
                expired.push(self.entries.remove(i).item);
            }
        }
        expired
    }

    /// Mouse buttons first, then keyboard keys in reverse press order.
    pub fn take_all_reverse(&mut self) -> Vec<HeldItem> {
        let mut mice = Vec::new();
        let mut keys = Vec::new();
        for entry in self.entries.drain(..).rev() {
            match entry.item {
                HeldItem::Mouse(b) => mice.push(HeldItem::Mouse(b)),
                HeldItem::Key(k) => keys.push(HeldItem::Key(k)),
            }
        }
        mice.extend(keys);
        mice
    }

    pub fn labels(&self) -> Vec<String> {
        self.entries.iter().map(|e| e.item.label()).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expires_and_releases_in_reverse_order() {
        let mut held = HeldInputs::default();
        let t0 = Instant::now();
        held.press(HeldItem::Key("ShiftLeft".into()), Some(1000), t0);
        held.press(HeldItem::Key("KeyW".into()), Some(200), t0);
        held.press(HeldItem::Mouse(MouseButton::Left), Some(1000), t0);

        let expired = held.drain_expired(t0 + Duration::from_millis(250));
        assert_eq!(expired, vec![HeldItem::Key("KeyW".into())]);

        held.press(HeldItem::Key("KeyA".into()), Some(1000), t0);
        let all = held.take_all_reverse();
        assert_eq!(
            all,
            vec![
                HeldItem::Mouse(MouseButton::Left),
                HeldItem::Key("KeyA".into()),
                HeldItem::Key("ShiftLeft".into()),
            ]
        );
    }
}
