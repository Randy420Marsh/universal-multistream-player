# Follow-up Tasks

**Original follow-up list: All tasks completed ✓** (2025-02-07)
**Multi-platform follow-up: All tasks completed ✓**

---

## Multi-Platform Follow-up (Kick / Twitch / Chaturbate)

All items below have been delivered in the v1.5.0 series of commits.

### Capture-layer improvements (`background.js`)
- [x] **Score-ranked URL storage** — master playlists never evicted by renditions
- [x] **Master-detection gate** — on Kick, Twitch, Chaturbate, refuse to open the
      player when only a rendition was captured; tell the user to refresh
- [x] **Service worker is `require()`-able from Jest** (Chrome API calls guarded)
- [x] **Pure helpers exported for unit tests** (`scorePlaylistUrl`,
      `isKnownPlatformOrigin`, `shouldGateOnMissingMaster`)

### Playback-layer improvements (`player.js`)
- [x] **Platform-aware `getMasterPlaylistUrl()`** handles Kick / Twitch /
      Chaturbate explicitly (opaque-token cases return null, no false rewrites)
- [x] **Twitch `audio_only` filtered** from the quality selector
- [x] **Auto-layout recomputes on window resize** (rAF-debounced)
- [x] **Token-expiry pre-flight** — if a Kick JWT or Twitch JSON token has
      already expired (or is within a 5s grace window), the player asks the
      background for a fresher URL from the source tab BEFORE attempting
      playback. Avoids guaranteed-403 loads.
- [x] **Resume-from-master generalisation** — retry, manual Reload, and the
      pre-flight expiry refresh all funnel through one helper
      (`fetchLatestPlaylistUrlFromBackground`) that prefers the per-tab
      lookup, falling back to per-origin. They all end up loading the
      freshest master URL captured from the original source tab.

### UX (`content.js`)
- [x] **Friendly error message** for the new `MASTER_NOT_DETECTED` /
      `hlsMasterNotDetected` cases explaining how to recover (refresh the tab)

### Testing & tooling
- [x] 4 new test files, **76 tests total**, all passing:
      `scorePlaylistUrl`, `getMasterPlaylistUrl`, `filterAudioOnlyLevels`,
      `parsePlaylistUrlExpiry`/`isPlaylistUrlExpired`, `masterDetectionGate`,
      `populateAudioTracks` (with a minimal Hls stub)
- [x] ESLint v9 flat config remains clean
- [x] `manifest.json` bumped to 1.5.0

### Known limitations (not blocking)
- **Twitch rendition-only capture** — if the extension misses the initial
  `usher.ttvnw.net` request, only a rendition is captured. The gate will
  catch this and ask the user to refresh.
- **Token-expiry detection is best-effort** — only fires for sites whose
  token format we recognise (Kick JWT, Twitch JSON). Other sites pass
  through unchanged.

### Layout overhaul (max-columns / max-rows model)
- [x] **Replaced `Layout mode` (manual/auto) + `Max columns` with a pair
      of dropdowns:** `Max columns` and `Max rows`, each `Auto` or `1–10`
- [x] **One-or-none-pinned invariant** — choosing a number for one
      dimension immediately resets the other to `Auto` in the UI
      (instant feedback); the invariant is also re-enforced on save
      and on read in case storage was edited manually
- [x] **New layout algorithm** (`computeGridDimensions`) — pure function,
      heavily unit-tested:
      - column-pinned → cols fixed, rows grow naturally (scroll if needed)
      - row-pinned    → rows fixed at full height (`gridTemplateRows`),
                        cols grow to fit all streams
      - both auto    → aspect-aware sqrt tiling
- [x] **Live updates** — `chrome.storage.onChanged` listener in `player.js`
      re-applies the layout immediately when the options page is saved;
      no page reload required
- [x] **Migration from legacy keys** — `layoutMode: 'auto'` → both auto;
      `layoutMode: 'manual', maxGridColumns: N` → column-pin N. Old
      keys are removed from storage on next save.
- [x] **`__tests__/computeGridDimensions.test.js`** covers every layout
      permutation, plus `normalizeGridDimension` and `migrateLayoutOptions`
      (24 new tests; 100 total)

### Known use cases enabled by the new layout model
- **Portrait monitor, single column** — set `Max columns = 1`. Streams
  stack vertically and each one uses the full canvas width.
- **Wide-monitor thumbnail strip** — set `Max rows = 1`. Streams sit
  side-by-side in a single row that fills the available height.
- **General-purpose tiling** — leave both on `Auto`. The grid picks a
  sensible NxM based on viewport aspect ratio and stream count, and
  re-tiles on window resize.

---

## Original follow-up tasks (completed earlier)

## Fix a typo
- **Issue:** The player page title and header label say "Universal HLS Multi-Player," missing "Stream" compared to the extension name used elsewhere.
- **Proposed task:** Update the title and header text in `player.html` to "Universal HLS Multi-Stream Player" for consistent branding.

## Fix a bug
- **Issue:** `latestByOriginHost` entries remain even after a tab is closed, so `getLatestPlaylistForOrigin` can serve stale HLS URLs from defunct tabs.
- **Proposed task:** Clear `latestByOriginHost` for the closing tab's origin host (and reset any associated metadata) inside the `chrome.tabs.onRemoved` cleanup in `background.js` to avoid reusing stale playlists.

## Fix a documentation discrepancy
- **Issue:** The manifest description says the extension captures HLS streams from "any site," but the content script only runs on `https://*/*`, leaving HTTP pages without the injected player button.
- **Proposed task:** Align the documentation and behavior by either extending the content script matches to `http://*/*` or updating user-facing text to clarify HTTPS-only support.

## Improve a test
- **Issue:** There are no automated checks covering layout export/import resilience; `importLayout` currently trusts prompt input and only fails at runtime if JSON is malformed.
- **Proposed task:** Add a small DOM-backed test (e.g., using Jest + jsdom) that feeds invalid and valid layout JSON into `importLayout` to ensure it rejects malformed input and rebuilds streams correctly before future regressions.
