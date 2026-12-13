# Security and privacy model

1812 is designed to keep audio capture and analysis on the user's device.

## Source-level safeguards

- The manifest requests exactly `activeTab` and `scripting`.
- No host permissions, cookies, history, downloads, microphone, tabs, or webRequest permissions are requested.
- Capture begins only after an explicit toolbar click on an HTTPS YouTube tab.
- Both the background broker and injected capture script validate the YouTube origin.
- Only the audio tracks from the selected YouTube media element are used; captured video tracks are stopped immediately.
- PCM exists only in local browser memory and is passed from the AudioWorklet to the content script through its local MessagePort for analysis.
- Only bounded numeric spectrum/waveform features are sent to the bundled visualizer through Firefox runtime messaging.
- No audio, PCM, waveform, spectrum, song metadata, account data, or browsing history is persisted.
- Closing the visualizer or pressing Stop terminates the local capture graph and captured tracks.
- The manifest declares `data_collection_permissions.required` as `none`.
- The extension-page CSP includes `connect-src 'none'`.
- The packaged AudioWorklet is the only web-accessible resource and is restricted to YouTube origins.
- No external libraries, remote scripts, CDNs, network APIs, analytics, or telemetry are used in the extension source.

## Important boundaries

No browser extension can promise zero risk. Firefox, the operating system, YouTube, and future source changes remain part of the trust boundary. YouTube itself still uses the network to deliver the media the user chooses to play. 1812 does not intercept, modify, or proxy YouTube network traffic.

The AudioWorklet file is exposed to YouTube origins because the media page's local AudioContext must load the packaged processor. It contains no secrets and makes no network requests.

## Review before release

Before distributing a signed build:

1. Review every permission and manifest change.
2. Run `node tools/audit.mjs`.
3. Inspect the XPI contents.
4. Test capture, stop, navigation, no-audio, suspended AudioContext, and restricted-media cases in a clean Firefox profile.
5. Review Mozilla's current Add-on Policies and signing requirements.
