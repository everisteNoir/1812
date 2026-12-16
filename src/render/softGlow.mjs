/* SPDX-License-Identifier: GPL-3.0-only */
/**
 * A full-size shadowBlur on wide shapes is too slow on integrated GPUs, so the
 * glow is rendered at quarter resolution, scaled up, and the sharp shapes are
 * painted over it.
 */
const GLOW_SCALE = 0.25;
const layers = new WeakMap();

/**
 * `paint(target, blurScale)` draws the shapes; it sets shadowBlur as radius * blurScale.
 * With glow off the shapes are painted once with blurScale 0.
 */
export function paintWithGlow(ctx, width, height, enabled, paint) {
  if (!enabled) {
    paint(ctx, 0);
    return;
  }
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

/* Light glow: blurred once into small images, then only stamped each frame. */
let halo = null;
let column = null;

function makeSprite(width, height, draw) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  draw(canvas.getContext("2d"));
  return canvas;
}

const canStamp = (ctx) => typeof ctx.drawImage === "function" && typeof document !== "undefined";

export function stampHalo(ctx, cx, cy, radius, alpha) {
  if (!canStamp(ctx)) return;
  halo ||= makeSprite(128, 128, (target) => {
    const fade = target.createRadialGradient(64, 64, 10, 64, 64, 64);
    fade.addColorStop(0, "rgba(255,79,174,.9)");
    fade.addColorStop(1, "rgba(255,79,174,0)");
    target.fillStyle = fade;
    target.fillRect(0, 0, 128, 128);
  });
  ctx.globalAlpha = alpha;
  ctx.drawImage(halo, cx - radius, cy - radius, radius * 2, radius * 2);
  ctx.globalAlpha = 1;
}

export function stampColumnGlow(ctx, left, top, width, height, alpha) {
  if (!canStamp(ctx)) return;
  column ||= makeSprite(32, 128, (target) => {
    target.shadowColor = "#ff3fa8";
    target.shadowBlur = 10;
    target.fillStyle = "#ff3fa8";
    target.fillRect(10, 10, 12, 108);
  });
  // The sprite keeps a 10px margin around its 12x108 core.
  const sideMargin = width * (10 / 12);
  const endMargin = height * (10 / 108);
  ctx.globalAlpha = alpha;
  ctx.drawImage(column, left - sideMargin, top - endMargin, width + sideMargin * 2, height + endMargin * 2);
  ctx.globalAlpha = 1;
}
