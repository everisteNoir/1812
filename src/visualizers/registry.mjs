/* SPDX-License-Identifier: GPL-3.0-only */
/** Small registry so new visualizer modes do not need to live in app orchestration. */
export class VisualizerRegistry {
  constructor() {
    this.visualizers = new Map();
  }

  register(id, visualizer) {
    if (typeof id !== "string" || !id.trim()) throw new TypeError("Visualizer ID must be a non-empty string.");
    if (!visualizer || typeof visualizer.draw !== "function") throw new TypeError(`Visualizer "${id}" must provide draw().`);
    this.visualizers.set(id, visualizer);
    return this;
  }

  resize(...args) {
    for (const visualizer of new Set(this.visualizers.values())) visualizer.resize?.(...args);
  }

  draw(id, ...args) {
    const visualizer = this.visualizers.get(id) || this.visualizers.get("heart");
    if (!visualizer) throw new Error(`No visualizer registered for "${id}" and no heart fallback exists.`);
    visualizer.draw(...args);
  }

  has(id) { return this.visualizers.has(id); }
  list() { return [...this.visualizers.keys()]; }
}
