# Follow-up Tasks

**Status: All tasks completed ✓** (2025-02-07)

---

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
