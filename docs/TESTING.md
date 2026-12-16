# Manual testing guide

The automated suites (`npm test`, `npm run test:e2e`) cover the core flows against local fixtures. Before a release, also check
real sites with different player implementations. Use only content you're allowed to download (public-domain archives,
Creative Commons media, your own uploads, standard streaming test vectors).

## Test matrix

| Scenario | Suggested source | Expect |
|---|---|---|
| Plain `<video src>` MP4 | A public-domain film archive page | Badge 1, download completes, Open/Show in folder work |
| `<source>` alternatives | Pages offering several resolutions | One card, quality picker lists each |
| Direct link list | Archive "download options" pages | Each linked file listed with link text as title |
| HLS VOD (TS) | Public HLS test streams (e.g. the Apple/hls.js test vectors) | Qualities listed; download → `.mp4` that plays |
| HLS fMP4 + alternate audio | Advanced HLS test streams | Audio merged; no "without sound" warning |
| DASH VOD | DASH Industry Forum reference vectors (clear content) | Video + audio merged |
| DRM | DRM test vectors (Widevine/PlayReady) | Listed as DRM-protected; no download button |
| Live stream | Any live HLS test stream | Listed as "Live stream" |
| SPA navigation | Video sites with client-side routing | Badge updates after route changes |
| Iframe-embedded player | Blog page embedding an HTML5 player | Detected (with site access for the iframe origin) |
| Restricted page | `chrome://extensions`, Web Store | "Framedrop can't run on this page" |
| Excluded site | Add a domain in settings | Excluded state; "Scan this page once" works |
| No site access | Fresh install, don't press Enable | Detection works when the popup opens, badge appears afterwards |
| Large file + pause/resume | Large public-domain file | Pause, resume continues (range-capable servers) |
| Network loss | Disable network during download | Friendly "Network problem" + Retry |
| Disk full | Small disk/quota | "Not enough disk space" |
| Service worker restart | `chrome://serviceworker-internals` → Stop | Popup still shows detections and queue |
| Dark mode | OS dark mode / theme setting | All views readable |
| Keyboard only | Tab through popup and settings | All controls reachable, visible focus |

## Reporting
For a failing site, note: the URL type (direct/HLS/DASH), the "can't be downloaded" reason if shown, and the job error message.
Never attach downloaded media to bug reports.
