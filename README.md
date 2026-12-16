# Framedrop – Video Downloader for Chrome (Manifest V3)

Framedrop finds the videos on the page you're viewing and saves the ones you're allowed to download:
direct files (MP4, WebM, MOV, M4V, OGV), HTML5 players, and unencrypted HLS (`.m3u8`) and MPEG-DASH (`.mpd`)
streams. It assembles streams, converts formats and extracts audio **locally** (FFmpeg WebAssembly). It has no servers,
analytics or tracking.

> Framedrop is for personal copies of content you own, public-domain or openly licensed works, and videos you have
> permission to download. It does **not** bypass DRM, encryption, paywalls or logins. Protected media is identified and declined.

## Features

| Area | What you get |
|---|---|
| Detection | DOM scan (`<video>`, `<source>`, lazy `data-src`, direct links, `og:video`), MutationObserver for dynamic players, Resource Timing, `webRequest` headers (opt-in). False-positive filtering: ad hosts, segments, tiny files, decorative preview loops. |
| Indicator | Per-tab badge count and coloured icon, live updates, manual refresh. **Clear list** hides the videos found so far (new ones still appear; Refresh shows all again). |
| Popup | 380 px, light/dark theme. Each video shows a thumbnail, title, site, format, resolution, size, quality picker, Download button and a menu (copy link, audio as MP3/M4A, original audio track, convert to MP4, open in new tab). Unavailable items (DRM, encrypted, live, blob-only) are explained instead of hidden. |
| Streams | HLS master/media playlists (TS and fMP4, byte ranges, alternate audio). DASH SegmentTemplate/Timeline/List/Base. Segments are fetched in parallel with retries, then remuxed/merged to MP4 without re-encoding. |
| Downloads | Persistent queue with a concurrency limit. Start, pause/resume, cancel, retry (picks up a refreshed URL), progress %, speed, ETA. Completion/failure notifications, Open / Show in folder. Survives popup closing and service-worker restarts. |
| Processing | "Convert a file" page: extract audio (MP3/M4A/Opus/WAV, bitrate choice), re-encode to MP4 (H.264/AAC) or WebM (VP8/Opus) with quality and max-resolution presets, lossless repackaging to MP4. |
| Settings | Auto-detection, badge, notifications, preview clips, theme, sub-folder, Save-As, preferred format/resolution, one-click download, simultaneous downloads, duplicate-name handling, HLS→MP4, segment parallelism, site access, site exclusions. |

## Requirements

- Node.js 20+ and npm
- Chrome / Chromium 116+
- For e2e tests only: `ffmpeg` CLI (generates the test media) and Playwright's Chromium

## Setup and development

```bash
npm install
```

```bash
npm run icons
```

```bash
npm run build
```

`npm run icons` only needs to run if you change the logo (the PNGs are committed). `npm run build` type-checks, builds all pages,
the module service worker and the IIFE content script, then assembles `dist/` (manifest, icons, help pages, FFmpeg core).

Load it: open `chrome://extensions`, enable **Developer mode**, click **Load unpacked**, and choose the `dist/` folder.

For a rebuild-on-save loop (then press the reload icon on `chrome://extensions`):

```bash
npm run dev
```

## Tests

Unit tests (Vitest + jsdom, with an in-memory fake of the Chrome APIs) – 100 tests:

```bash
npm test
```

End-to-end tests (Playwright driving real Chromium with the built extension against local fixture pages and generated media) – 13 tests:

```bash
npm run test:e2e
```

The e2e script generates fixtures with ffmpeg, builds a **test build** (`FRAMEDROP_E2E=1` adds host access for `127.0.0.1`/`localhost` only)
and runs the suite. Rebuild with `npm run build` before packaging; the packager refuses test builds.

| Covered by automated tests | Where |
|---|---|
| Direct MP4 / WebM detection, multiple videos, dynamic insertion | unit `video-detector`, `detection-coordinator`; e2e |
| HLS / DASH manifest detection, parsing, download, assembly, muxing | unit `hls-parser`, `dash-parser`, `manifest-resolver`; e2e (output checked with ffprobe) |
| Unsupported media: encrypted, live, DRM, multi-period, blob-only | unit + e2e |
| Download progress, speed/ETA, completion, cancellation, pause/resume, retry, queue limits, error mapping | unit `download-manager`; e2e |
| Service-worker lifecycle (state restore, reconciliation) | unit; e2e stops the worker through DevTools protocol |
| Settings persistence and validation, exclusions | unit `settings`; e2e |
| Permission handling (optional host access, script registration, restricted pages) | unit `permissions`; e2e |
| Local processing (MP3, Opus, MP4/WebM re-encode) | unit `processing` (arguments); e2e (real FFmpeg WASM) |

Manual testing guidance is in [docs/TESTING.md](docs/TESTING.md).

## Packaging and release

```bash
npm run package
```

This runs a release build and writes `release/framedrop-<version>.zip` (about 10 MB, mostly the FFmpeg core). Bump `version` in
`package.json` first; it is copied into the manifest. See the [Chrome Web Store checklist](docs/CHROME_WEB_STORE.md).

## Documentation

- [Architecture & technical analysis](docs/ARCHITECTURE.md): MV3 constraints, HLS/DASH/Blob analysis, what runs where
- [Known limitations](docs/LIMITATIONS.md)
- [Manual testing guide](docs/TESTING.md)
- [Chrome Web Store publishing checklist](docs/CHROME_WEB_STORE.md)
- Privacy policy: `static/help/privacy.html` (shipped in the extension)

## Project layout

```
src/background   service worker, detection coordinator, download manager, network monitor, manifest resolver
src/content      content script: DOM observer, resource monitor, metadata
src/offscreen    offscreen document: segment downloader / assembler
src/processing   FFmpeg WASM wrapper, conversion and audio argument builders, "Convert a file" page
src/popup        React popup
src/options      React settings page
src/shared       types, typed messaging, storage, parsers, URL/filename safety
static/help      help and privacy pages
tests/unit       Vitest suites + Chrome API fake
tests/e2e        Playwright suite, fixture server
scripts/         postbuild, packaging, icon and fixture generation
```
