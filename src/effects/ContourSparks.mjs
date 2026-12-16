/* SPDX-License-Identifier: GPL-3.0-only */
/** Small specular accents on a few strong outward spectrum bars. */
export class ContourSparksEffect {
  render(ctx, { rays, state }) {
    if (state.settings.quality === "performance") return;
    const texture = Math.min(1, state.spectralFlatness || 0);
    if (texture < 0.08) return;

    ctx.save();
    ctx.fillStyle = "#f5efff";
    ctx.globalAlpha = 0.26 + texture * 0.52;
    ctx.beginPath();
    for (let i = 2; i < rays.length; i += 5) {
      const ray = rays[i];
      if (ray.value < 0.3) continue;
      ctx.moveTo(ray.endX + 1.1, ray.endY);
      ctx.arc(ray.endX, ray.endY, 0.65 + ray.value * 0.75, 0, Math.PI * 2);
    }
    ctx.fill();
    ctx.restore();
  }
}
