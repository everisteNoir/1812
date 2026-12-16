/* SPDX-License-Identifier: GPL-3.0-only */
/*
 * Sakuga VFX checks the OS reduced-motion media query during initialization.
 * 1812 intentionally delegates this choice to its in-app Reduce interface
 * motion switch, so the vendor core should not override the user's app setting.
 * The original matchMedia implementation is restored immediately after the
 * upstream deferred script has initialized.
 */
(() => {
  const nativeMatchMedia = window.matchMedia.bind(window);
  window.__1812RestoreMatchMedia = () => {
    window.matchMedia = nativeMatchMedia;
    delete window.__1812RestoreMatchMedia;
  };
  window.matchMedia = (query) => {
    if (String(query).trim() === "(prefers-reduced-motion: reduce)") {
      return {
        matches: false, media: String(query), onchange: null,
        addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
        dispatchEvent() { return true; }
      };
    }
    return nativeMatchMedia(query);
  };
})();
