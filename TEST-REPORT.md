# 1812 Build 2 — Test Report

**Date:** 2026-12-16 (Windows, Node 24)

| Check | Result |
|---|---|
| `node tools/capture-smoke.mjs` (all tests) | PASS |
| `node tools/audit.mjs` | FAIL (5), all present before Build 2 |
| `node tools/build-extension.mjs` | Not run for Build 2 |
| Local page with a real MP3 in the desktop app's browser | About 60 FPS in Heart and Spectrum at about 1000 px wide |

Audit failures: leftover `src/effects/AudioImpactFX.mjs`, leftover `extension/capture/youtube-capture.js`, and three hits on `tools/audit.mjs` itself because its `tools/` exemption does not match Windows paths.

Not yet verified: Share Tab Audio with a live track, mobile screen sizes, the deployed site and live Firefox playback.
