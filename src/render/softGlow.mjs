/* SPDX-License-Identifier: GPL-3.0-only */
/**
 * A full-size shadowBlur on wide shapes is too slow on integrated GPUs, so the
 * glow is rendered at quarter resolution, scaled up, and the sharp shapes are
 * painted over it.
 */
const GLOW_SCALE = 0.25;
const layers = new WeakMap();

/** `paint(target, blurScale)` draws the shapes; it sets shadowBlur as radius * blurScale. */
export function paintWithGlow(ctx, width, height, paint) {
  if (typeof ctx.drawImage !== "function" || typeof document === "undefined") {
    paint(ctx, 1);
    return;
  }
  let layer = layers.get(ctx);
  if (!layer) {
    layer = document.createElement("canvas").getContext("2d");
    layers.set(ctx, layer);
  }
  const columns = Math.max(1, Math.ceil(width * GLOW_SCALE));
  const rows = Math.max(1, Math.ceil(height * GLOW_SCALE));
  if (layer.canvas.width !== columns || layer.canvas.height !== rows) {
    layer.canvas.width = columns;
    layer.canvas.height = rows;
  }
  layer.setTransform(1, 0, 0, 1, 0, 0);
  layer.clearRect(0, 0, columns, rows);
  layer.setTransform(GLOW_SCALE, 0, 0, GLOW_SCALE, 0, 0);
  layer.save();
  paint(layer, GLOW_SCALE);
  layer.restore();
  ctx.drawImage(layer.canvas, 0, 0, columns / GLOW_SCALE, rows / GLOW_SCALE);
  // Sharp pass: same shapes, no blur.
  paint(ctx, 0);
}
