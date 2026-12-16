# Framedrop – Architecture & Technical Analysis

This document is the pre-implementation analysis requested in the brief. It is kept up to date with
what was actually built. Known limitations are listed in [LIMITATIONS.md](./LIMITATIONS.md).

## 1. Requirements analysis (condensed)

| Area | Requirement | Decision |
|---|---|---|
| Detection | Direct files (MP4/WebM/MOV/M4V/OGV), HLS, DASH, `<video>`/`<source>`, dynamic, blob, multiple | Four independent detectors (DOM, MutationObserver, Resource Timing, `webRequest`) feeding one coordinator |
| Indicator | Badge count, icon change, live updates, low false positives, manual refresh | Per-tab badge + per-tab icon; heuristics + ad-host list + size thresholds |
| UI | 380px popup, list, quality picker, queue, empty/download/completion states, themes | React popup, CSS variables for light/dark |
| Downloads | Start/pause/resume/cancel/retry, progress, speed, ETA, notifications, concurrency limit | `chrome.downloads` for files; offscreen document for segmented streams; persisted queue |
| Processing | Audio extraction, conversion, quality selection, local only | FFmpeg WebAssembly (bundled, no CDN) in a Web Worker |
| Privacy | No tracking, no remote code, no external calls, local data | No network calls except to the media URLs the user acts on |
| Permissions | Minimal, optional host permissions | `activeTab` by default; per-site or all-site host access is opt-in |

## 2. Technical architecture

```
                ┌───────────────────────────── Web page (each frame) ─────────────────────────────┐
                │ content/video-detector.ts                                                        │
                │   ├─ dom-observer.ts      <video>/<source>/og:video + MutationObserver           │
                │   ├─ resource-monitor.ts  PerformanceObserver (resource timing)                  │
                │   └─ metadata.ts          title, poster/frame thumbnail, dimensions, DRM (EME)   │
                └───────────────┬───────────────────────────────────────────────────────▲──────────┘
               CONTENT_REPORT   │                                                       │ RESCAN / FETCH_TEXT
                                ▼                                                       │
 ┌──────────────────────── background/service-worker.ts (event driven, stateless-on-restart) ──────────────────┐
 │ detection-coordinator.ts  normalise → filter → merge → resolve manifests → per-tab state (storage.session) │
 │ network-monitor.ts        webRequest.onHeadersReceived (only fires on hosts the user granted)              │
 │ manifest-resolver.ts      HLS/DASH parse → variants, DRM/live/encryption checks, size estimates            │
 │ badge.ts                  per-tab badge text + icon                                                        │
 │ download-manager.ts       queue, concurrency, chrome.downloads, progress/speed/ETA, retry, notifications  │
 │ offscreen-client.ts       lifecycle of the offscreen document                                              │
 └───────▲──────────────────────────────────────┬──────────────────────────────────────────▲──────────────────┘
         │ port "popup" (state push)            │ OFFSCREEN_START / PAUSE / CANCEL          │ progress / result (blob URL)
 ┌───────┴────────┐  ┌──────────────┐   ┌───────▼───────────────────────────────────────────┴────────────┐
 │ popup (React)  │  │ options      │   │ offscreen document                                              │
 │ App/Header/... │  │ Settings.tsx │   │ segment-downloader.ts → fetch segments (parallel, retry)        │
 └────────────────┘  └──────────────┘   │ processing/media-processor.ts → FFmpeg WASM worker (mux/remux)  │
                                        └─────────────────────────────────────────────────────────────────┘
 ┌──────────────────────────────┐
 │ processing page (React)      │  user-selected local file → convert / extract audio → save
 └──────────────────────────────┘
```

* **Typed messaging** (`shared/messaging.ts`): every message is a member of a discriminated union;
  `sendMessage<T>` returns the response type mapped from the request type. Errors are returned as
  `{ ok: false, error: { code, message } }` – never thrown across contexts.
* **State lives in storage, not in globals.** Tab detections → `chrome.storage.session`; download jobs →
  `chrome.storage.local`; settings → `chrome.storage.sync`. In-memory maps are caches rebuilt on wake.
* **Downloads survive popup closure**: the popup is only a view. Jobs belong to the service worker and
  the offscreen document; Chrome owns direct downloads.

## 3. Manifest V3 limitations and how they are handled

| Limitation | Consequence | Mitigation |
|---|---|---|
| Service worker is terminated after ~30 s idle | No long-lived timers or in-memory state | State persisted; listeners registered synchronously at top level; progress polling only while a popup port is open (ports keep the worker alive) |
| No DOM / `URL.createObjectURL` in the service worker | Cannot build Blobs for download, no `DOMParser` | Offscreen document builds blobs and runs FFmpeg; DASH uses a small dependency-free XML parser that also runs in the worker |
| No remote code | FFmpeg core cannot come from a CDN | `@ffmpeg/core` copied into the package (~31 MB) and loaded via `chrome.runtime.getURL` |
| WASM needs CSP allowance | | `content_security_policy.extension_pages = "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'"` |
| `webRequest` cannot read bodies and only fires for hosts with host permission | Network detection is opt-in | Default mode uses `activeTab` + DOM/Resource-Timing scan when the popup opens |
| `chrome.downloads.onChanged` does not report `bytesReceived` | Progress needs polling | `downloads.search` polled once a second while a UI is connected; speed computed from deltas |
| `chrome.downloads` can only save under the user's Downloads folder | "Download location" is a sub-folder | Setting is a sub-folder name, sanitised; "Ask where to save" uses Chrome's Save As |
| Content scripts can't be ES modules | | Content script built separately as a single IIFE bundle |
| `permissions.request` needs a user gesture | | Requested only from button clicks in the popup / settings page |
| Cross-origin `fetch` from extension pages obeys CORS unless host access granted | Segment fetches may fail | Clear "Grant access to <host> and retry" action; manifests can also be fetched by the content script (page origin) |

## 4. Streaming & Blob limitations

**HLS (.m3u8)**
* Supported: VOD playlists (`#EXT-X-ENDLIST`), master playlists with variants, alternate audio
  renditions (`EXT-X-MEDIA TYPE=AUDIO`), MPEG-TS and fMP4 (`EXT-X-MAP`) segments, `EXT-X-BYTERANGE`.
* **Not supported by design**: any `EXT-X-KEY` other than `METHOD=NONE` (AES-128, SAMPLE-AES, FairPlay).
  Decrypting content is out of scope – the item is shown as "Encrypted – can't be downloaded".
* Not supported: live/event playlists without `EXT-X-ENDLIST` (would never finish).
* Output: fMP4 → `.mp4` directly; MPEG-TS → remuxed to `.mp4` with FFmpeg (stream copy, no quality loss) or kept as `.ts` (setting).

**MPEG-DASH (.mpd)**
* Supported: `type="static"`, single period, `SegmentTemplate` (`$Number$`, `$Time$`, `SegmentTimeline`,
  `$RepresentationID$`, `$Bandwidth$`, width formatting), `SegmentList`, `SegmentBase`/single `BaseURL` files.
* Video and audio are separate representations → muxed locally with FFmpeg (stream copy). If muxing fails,
  the video track is saved and the user is told audio could not be merged.
* **Not supported by design**: `ContentProtection` (Widevine/PlayReady/ClearKey) → shown as DRM-protected.
* Not supported: dynamic (live) MPDs, multi-period MPDs, xlink.

**Blob URLs (`blob:` in `<video src>`)**
* A `blob:` URL for a MediaSource is an in-memory handle owned by the page; it is not a file and cannot be
  fetched by another origin. Framedrop never hooks `MediaSource`/`SourceBuffer` to capture appended bytes
  (that would amount to circumventing the player and, often, DRM).
* What it does instead: correlate the player with the HLS/DASH manifest it loaded (Resource Timing / network
  monitor). If a manifest is found, the blob player is represented by that manifest's entry; otherwise it is
  listed under "Can't be downloaded" with an explanation ("play the video and press Refresh").
* Blob URLs backed by a real `Blob` (not MediaSource) are same-origin only and are also listed as unsupported.

**DRM** – detected via `HTMLMediaElement.mediaKeys`, the `encrypted` event, HLS keys, DASH ContentProtection.
Such media is never downloaded.

## 5. Feasible in the browser vs. needs extra processing

| Feature | Where | Notes |
|---|---|---|
| Direct file download | `chrome.downloads` | Chrome handles resume, disk, Save-As |
| Manifest parsing, variant listing, size estimates | Service worker | Pure TypeScript |
| HLS/DASH segment download + concatenation | Offscreen document | Memory/disk-backed Blobs; very long videos limited by available memory |
| TS→MP4 remux, DASH audio/video mux | FFmpeg WASM (Web Worker) | Stream copy – fast; WASM heap limit ≈ 2 GB total |
| Format conversion (MP4/WebM re-encode) | FFmpeg WASM | Slow (single-threaded WASM, roughly 0.1–1× real-time); progress shown |
| Audio extraction (MP3/M4A/Opus/WAV) | FFmpeg WASM | Moderate cost |
| DRM/encrypted media | – | Deliberately not supported |
| Live streams | – | Not supported |

## 6. Project structure

```
framedrop/
  manifest.json                 MV3 manifest (copied to dist; e2e build adds localhost host access)
  vite.config.ts                popup, options, processing, offscreen pages + service worker (ES module)
  vite.content.config.ts        content script as a single IIFE
  scripts/                      postbuild (manifest, ffmpeg core, icons), fixtures, packaging, icons
  src/
    background/  service-worker.ts download-manager.ts detection-coordinator.ts network-monitor.ts
                 manifest-resolver.ts badge.ts offscreen-client.ts content-injector.ts
    content/     video-detector.ts dom-observer.ts resource-monitor.ts metadata.ts
    offscreen/   offscreen.html offscreen.ts segment-downloader.ts
    popup/       App.tsx components/{Header,VideoList,VideoCard,QualitySelector,DownloadProgress,EmptyState,...}
    options/     Settings.tsx
    processing/  media-processor.ts format-converter.ts audio-extractor.ts ProcessingApp.tsx
    shared/      types.ts messaging.ts constants.ts storage.ts utilities.ts url-classifier.ts filename.ts
                 hls-parser.ts dash-parser.ts xml.ts errors.ts
    assets/icons/
  tests/unit/   Vitest (jsdom) – parsers, detector, coordinator, download manager, settings, permissions
  tests/e2e/    Playwright – real Chromium with the built extension against local fixture pages/media
```
