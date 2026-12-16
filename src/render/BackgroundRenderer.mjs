/* SPDX-License-Identifier: GPL-3.0-only */
/** Minimal signal-tinted background; Heart and Spectrum own the audio motion. */
export class BackgroundRenderer {
  constructor(ctx) { this.ctx = ctx; }

  draw(state) {
    const { ctx } = this;
    const { width, height } = state;
    ctx.fillStyle = "#0b0711";
    ctx.fillRect(0, 0, width, height);
    const energy = Math.max(0, Math.min(1, state.energy || state.rms || 0));
    // Trap Nation-inspired bass pulse: only modulate the existing background
    // bloom subtly; no new layer, element, palette or layout is introduced.
    const beat = Math.max(0, Math.min(1, state.beatPulse || 0));
    const glowRadius = Math.min(width, height) * (0.46 + beat * 0.014);
    const glow = ctx.createRadialGradient(width * 0.5, height * 0.5, 8, width * 0.5, height * 0.5, glowRadius);
    glow.addColorStop(0, `rgba(255,78,157,${0.085 + energy * 0.11 + beat * 0.025})`);
    glow.addColorStop(0.42, "rgba(176,91,196,.045)");
    glow.addColorStop(1, "rgba(11,7,17,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.globalAlpha = 1;
  }
}
