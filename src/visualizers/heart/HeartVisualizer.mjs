/* SPDX-License-Identifier: GPL-3.0-only */
import { paintWithGlow, stampHalo } from "../../render/softGlow.mjs";
import { clamp } from "../../core/config.mjs";
import { createBarState, updateBarState } from "../spectrum/SpectrumVisualizer.mjs";

const HEART_CENTER_Y = 2.538373785368556;
// Flowing strings run from both sides of the heart to the screen edges.
const WAVE_BANDS = 32;
const STRING_POINTS = 90;
const STRINGS = Object.freeze([
  Object.freeze({ waves: 14, speed: 7, width: 3.5, alpha: 1, height: 1 }),
  Object.freeze({ waves: 17, speed: 6, width: 2.5, alpha: 0.65, height: 0.88 }),
  Object.freeze({ waves: 20, speed: 5, width: 2, alpha: 0.45, height: 0.76 }),
  Object.freeze({ waves: 23, speed: 4, width: 1.5, alpha: 0.3, height: 0.64 })
]);
function heartPoint(angle) {
  const sine = Math.sin(angle);
  return {
    x: 16 * sine * sine * sine,
    y: -(13 * Math.cos(angle) - 5 * Math.cos(2 * angle) - 2 * Math.cos(3 * angle) - Math.cos(4 * angle))
  };
}

/** A beating, glowing heart with mirrored flowing strings. */
export class HeartVisualizer {
  constructor(ctx) {
    this.ctx = ctx;
    this.contour = [];
    this.wave = createBarState(WAVE_BANDS);
    this.time = 0;
  }

  drawStrings(cx, cy, scale, width, height, palette, beat, glow) {
    const { heights } = this.wave;
    const inner = 13 * scale;
    const span = Math.max(0, width * 0.5 - inner);
    const startY = cy - scale * 2;
    const paint = (target, blurScale) => {
    target.save();
    target.lineCap = "round";
    target.lineJoin = "round";
    target.strokeStyle = palette;
    target.shadowColor = "#ff4fae";
    STRINGS.forEach((string, stringIndex) => {
      target.beginPath();
      for (const side of [1, -1]) {
        for (let step = 0; step <= STRING_POINTS; step += 1) {
          const along = step / STRING_POINTS;
          // Bass moves the string near the heart, treble moves it near the edge.
          const position = along * (WAVE_BANDS - 1);
          const band = Math.floor(position);
          const level = heights[band] + ((heights[Math.min(WAVE_BANDS - 1, band + 1)] - heights[band]) * (position - band));
          const envelope = Math.pow(Math.max(0, Math.sin(Math.PI * along)), 0.8);
          const phase = along * string.waves - this.time * string.speed + stringIndex * 1.7;
          const y = startY + Math.sin(phase) * envelope * (0.05 + level) * height * 0.2 * string.height * (0.75 + beat * 0.5);
          const x = cx + side * (inner + along * span);
          if (step === 0) target.moveTo(x, y);
          else target.lineTo(x, y);
        }
      }
      target.lineWidth = string.width;
      target.globalAlpha = string.alpha;
      target.shadowBlur = (stringIndex ? 6 : 12 + beat * 22) * blurScale;
      target.stroke();
      // Light glow: one wide faint stroke under the leading string.
      if (glow === "light" && !stringIndex) {
        target.lineWidth = string.width * 4;
        target.globalAlpha = 0.16 + beat * 0.14;
        target.stroke();
      }
    });
    target.restore();
    };
    paintWithGlow(this.ctx, width, height, glow === "full", paint);
  }

  resize(samples = 192) {
    const count = Math.max(96, Math.floor(samples));
    const step = (Math.PI * 2) / count;
    this.contour = new Array(count);
    for (let index = 0; index < count; index += 1) {
      const angle = index * step;
      const point = heartPoint(angle);
      const before = heartPoint(angle - step * 0.5);
      const after = heartPoint(angle + step * 0.5);
      const tx = after.x - before.x;
      const ty = after.y - before.y;
      const tangentLength = Math.hypot(tx, ty) || 1;
      let nx = ty / tangentLength;
      let ny = -tx / tangentLength;
      if (nx * point.x + ny * (point.y - HEART_CENTER_Y) < 0) {
        nx = -nx;
        ny = -ny;
      }
      this.contour[index] = { x: point.x, y: point.y, nx, ny, t: index / count };
    }
  }

  traceHeart(cx, cy, scale, ctx = this.ctx) {
    const { contour } = this;
    ctx.beginPath();
    for (let index = 0; index <= contour.length; index += 1) {
      const point = contour[index % contour.length];
      const x = cx + point.x * scale;
      const y = cy + (point.y - HEART_CENTER_Y) * scale;
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
  }

  draw(state, cx, cy, _scale, _time = 0, deltaSeconds = 1 / 48) {
    const { ctx } = this;
    if (!this.contour.length) this.resize(192);
    const dt = clamp(deltaSeconds, 0.001, 0.12);
    updateBarState(this.wave, state, dt);
    this.time += dt;

    const width = state.width || 800;
    const height = state.height || 600;
    const beat = clamp(this.wave.kick * (state.settings?.beatImpact || 2.1) / 2.1);
    const baseScale = Math.min(width * 0.26, height * 0.34) / 32;
    const scale = baseScale * (1 + this.wave.bass * 0.04 + beat * 0.1);
    const palette = ctx.createLinearGradient(cx - width * 0.5, cy, cx + width * 0.5, cy);
    palette.addColorStop(0, "#ff5eaa");
    palette.addColorStop(0.5, "#d777f0");
    palette.addColorStop(1, "#9d8cff");

    const glow = state.settings?.glow || "full";
    this.drawStrings(cx, cy, scale, width, height, palette, beat, glow);

    // Audio never changes the heart contour shape; only its size pulses with the bass.
    const fill = ctx.createRadialGradient(cx, cy - scale * 3, 0, cx, cy, scale * 18);
    fill.addColorStop(0, "#ff74bd");
    fill.addColorStop(1, "#8a43c4");
    if (glow === "light") stampHalo(ctx, cx, cy - scale, scale * 26, 0.45 + beat * 0.45);
    paintWithGlow(ctx, width, height, glow === "full", (target, blurScale) => {
      this.traceHeart(cx, cy, scale, target);
      target.save();
      target.fillStyle = fill;
      target.shadowColor = "#ff4fae";
      target.shadowBlur = (20 + beat * 55) * blurScale;
      target.fill();
      // The heart lights up on the beat.
      target.shadowBlur = 0;
      target.globalCompositeOperation = "lighter";
      target.fillStyle = "#ff9ccf";
      target.globalAlpha = beat * 0.3;
      target.fill();
      target.restore();
    });
  }
}

/** Geometry-only helper exposed for deterministic tests and future presets. */
export function createHeartContour(samples = 192) {
  const visualizer = Object.create(HeartVisualizer.prototype);
  visualizer.ctx = null;
  visualizer.contour = [];
  visualizer.resize(samples);
  return visualizer.contour;
}
