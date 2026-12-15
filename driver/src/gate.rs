use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum GateState {
    Open,
    SoftPaused,
    Yielded,
    Stopped,
}

#[derive(Debug, Clone)]
pub struct WriteGate {
    epoch: u64,
    state: GateState,
}

impl Default for WriteGate {
    fn default() -> Self {
        Self {
            epoch: 1,
            state: GateState::Open,
        }
    }
}

impl WriteGate {
    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn state(&self) -> GateState {
        self.state
    }

    pub fn set_epoch(&mut self, next: u64) -> u64 {
        if next > self.epoch {
            self.epoch = next;
        }
        self.epoch
    }

    pub fn pause(&mut self) {
        if self.state == GateState::Open {
            self.state = GateState::SoftPaused;
        }
    }

    /// Only reopens from soft pause; cannot bypass user yield or emergency stop.
    pub fn resume(&mut self) -> Result<(), (&'static str, &'static str)> {
        match self.state {
            GateState::SoftPaused | GateState::Open => {
                self.state = GateState::Open;
                Ok(())
            }
            GateState::Yielded => Err(("GATE_YIELDED", "must call yield_clear after user takeover")),
            GateState::Stopped => Err(("GATE_STOPPED", "must call yield_clear after emergency stop")),
        }
    }

    pub fn yield_to_user(&mut self) {
        if self.state != GateState::Stopped {
            self.state = GateState::Yielded;
        }
    }

    pub fn emergency_stop(&mut self) -> u64 {
        self.epoch += 1;
        self.state = GateState::Stopped;
        self.epoch
    }

    pub fn clear_yield(&mut self, next_epoch: u64) -> Result<u64, (&'static str, &'static str)> {
        if next_epoch < self.epoch {
            return Err(("STALE_EPOCH", "yield_clear epoch is older than current epoch"));
        }
        self.epoch = next_epoch;
        self.state = GateState::Open;
        Ok(self.epoch)
    }

    pub fn check_write(&self, req_epoch: u64) -> Result<(), (&'static str, String)> {
        if req_epoch < self.epoch {
            return Err((
                "STALE_EPOCH",
                format!("request epoch {req_epoch} is older than current {}", self.epoch),
            ));
        }
        match self.state {
            GateState::Open => Ok(()),
            GateState::SoftPaused => Err(("GATE_PAUSED", "write gate is soft-paused".into())),
            GateState::Yielded => Err(("GATE_YIELDED", "user currently holds control".into())),
            GateState::Stopped => Err(("GATE_STOPPED", "driver is emergency-stopped".into())),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_stale_epoch_and_enforces_yield_clear() {
        let mut gate = WriteGate::default();
        assert!(gate.check_write(1).is_ok());
        gate.pause();
        assert_eq!(gate.check_write(1).unwrap_err().0, "GATE_PAUSED");
        assert!(gate.resume().is_ok());
        gate.yield_to_user();
        assert_eq!(gate.resume().unwrap_err().0, "GATE_YIELDED");
        let e = gate.emergency_stop();
        assert_eq!(e, 2);
        assert_eq!(gate.clear_yield(1).unwrap_err().0, "STALE_EPOCH");
        assert!(gate.clear_yield(2).is_ok());
        assert_eq!(gate.check_write(1).unwrap_err().0, "STALE_EPOCH");
        assert!(gate.check_write(2).is_ok());
    }
}
