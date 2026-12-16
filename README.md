# 1812

A static, on-device music visualizer. **Build 2** (version label `0.1.46`).

- **Deployment:** GitHub Pages at `https://everistenoir.github.io/1812/`
- **Modes:** Heart (beating heart, flowing strings) and Spectrum (Monstercat-style glowing bars)
- **Inputs:** local audio file, microphone, Chromium Share Tab Audio; the Firefox adapter is experimental
- **Privacy:** audio is analyzed in the browser and never uploaded ([SECURITY.md](SECURITY.md))

## Run locally

```sh
python -m http.server 8000
```

Open `http://localhost:8000`, pick a mode and choose an audio source. There is no build step.

## Development

```sh
node tools/capture-smoke.mjs      # all tests
node tools/audit.mjs              # static checks
node tools/build-extension.mjs    # Firefox XPI (needs zip and unzip)
```

Tests use synthetic audio and mocked browser/media APIs. They do not replace real listening or live browser acceptance.

See [PLAN.md](PLAN.md) for the design, [CHANGELOG.md](CHANGELOG.md) for Build 1 and Build 2 history, and [TEST-REPORT.md](TEST-REPORT.md) for results.
