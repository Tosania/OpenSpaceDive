/**
 * Asynchronous 60/120 FPS canvas overlay — never blocks or delays input dispatch.
 * Visual grammar:
 *  - candidate: dashed blue ring
 *  - confirmed: solid cyan ring + smooth quadratic-Bezier flight arc
 *  - click_pulse: expanding crisp ripple
 *  - watch_roi: amber dashed rectangle with pulsing corner ticks
 *  - anchor: emerald dashed ring showing the user's pointer reference
 */
export class OverlayCanvas {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext("2d", { alpha: true, desynchronized: true }) || canvas.getContext("2d");
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.candidate = null;
    this.confirmed = null;
    this.anchor = null;
    this.watchRoi = null;
    this.pulses = [];
    this.flight = null;
    this.lastCursor = null;
    this.rafId = null;
    this.hasDrawnContent = false;

    this.loop = this.loop.bind(this);
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  hasActiveCues() {
    return Boolean(
      this.watchRoi ||
        this.anchor ||
        this.candidate ||
        this.flight ||
        this.confirmed ||
        this.pulses.length > 0,
    );
  }

  schedule() {
    if (this.rafId === null) {
      this.rafId = requestAnimationFrame(this.loop);
    }
  }

  resize() {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
    this.canvas.style.width = `${window.innerWidth}px`;
    this.canvas.style.height = `${window.innerHeight}px`;
    this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    if (this.hasActiveCues() || this.hasDrawnContent) {
      this.schedule();
    }
  }

  applyCue(cue) {
    const now = performance.now();
    switch (cue.kind) {
      case "clear":
        this.candidate = null;
        this.confirmed = null;
        this.watchRoi = null;
        this.flight = null;
        break;
      case "candidate":
        this.candidate = { x: cue.x, y: cue.y, label: cue.label, expires: now + 3000 };
        break;
      case "confirmed":
        if (this.lastCursor) {
          this.flight = {
            x0: this.lastCursor.x,
            y0: this.lastCursor.y,
            x1: cue.x,
            y1: cue.y,
            start: now,
            dur: 220,
          };
        }
        this.lastCursor = { x: cue.x, y: cue.y };
        this.confirmed = { x: cue.x, y: cue.y, label: cue.label, expires: now + 1800 };
        this.candidate = null;
        break;
      case "click_pulse":
        this.lastCursor = { x: cue.x, y: cue.y };
        this.pulses.push({ x: cue.x, y: cue.y, start: now, dur: 420 });
        break;
      case "watch_roi":
        this.watchRoi = { roi: cue.roi, label: cue.label || "等待变化", start: now };
        break;
      case "anchor":
        this.anchor = { x: cue.x, y: cue.y, expires: now + 6000 };
        break;
      default:
        return;
    }
    if (this.hasActiveCues() || this.hasDrawnContent) {
      this.schedule();
    }
  }

  drawRing(x, y, r, color, dashed, label) {
    const ctx = this.ctx;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.5;
    if (dashed) ctx.setLineDash([6, 5]);
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    if (label) {
      ctx.font = '600 12px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      const pad = 6;
      const w = ctx.measureText(label).width + pad * 2;
      ctx.fillStyle = "rgba(15, 20, 28, 0.85)";
      ctx.beginPath();
      ctx.roundRect(x - w / 2, y + r + 8, w, 22, 6);
      ctx.fill();
      ctx.fillStyle = "#f8fafc";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(label, x, y + r + 19);
    }
    ctx.restore();
  }

  loop(now) {
    this.rafId = null;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);

    if (this.watchRoi) {
      const { roi, label, start } = this.watchRoi;
      const pulse = 0.4 + 0.3 * Math.sin((now - start) / 450);
      ctx.save();
      ctx.strokeStyle = `rgba(245, 158, 11, ${pulse.toFixed(2)})`;
      ctx.fillStyle = "rgba(245, 158, 11, 0.025)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 6]);
      ctx.fillRect(roi.x, roi.y, roi.w, roi.h);
      ctx.strokeRect(roi.x, roi.y, roi.w, roi.h);
      ctx.setLineDash([]);
      ctx.font = '600 11px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
      ctx.fillStyle = "rgba(245, 158, 11, 0.85)";
      ctx.fillText(label, roi.x + 6, Math.max(14, roi.y + 16));
      ctx.restore();
    }

    if (this.anchor && now < this.anchor.expires) {
      this.drawRing(this.anchor.x, this.anchor.y, 18, "rgba(16, 185, 129, 0.9)", true, "指代位置");
    } else if (this.anchor) {
      this.anchor = null;
    }

    if (this.candidate && now < this.candidate.expires) {
      this.drawRing(this.candidate.x, this.candidate.y, 20, "rgba(96, 165, 250, 0.92)", true, this.candidate.label);
    } else if (this.candidate) {
      this.candidate = null;
    }

    if (this.flight) {
      const t = Math.min(1, (now - this.flight.start) / this.flight.dur);
      const { x0, y0, x1, y1 } = this.flight;
      const mx = (x0 + x1) / 2;
      const my = (y0 + y1) / 2 - Math.min(90, Math.hypot(x1 - x0, y1 - y0) * 0.22);
      const ease = 1 - Math.pow(1 - t, 3);
      const px = (1 - ease) * (1 - ease) * x0 + 2 * (1 - ease) * ease * mx + ease * ease * x1;
      const py = (1 - ease) * (1 - ease) * y0 + 2 * (1 - ease) * ease * my + ease * ease * y1;

      ctx.save();
      ctx.strokeStyle = `rgba(56, 189, 248, ${(1 - t * 0.8).toFixed(2)})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.quadraticCurveTo(mx, my, px, py);
      ctx.stroke();
      ctx.fillStyle = "#38bdf8";
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      if (t >= 1) this.flight = null;
    }

    if (this.confirmed && now < this.confirmed.expires) {
      this.drawRing(this.confirmed.x, this.confirmed.y, 16, "rgba(34, 211, 238, 0.95)", false, this.confirmed.label);
    } else if (this.confirmed) {
      this.confirmed = null;
    }

    this.pulses = this.pulses.filter((p) => {
      const t = (now - p.start) / p.dur;
      if (t >= 1) return false;
      const r = 8 + t * 30;
      ctx.save();
      ctx.strokeStyle = `rgba(34, 211, 238, ${(1 - t).toFixed(2)})`;
      ctx.lineWidth = 3 * (1 - t);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
      return true;
    });

    this.hasDrawnContent = this.hasActiveCues();
    if (this.hasDrawnContent) {
      this.schedule();
    }
  }
}
