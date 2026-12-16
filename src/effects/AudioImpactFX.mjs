/* SPDX-License-Identifier: GPL-3.0-only */
import { clamp } from "../core/config.mjs";

/**
 * Lightweight audio-only impact layer. It is deliberately independent from
 * interface animation and the user's Reduce interface motion preference.
 */
export class AudioImpactFX {
  constructor() {
    this.rings = [];
    this.streaks = [];
    this.lastBeatAt = -Infinity;
    this.lastFluxAt = -Infinity;
  }

  addImpact(x, y, width, height, strength, time, quality = "balanced") {
    const maxRings = quality === "performance" ? 3 : 5;
    const maxStreaks = quality === "performance" ? 10 : quality === "high" ? 22 : 16;
    if (this.rings.length < maxRings) {
      this.rings.push({ x, y, age: 0, life: 0.52, strength, maxRadius: Math.min(width, height) * (0.23 + strength * 0.14) });
    }
    const count = quality === "performance" ? 5 : 8;
    for (let i = 0; i < count && this.streaks.length < maxStreaks; i += 1) {
      const angle = (Math.PI * 2 * i) / count + (i % 2 ? 0.12 : -0.12);
      this.streaks.push({ x, y, angle, age: 0, life: 0.22 + (i % 3) * 0.035, length: 16 + strength * 42 + (i % 4) * 7, width: 0.8 + strength * 1.3 });
    }
    this.lastBeatAt = time;
  }

  draw(ctx, state, time, width, height) {
    if (!ctx || !width || !height || state.settings?.audioImpactFx === false) return;

    const impulse = clamp(Math.max(state.motionImpulse || 0, state.beatPulse || 0));
    const flux = clamp(state.spectralFlux || 0);
    const energy = clamp(state.energy || 0);
    const quality = state.settings?.quality || "balanced";
    const x = width * 0.5;
    const y = height * 0.505;

    // Beat transients create the main impact. Fast spectral changes can add a
    // quieter secondary hit, but only while the source has real energy.
    if (impulse > 0.76 && time - this.lastBeatAt > 150) {
      this.addImpact(x, y, width, height, clamp(impulse * (0.55 + energy * 0.45)), time, quality);
    } else if (energy > 0.06 && flux > 0.46 && time - this.lastFluxAt > 360) {
      this.addImpact(x, y, width, height, clamp(flux * 0.72), time, quality);
      this.lastFluxAt = time;
    }

    if (!this.rings.length && !this.streaks.length) return;
    ctx.save();
    ctx.globalCompositeOperation = "screen";

    for (let i = this.rings.length - 1; i >= 0; i -= 1) {
      const ring = this.rings[i];
      ring.age += 1 / Math.max(24, state.settings?.quality === "performance" ? 36 : 48);
      const progress = clamp(ring.age / ring.life);
      if (progress >= 1) {
        this.rings.splice(i, 1);
        continue;
      }
      const radius = 10 + ring.maxRadius * (progress * (1.12 - progress * 0.12));
      const alpha = (1 - progress) * (0.16 + ring.strength * 0.28);
      ctx.globalAlpha = alpha;
      ctx.lineWidth = 1.1 + ring.strength * 2.1;
      ctx.strokeStyle = "#85eee2";
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.55;
      ctx.lineWidth = Math.max(0.7, ctx.lineWidth * 0.45);
      ctx.strokeStyle = "#ff9dcc";
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, radius * 0.84, 0, Math.PI * 2);
      ctx.stroke();
    }

    for (let i = this.streaks.length - 1; i >= 0; i -= 1) {
      const streak = this.streaks[i];
      streak.age += 1 / Math.max(24, state.settings?.quality === "performance" ? 36 : 48);
      const progress = clamp(streak.age / streak.life);
      if (progress >= 1) {
        this.streaks.splice(i, 1);
        continue;
      }
      const inner = 24 + progress * 24;
      const outer = inner + streak.length * (1 - progress * 0.4);
      const cos = Math.cos(streak.angle);
      const sin = Math.sin(streak.angle);
      ctx.globalAlpha = (1 - progress) * 0.48;
      ctx.strokeStyle = i % 3 === 0 ? "#ff9dcc" : "#85eee2";
      ctx.lineWidth = streak.width * (1 - progress * 0.45);
      ctx.beginPath();
      ctx.moveTo(x + cos * inner, y + sin * inner);
      ctx.lineTo(x + cos * outer, y + sin * outer);
      ctx.stroke();
    }
    ctx.restore();
  }

  reset() {
    this.rings.length = 0;
    this.streaks.length = 0;
    this.lastBeatAt = -Infinity;
    this.lastFluxAt = -Infinity;
  }
}
