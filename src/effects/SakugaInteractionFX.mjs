/* SPDX-License-Identifier: GPL-3.0-only */

/**
 * Decorate native 1812 controls with Sakuga VFX v2 primitives. The controls
 * remain native HTML buttons/inputs; Sakuga provides only the canvas accents.
 * The app's explicit Reduce Motion setting is authoritative.
 */
export function triggerSakugaInteraction(element, settings, api = globalThis.SakugaFX) {
  if (!element || !settings?.sakugaFx || settings.reduceMotion || !api || api.paused || api.calm) return false;
  if (element.disabled || element.getAttribute?.("aria-disabled") === "true") return false;
  if (typeof element.getBoundingClientRect !== "function") return false;

  const rect = element.getBoundingClientRect();
  if (!rect.width || !rect.height) return false;
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const isMode = element.matches?.(".mode-button, [data-mode]");
  const isSettings = element.matches?.(".settings-button");
  const isReset = element.matches?.(".reset-button");

  if (isMode && typeof api.impactFlash === "function") {
    api.impactFlash(x, y, { r: 48, life: 0.3 });
    api.slash?.(x, y, { len: Math.min(92, rect.width + 34), ang: 0, thick: 4, life: 0.26, col: "#ff78b8" });
  } else if (isSettings && typeof api.kira === "function") {
    api.kira(x, y, { r: 14, life: 0.46, col: "#ff78b8", edge: "#ffe1ef" });
  } else {
    api.burst?.(x, y, { r: isReset ? 54 : 32, spikes: isReset ? 13 : 9, life: 0.28 });
  }

  if (isReset) api.shards?.(x, y, { n: 5, speed: 132, size: 3.5, life: 0.45, arc: 6.28, grav: 150 });
  else if (!isMode && !isSettings) api.puff?.(x, y, { n: 3, size: 6, vy: -8, life: 0.38 });
  return true;
}

export function bindSakugaInteractions(root, getSettings, getApi = () => globalThis.SakugaFX) {
  const selector = ".source-button, .mode-button, .icon-button, .reset-button, .text-button, .settings-panel select, .settings-panel input[type=checkbox], .settings-panel input[type=range]";
  const onClick = (event) => {
    const target = event.target instanceof Element ? event.target.closest(selector) : null;
    if (!target || !root.contains(target)) return;
    triggerSakugaInteraction(target, getSettings(), getApi());
  };
  root.addEventListener("click", onClick, true);
  return () => root.removeEventListener("click", onClick, true);
}
