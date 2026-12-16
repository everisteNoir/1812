# 1812 security and privacy model

1812 is a static browser application. It has no audio backend, telemetry, analytics, or remote signaling service. Audio-file playback, microphone analysis, and supported browser-tab analysis are processed in the active browser. The site optionally loads the version-pinned Anime.js 5.0.1 UI animation module from jsDelivr; this is a static code dependency only, not an audio transport or analytics service.

## Website inputs

- A user-selected audio file is represented by a temporary object URL and remains on the device. The URL is revoked when the source is stopped or replaced.
- Microphone input requires an explicit browser permission.
- Chromium browser-tab sharing uses the browser's `getDisplayMedia()` picker. 1812 processes the returned audio track and discards the video track.
- Incoming shared audio is routed through a zero-gain output branch so it can be analyzed without being played a second time by 1812.
- The website does not upload raw PCM or audio files to a 1812 server.
- The optional Anime.js CDN request downloads animation code only; audio buffers, filenames, microphone data and shared-tab audio are never sent to the CDN. If the request fails or is blocked, core analysis and Canvas rendering continue with native Web Animations API fallback for basic UI motion.

## Firefox audio-share research

Firefox browser-tab audio sharing is not currently a supported feature of the public GitHub Pages site. The `extension/` directory contains an experimental adapter prototype, but its existing tests use mocked browser/media APIs and do not establish that the adapter works in a real Firefox session or against the production site origin.

The research track must preserve these security requirements:

- The extension activates only after an explicit user action on a supported source tab.
- Host permissions must be limited to the exact 1812 production origin and the minimum source-site permissions required by the capture design.
- The source player must remain audible and its playback state, mute state, and volume must not be modified by capture.
- Signaling must be authenticated per session, and Stop must close peer connections and release captured tracks.
- No STUN/TURN service, telemetry endpoint, PCM upload endpoint, or third-party signaling service may be introduced without a separate design review.
- The final extension must be tested in a real, supported Firefox release, including source changes, track replacement, Stop, reload, permission denial, and failure cases.

The Firefox prototype must not be described as supported until the real-browser acceptance criteria in [PLAN.md](PLAN.md) have passed.

## Trust boundary

The browser, operating system, microphone device, and selected media source remain part of the trust boundary. Before each public release, review the extension manifest, host permissions, generated package, source capture behavior, and data flows. No design can guarantee zero risk.
