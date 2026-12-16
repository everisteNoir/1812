# 1812 — Current Plan (Build 2)

**Version label:** `0.1.46`
**Deployment target:** GitHub Pages (`https://everistenoir.github.io/1812/`)
**Visual direction:** Roseglass — pink-led, minimal, Heart + Spectrum.

Build 1 history is summarised in [CHANGELOG.md](CHANGELOG.md).

## Current renderers

Both modes read an unsmoothed `AnalyserNode` (FFT 4096) once per rendered frame and share `updateBarState`: log bands → treble tilt → auto-gain → punch curve → neighbour smoothing and Monstercat filter → critically damped spring, plus a `kick` value for bass onsets. Beat features keep their own 0.85-smoothed analyser.

- **Spectrum:** horizontal bars with lit tips, halo and light beam on kicks, reflection, baseline bloom and rising sparks. Tuning constants are at the top of `src/visualizers/spectrum/SpectrumVisualizer.mjs`.
- **Heart:** a filled heart without an outline that beats and lights up, and four flowing strings from each side to the screen edges. Tuning constants are at the top of `src/visualizers/heart/HeartVisualizer.mjs`.

## Design invariants

- Keep the DOM hierarchy, layout, CSS and the Roseglass color palette. Canvas effects are allowed.
- Do not add labels or controls unless asked.
- Bar heights come from real frequency bands.
- The heart shape never changes; only its size and light follow the music.
- Keep `ctx.shadowBlur` reset to zero at the end of the render pass.
- Do not put a full-size `shadowBlur` on wide shapes; use `paintWithGlow`. Glow effects set to Off must remove every glow pass; Light may only stamp pre-rendered images and plain strokes.
- Keep Chromium Share Tab Audio, local-file input and the experimental Firefox adapter paths intact.
- Reduce Motion must not stop music-reactive Heart or Spectrum animation.

## Acceptance focus

- Listen through Share Tab Audio: kicks hit on the left, vocals and hats move the middle and right.
- Quiet intros stay calm and loud drops do not stay pinned at full height.
- Review 48, 64 and 128 bars at desktop and mobile sizes, and Heart on a small screen.
- Firefox stays experimental until it passes in a real profile: source changes, track replacement, Stop, reload, permission denial and failure cases.

## Verification commands

```sh
node tools/capture-smoke.mjs
node tools/audit.mjs
node tools/build-extension.mjs
```
