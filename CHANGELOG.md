# Changelog

## Build 2 (2026-12-16)

The app's version label stays `0.1.46`.

### Spectrum
- Monstercat-style bars follow real log-frequency bands (30 Hz–16 kHz) from a separate unsmoothed analyser, replacing the procedural macro wave.
- Treble tilt, auto-gain, neighbour smoothing, Monstercat filter and critically damped spring motion give connected, smooth hills.
- Lit bar tips, per-column halo and light beam that flash on bass kicks, reflection and rising sparks. No peak-cap dashes.
- Default bar count is 64 (a saved setting is kept).

### Heart
- Filled silhouette without an outline that beats and lights up with the bass; its shape never changes. The inner waveform was removed.
- Four flowing strings run from each side to the screen edges.

### General
- Fixed rendering at half rate on 60 Hz screens with the Balanced preset.
- Glows are rendered at quarter resolution (`src/render/softGlow.mjs`) to lighten each frame on integrated GPUs.
- Added a Glow effects setting: Full (default), Light (pre-rendered glow images) or Off.

## Build 1 (v0.1.0 – v0.1.46, up to 2026-12-15)

A condensed summary of the earlier releases, test report and update notes.

### Product
- Static, on-device visualizer for GitHub Pages with Heart and Spectrum modes in the Roseglass (pink-led, dark) identity.
- Inputs: local file, microphone and Chromium Share Tab Audio. An experimental Firefox adapter relays YouTube audio to a localhost page over local WebRTC.
- Settings for sensitivity, beat response, smoothing, quality, 48–320 bars, Sakuga interaction effects and Reduce interface motion.
- Orbit mode, the radial audio-impact layer and the Sakura petal effect were removed along the way.

### Spectrum history
- v0.1.26–0.1.29: bass-onset ripples, glass/prism columns, Monstercat-style DSP.
- v0.1.30–0.1.37: travelling-wave experiments (ocean waves, advected wave field, two-phase right rise and leftward ripple).
- v0.1.38–0.1.45: separate bass, mid and treble lanes, contour coupling and fall-to-zero envelopes. Legacy helpers from these remain exported because tests cover them.
- v0.1.46: procedural wave driven by three macro energies (bass, mid, overall).

### Verification status at v0.1.46
- Visualizer tests, audit, capture smoke and extension build were reported as passing. The audit result does not hold on the current Windows tree (see the Build 2 test report).
- Real-track listening, deployed-site acceptance and live Firefox playback were never certified.
