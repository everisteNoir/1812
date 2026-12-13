# 1812

**1812** is a local-only YouTube music visualizer for Firefox. The first prototype features a glowing heart, a surrounding frequency ring, a waveform trace, and compact spectrum bars.

## Project principles

- YouTube only. The extension rejects other domains.
- Capture starts only after the user clicks the 1812 toolbar button on a YouTube tab.
- Audio capture uses the YouTube media element; no screen-sharing or microphone permission is requested.
- Audio analysis runs locally using native Web Audio APIs and a packaged AudioWorklet.
- Raw PCM is passed only between local browser contexts (AudioWorklet to the injected content script). Only derived visualization numbers reach the local visualizer page.
- No audio is recorded to disk, uploaded, streamed to a server, or sent to a third party.
- No backend, cloud service, telemetry, analytics, CDN, external library, or package manager.
- Permissions are limited to `activeTab` and `scripting`.
- Licensed under GNU GPL version 3. See `LICENSE`.

## Requirements

- Firefox 149 or newer. Firefox 149 introduced standard `HTMLMediaElement.captureStream()` support.
- A YouTube player that exposes a capturable audio track. DRM-protected or otherwise restricted media may not expose one.

## Load temporarily in Firefox

1. Extract the project folder.
2. Open `about:debugging#/runtime/this-firefox` in Firefox.
3. Select **This Firefox**.
4. Click **Load Temporary Add-on…**.
5. Select `extension/manifest.json`.
6. Open YouTube and start a track.
7. Click the **1812** toolbar button. The extension opens its bundled visualizer page in a new local tab.
8. If Firefox keeps the audio analyzer suspended, click once inside the YouTube tab. 1812 will resume only after that trusted user gesture.
9. Click **Stop capture** or close the visualizer tab to stop the capture graph and release its tracks.

Temporary add-ons are removed when Firefox restarts. Load the add-on again from `about:debugging` when needed. The `.xpi` attached to this release is an unsigned local test package; a permanently installable public Firefox add-on requires Mozilla signing.

## Architecture

```text
YouTube <video> (user-initiated)
    │ HTMLMediaElement.captureStream()
    ▼
Audio-only MediaStream
    │
    ▼
AudioContext → packaged AudioWorklet
    │  local 2048-sample PCM windows
    ▼
Injected YouTube content script
    │  FFT + spectral flux + RMS
    ▼
Firefox runtime port (internal extension messaging)
    │  96 bands + 64 waveform points + levels
    ▼
Local visualizer page (moz-extension://)
```

The captured video track is stopped immediately. The original YouTube player continues to produce the audible playback. The AudioWorklet output is zeroed and connected through a zero-gain node so the analyzer does not replay captured audio to the speakers.

## Permissions and privacy

| Permission | Purpose |
| --- | --- |
| `activeTab` | Temporary access to the tab where the user clicks the extension action. |
| `scripting` | Inject the local capture routine into that user-selected YouTube tab. |

No host permissions are requested. The only web-accessible resource is the packaged AudioWorklet processor, and it is exposed only to YouTube origins. The Firefox manifest explicitly declares that the extension does not collect user data. The extension-page Content Security Policy blocks outbound connections with `connect-src 'none'`.

See [SECURITY.md](SECURITY.md) for the security model and its boundaries.

## Static audit

The project has no build step and no third-party dependencies. With Node.js installed, run:

```sh
node tools/audit.mjs
```

The audit checks JavaScript syntax, permissions, the Firefox no-data-collection declaration, extension-page CSP, remote-code/network API patterns, the exposed AudioWorklet resource, and a local AudioWorklet smoke test.

## Known limitations

- This is an initial prototype, not a Mozilla-signed release.
- YouTube player DOM or media implementation changes may require updates to the capture adapter.
- Some media may not expose a capturable audio track.
- Firefox may require an additional trusted click/key press in the YouTube tab before the new AudioContext can run.
- Navigating to a new YouTube document revokes `activeTab`; reconnect by clicking the toolbar button again.
- 1812 intentionally does not read the song title, account details, cookies, page text, or browsing history.

## License

GNU General Public License, version 3. See [LICENSE](LICENSE).
