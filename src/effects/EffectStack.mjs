/* SPDX-License-Identifier: GPL-3.0-only */
/** Lightweight renderer-side effect registry with explicit lifecycle control. */
export class EffectStack {
  constructor() {
    this.effects = new Map();
  }

  register(id, effect) {
    if (typeof id !== "string" || !id.trim()) throw new TypeError("Effect ID must be a non-empty string.");
    if (!effect || typeof effect.render !== "function") throw new TypeError(`Effect "${id}" must provide render().`);
    this.effects.set(id, effect);
    return this;
  }

  remove(id) {
    const effect = this.effects.get(id);
    if (!effect) return false;
    effect.destroy?.();
    return this.effects.delete(id);
  }

  render(ctx, frame) {
    for (const effect of this.effects.values()) effect.render(ctx, frame);
  }

  clear() {
    for (const effect of this.effects.values()) effect.destroy?.();
    this.effects.clear();
  }
}
