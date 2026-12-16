# Chrome Web Store publishing checklist

## Build
- [ ] Bump `version` in `package.json`
- [ ] `npm test` and `npm run test:e2e` pass
- [ ] `npm run package` (release build; refuses test builds that contain `host_permissions`)
- [ ] Load `dist/` unpacked once and smoke-test the popup, a download and the settings page
- [ ] `release/framedrop-<version>.zip` is under the store size limit (about 10 MB today)

## Policy compliance
- [ ] **Single purpose:** "Detect and download videos from the page the user is viewing." Conversion and audio extraction serve that purpose.
- [ ] **No remote code:** all JS and WASM are bundled. `scripts/postbuild.mjs` fails the build on CDN/remote script references, and the build strips the FFmpeg CDN fallback.
- [ ] **CSP:** `script-src 'self' 'wasm-unsafe-eval'` (WASM only, no `eval`)
- [ ] **Minimum permissions**, each with a justification for the store form:
  - `activeTab`, `scripting`: scan the current page when the user opens the popup
  - `downloads`, `downloads.open`: save files; open / show downloaded files
  - `storage`: settings, current-tab detections, download queue
  - `offscreen`: assemble HLS/DASH streams (Blob URLs) and run FFmpeg in a worker
  - `notifications`: download complete/failed (can be disabled)
  - `webRequest`: read response headers of media requests on sites the user granted
  - Optional host permissions (`http://*/*`, `https://*/*`): requested only when the user enables automatic detection or allows a stream server. Never required at install.
- [ ] **YouTube:** the Web Store rejects extensions that download from YouTube. Framedrop doesn't special-case any site, and YouTube streams are MSE/blob-only. Before submission, confirm it doesn't list downloads there, and add `youtube.com` to a built-in exclusion if review requires it.
- [ ] **Intellectual property:** listing, screenshots and description must not suggest downloading copyrighted or protected content. Include the responsible-use statement.
- [ ] **Branding:** original name, icons and UI. No third-party logos in screenshots.

## Privacy
- [ ] Privacy policy published at a public URL (copy of `static/help/privacy.html`) and linked in the listing
- [ ] Data-usage form: *does not collect* any user data. Certify no sale/transfer and no unrelated use.
- [ ] Mention that settings use Chrome sync storage

## Listing assets
- [ ] Icon 128×128 (`src/assets/icons/icon-128.png`)
- [ ] Screenshots 1280×800 or 640×400: popup with videos, downloads in progress, settings, convert page (light and dark)
- [ ] Small promo tile 440×280
- [ ] Description: features, supported formats, the limitations (DRM, live), privacy summary, responsible use
- [ ] Category: Productivity / Tools. Language: English.

## After publishing
- [ ] Install from the store into a clean profile and repeat the smoke test
- [ ] Watch the review feedback and the support channel
