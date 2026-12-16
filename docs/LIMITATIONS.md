# Known limitations

These are deliberate design choices or platform constraints. They are documented here rather than hidden.

## By design (will not change)
- **DRM / encrypted media is never downloaded.** Widevine/PlayReady (DASH `ContentProtection`, EME `mediaKeys`), FairPlay and
  `SAMPLE-AES` / `AES-128` HLS are listed as "can't be downloaded". Framedrop never requests keys or licences.
- **No MediaSource capture.** Players that stream through `blob:` URLs are only supported when their HLS/DASH manifest can be
  found (Resource Timing or network monitor). Framedrop does not hook `SourceBuffer.appendBuffer` to record bytes.
- **No authentication workarounds.** Requests carry cookies only where Chrome would for the user (host access granted). Headers such
  as `Referer` cannot be set by extensions, so some hot-link-protected files fail with "access refused".

## Platform (Chrome / MV3)
- Files can only be saved inside the Chrome **Downloads** folder (a sub-folder setting is offered) unless "Ask where to save" is on.
- Without granted site access, detection runs only when the popup is opened (`activeTab`). Media requests that happened before
  the popup was opened are still found through Resource Timing, but `webRequest` details (exact size/type) need site access.
- Resource Timing keeps 250 entries by default; on very heavy pages early manifests can be missed. Play the video and press Refresh.
- Pages Chrome reserves (`chrome://`, the Web Store, the PDF viewer) cannot be scanned.
- Pause/resume of direct files depends on the server supporting HTTP ranges. Otherwise Resume restarts the download.
- Right after installing or enabling automatic detection, tabs that were already open need a reload (or opening the popup) to be scanned.

## Streaming
- Live HLS and dynamic DASH are not supported. Multi-period DASH (often used for inserted ads) and xlink are not supported.
- HLS discontinuities are concatenated. Streams that switch codecs mid-way may fail to remux; they are then saved as `.ts` with a note.
- Segmented downloads are assembled in memory (Chrome spills large Blobs to disk, but very long high-bitrate videos may still
  exhaust memory). The hard cap is 4 GB per stream.
- Stream segment servers that do not send CORS headers need site access to that server ("Allow & retry").
- Sizes of HLS/DASH variants are estimates (bandwidth × duration), marked with `~`.

## Processing (FFmpeg WebAssembly)
- Single-threaded WASM: re-encoding HD video runs at roughly real time or slower. Remuxing and muxing (stream copy) are fast.
- Memory limit: inputs up to about 900 MB. Larger files are refused with a clear message.
- The FFmpeg core adds about 31 MB to the package.
- Downloaded files can't be read back from disk by an extension. To convert a file that was already saved, use "Convert a file" and pick it.

## Detection heuristics
- Preview/decorative clips (tiny, or muted + looping + autoplay under 30 s) are hidden by default. A setting shows them.
- Network-only files under 300 KB are ignored as likely segments or sprites.
- Thumbnails come from `poster`, `og:image`, or a captured frame when the video is same-origin. Cross-origin videos without a poster show an icon.
- Not every site or player will work. Framedrop is tested against standard HTML5, HLS and DASH implementations.
