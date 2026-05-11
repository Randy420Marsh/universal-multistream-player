// background.js (MV3 service worker)

const LOG_PREFIX = '[HLSMulti:bg]';

const playlistsByTab = new Map();
// latestByOriginHost maps originHost -> { playlistUrl, originUrl, tabId, seenAt }
const latestByOriginHost = new Map();
let playerTabId = null;

/**
 * Returns a numeric "rank" for an HLS URL — higher = more preferred (master > rendition).
 * We prefer to store the master/top-level playlist rather than a rendition.
 *
 * Ranking heuristics:
 *  3 – Kick master  (*.playback.live-video.net/api/video/v1/…channel….m3u8)
 *  3 – Twitch master (usher.ttvnw.net/…)
 *  2 – Generic master-looking path (contains no opaque rendition markers)
 *  1 – Known rendition patterns (playlist.live-video.net, playlist.ttvnw.net,
 *       chunklist, llhls.m3u8, index.m3u8 …)
 *  0 – Fallback / unknown
 */
function scorePlaylistUrl(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.toLowerCase();

    // Kick / Amazon IVS master playlists
    // e.g. fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/…channel….m3u8
    if (host.endsWith('.playback.live-video.net') && path.startsWith('/api/video/v1/')) {
      return 3;
    }

    // Twitch usher (master playlist — requires browser auth headers)
    if (host === 'usher.ttvnw.net') {
      return 3;
    }

    // Chaturbate master (llhls.m3u8 at the root of a stream path)
    if (path.endsWith('/llhls.m3u8')) {
      return 2;
    }

    // Known rendition/sub-playlist patterns → low score
    // Kick renditions:   *.playlist.live-video.net/v1/playlist/…
    // Twitch renditions: *.playlist.ttvnw.net/v1/playlist/…
    if (
      (host.endsWith('.playlist.live-video.net') || host.endsWith('.playlist.ttvnw.net')) &&
      path.startsWith('/v1/playlist/')
    ) {
      return 1;
    }

    // Chaturbate chunklist renditions
    if (path.includes('/chunklist')) {
      return 1;
    }

    // Generic: treat index.m3u8 / variant.m3u8 at the same level as a master
    if (path.endsWith('/index.m3u8') || path.endsWith('/master.m3u8') || path.endsWith('/variant.m3u8')) {
      return 2;
    }

    return 0;
  } catch {
    return 0;
  }
}

/**
 * Origin hosts (the page the user is watching) for the platforms where we
 * KNOW a master playlist should exist and can be captured. When the user
 * tries to open the player on one of these sites but we only have a rendition
 * URL stored (score < 2), refuse the open and tell them to refresh — this
 * usually means the extension started after the master request had already
 * flown by, and a quality-aware player won't be possible until reload.
 *
 * Match is by suffix: "twitch.tv" matches "www.twitch.tv" and "twitch.tv".
 * Other sites are not gated — whatever we capture is used as-is.
 */
const KNOWN_PLATFORM_HOST_SUFFIXES = [
  'kick.com',
  'twitch.tv',
  'chaturbate.com'
];

function isKnownPlatformOrigin(originHost) {
  if (!originHost || typeof originHost !== 'string') return false;
  const h = originHost.toLowerCase();
  return KNOWN_PLATFORM_HOST_SUFFIXES.some(
    (suffix) => h === suffix || h.endsWith('.' + suffix)
  );
}

/**
 * Returns true when we should refuse to open the player because the captured
 * URL is only a rendition on a site where we expect to see a master playlist.
 */
function shouldGateOnMissingMaster(playlistUrl, originHost) {
  if (!isKnownPlatformOrigin(originHost)) return false;
  return scorePlaylistUrl(playlistUrl) < 2;
}

const DEFAULT_OPTIONS = {
  multiPlayer: true,
  retryIntervalSeconds: 10,
  retryMaxAttempts: 3,
  scrollTitlesOnHover: false
};

function log(...args) {
  try {
    console.log(LOG_PREFIX, ...args);
  } catch {
    // ignore
  }
}

function getOptions() {
  return new Promise((resolve) => {
    chrome.storage.sync.get(DEFAULT_OPTIONS, (items) => {
      const intervalRaw = Number(items.retryIntervalSeconds);
      const attemptsRaw = Number(items.retryMaxAttempts);

      const retryIntervalSeconds = !Number.isNaN(intervalRaw)
        ? Math.min(60, Math.max(3, intervalRaw))
        : DEFAULT_OPTIONS.retryIntervalSeconds;

      const retryMaxAttempts = !Number.isNaN(attemptsRaw)
        ? Math.min(5, Math.max(1, attemptsRaw))
        : DEFAULT_OPTIONS.retryMaxAttempts;

      resolve({
        multiPlayer: !!items.multiPlayer,
        retryIntervalSeconds,
        retryMaxAttempts,
        scrollTitlesOnHover: !!items.scrollTitlesOnHover
      });
    });
  });
}

// Guard all Chrome API registrations so this file can be `require()`d from
// Node-based unit tests (where `chrome` is undefined) without side effects.
const hasChrome =
  typeof chrome !== 'undefined' && chrome && chrome.runtime;

if (hasChrome && chrome.webRequest) {
// Capture HLS (.m3u8) playlist URLs on any site
chrome.webRequest.onCompleted.addListener(
  (details) => {
    try {
      if (details.tabId == null || details.tabId < 0) return; // eslint-disable-line eqeqeq
      if (!details.url) return;

      // Only HLS manifests
      if (!/\.m3u8(\?|$)/i.test(details.url)) return;

      // Ignore any requests initiated by our own extension
      if (details.initiator && details.initiator.startsWith('chrome-extension://')) {
        return;
      }

      const lower = details.url.toLowerCase();
      // Optionally skip obvious thumbnail playlists
      if (lower.includes('thumbnail') || lower.includes('thumbnails')) {
        return;
      }

      const now = Date.now();

      // Track by origin host (site that made the request)
      let originHost = null;
      let originUrl = null;
      if (details.initiator) {
        try {
          const u = new URL(details.initiator);
          originHost = u.host;
          originUrl = details.initiator;
        } catch {
          // ignore
        }
      }

      const incomingScore = scorePlaylistUrl(details.url);
      const existing = playlistsByTab.get(details.tabId);
      const existingScore = existing ? scorePlaylistUrl(existing.url) : -1;

      // Only replace the stored URL if the new one is at least as good a candidate.
      // This ensures a master playlist (score 3) is never overwritten by a rendition
      // (score 1) that arrives later.
      if (incomingScore >= existingScore) {
        playlistsByTab.set(details.tabId, {
          url: details.url,
          seenAt: now,
          originHost,
          originUrl
        });
      }

      // Also track latest by origin host (for rare cases / fallback)
      if (originHost) {
        const latestEntry = latestByOriginHost.get(originHost);
        const latestScore = latestEntry ? scorePlaylistUrl(latestEntry.playlistUrl) : -1;
        if (incomingScore >= latestScore) {
          latestByOriginHost.set(originHost, {
            playlistUrl: details.url,
            originUrl,
            tabId: details.tabId,
            seenAt: now
          });
        }
      }

      log('Captured HLS playlist', {
        tabId: details.tabId,
        url: details.url,
        originHost,
        originUrl
      });
    } catch (err) {
      console.warn(LOG_PREFIX, 'webRequest handler error', err);
    }
  },
  {
    urls: ['http://*/*', 'https://*/*'],
    types: ['xmlhttprequest', 'media', 'other']
  }
);
}

if (hasChrome && chrome.tabs && chrome.tabs.onRemoved) {
// Clean up when tabs close
chrome.tabs.onRemoved.addListener((tabId) => {
  playlistsByTab.delete(tabId);

  for (const [host, latest] of latestByOriginHost.entries()) {
    if (latest.tabId === tabId) {
      latestByOriginHost.delete(host);
      log('Cleared latest playlist for host after tab close', host);
    }
  }

  if (playerTabId === tabId) {
    playerTabId = null;
  }
});
}

if (hasChrome && chrome.runtime.onMessage) {
// Messaging
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') {
    return;
  }

  // Player asking for latest playlist for a specific tab (preferred path)
  if (msg.type === 'getLatestPlaylistForTab') {
    const tabId = msg.tabId;
    if (tabId == null || tabId < 0) { // eslint-disable-line eqeqeq
      sendResponse({ ok: false, error: 'NO_TAB' });
      return;
    }
    const entry = playlistsByTab.get(tabId);
    if (!entry || !entry.url) {
      sendResponse({ ok: false, error: 'NO_PLAYLIST_FOR_TAB' });
      return;
    }
    sendResponse({
      ok: true,
      playlistUrl: entry.url,
      originUrl: entry.originUrl || null,
      originHost: entry.originHost || null,
      seenAt: entry.seenAt || null
    });
    return;
  }

  // Player asking for latest playlist for an origin host (fallback path)
  if (msg.type === 'getLatestPlaylistForOrigin') {
    const host = msg.originHost;
    if (!host) {
      sendResponse({ ok: false, error: 'NO_ORIGIN_HOST' });
      return;
    }
    const entry = latestByOriginHost.get(host);
    if (!entry) {
      sendResponse({ ok: false, error: 'NO_PLAYLIST_FOR_HOST' });
      return;
    }
    sendResponse({
      ok: true,
      playlistUrl: entry.playlistUrl,
      originUrl: entry.originUrl,
      originHost: host,
      seenAt: entry.seenAt
    });
    return;
  }

  // Content scripts requesting the custom player
  if (msg.type === 'openCustomPlayer') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId == null || tabId < 0) { // eslint-disable-line eqeqeq
      sendResponse({ ok: false, error: 'NO_TAB' });
      return;
    }

    const entry = playlistsByTab.get(tabId);
    if (!entry || !entry.url) {
      sendResponse({ ok: false, error: 'NO_PLAYLIST' });
      return;
    }

    const playlistUrl = entry.url;
    const originPageUrl = sender.tab && sender.tab.url ? sender.tab.url : '';
    let originHost = '';
    const originTitle = sender.tab && sender.tab.title ? sender.tab.title : '';

    if (originPageUrl) {
      try {
        originHost = new URL(originPageUrl).host;
      } catch {
        originHost = '';
      }
    }

    // Refuse to open on known platforms when only a rendition is captured.
    // The originHost we trust here comes from the tab the user just clicked
    // on, not from the (potentially CDN) host of the playlist itself.
    const gateHost = originHost || entry.originHost || '';
    if (shouldGateOnMissingMaster(playlistUrl, gateHost)) {
      log('Refusing openCustomPlayer: master not detected on known platform', {
        originHost: gateHost,
        url: playlistUrl,
        score: scorePlaylistUrl(playlistUrl)
      });
      sendResponse({
        ok: false,
        error: 'MASTER_NOT_DETECTED',
        platform: gateHost
      });
      return;
    }

    let playerUrl = chrome.runtime.getURL(
      'player.html?src=' + encodeURIComponent(playlistUrl)
    );
    if (originPageUrl) {
      playerUrl += '&origin=' + encodeURIComponent(originPageUrl);
    }
    if (originHost) {
      playerUrl += '&originHost=' + encodeURIComponent(originHost);
    }
    if (originTitle) {
      playerUrl += '&originTitle=' + encodeURIComponent(originTitle);
    }
    if (tabId != null && tabId >= 0) { // eslint-disable-line eqeqeq
      playerUrl += '&sourceTabId=' + encodeURIComponent(String(tabId));
    }

    (async () => {
      const options = await getOptions();
      const multiPlayer = !!options.multiPlayer;

      // Single-stream mode: always open a new player tab
      if (!multiPlayer) {
        chrome.tabs.create({ url: playerUrl }, () => {
          if (chrome.runtime.lastError) {
            log('tabs.create error (single mode)', chrome.runtime.lastError.message);
            sendResponse({ ok: false, error: 'CREATE_TAB_FAILED' });
          } else {
            sendResponse({
              ok: true,
              mode: 'single',
              playerUrl
            });
          }
        });
        return;
      }

      // Multi-stream mode: reuse a single player tab if possible
      if (playerTabId == null) { // eslint-disable-line eqeqeq
        chrome.tabs.create({ url: playerUrl }, (tab) => {
          if (chrome.runtime.lastError || !tab) {
            log('tabs.create error (multi mode)', chrome.runtime.lastError?.message);
            sendResponse({ ok: false, error: 'CREATE_TAB_FAILED' });
            return;
          }
          playerTabId = tab.id;
          log('Created new player tab (multi mode)', playerTabId);
          sendResponse({
            ok: true,
            mode: 'multi',
            playerTabId,
            openedNew: true,
            playerUrl
          });
        });
        return;
      }

      // Player tab already exists: ask it to add another stream
      chrome.tabs.sendMessage(
        playerTabId,
        {
          type: 'addStream',
          url: playlistUrl,
          originPageUrl,
          originHost,
          originTitle,
          sourceTabId: tabId
        },
        () => {
          if (chrome.runtime.lastError) {
            // Probably the player tab was closed or not ready; open a new one
            log(
              'tabs.sendMessage to player failed, reopening',
              chrome.runtime.lastError.message
            );
            chrome.tabs.create({ url: playerUrl }, (tab) => {
              if (chrome.runtime.lastError || !tab) {
                log('tabs.create fallback error', chrome.runtime.lastError?.message);
                sendResponse({ ok: false, error: 'CREATE_TAB_FAILED' });
                return;
              }
              playerTabId = tab.id;
              log('Created new player tab after sendMessage failure', playerTabId);
              sendResponse({
                ok: true,
                mode: 'multi',
                playerTabId,
                openedNew: true,
                playerUrl
              });
            });
            return;
          }

          sendResponse({
            ok: true,
            mode: 'multi',
            playerTabId,
            added: true
          });
        }
      );
    })();

    // Keep the message channel open for async sendResponse
    return true;
  }
});
}

if (hasChrome && chrome.action && chrome.action.onClicked) {
// Toolbar icon: open player for the active tab
chrome.action.onClicked.addListener((tab) => {
  try {
    if (!tab || tab.id == null) return; // eslint-disable-line eqeqeq
    const entry = playlistsByTab.get(tab.id);
    if (!entry || !entry.url) {
      chrome.tabs.sendMessage(tab.id, { type: 'hlsNoPlaylist' }, () => {});
      return;
    }

    const originPageUrl = tab.url || '';
    let originHost = '';
    const originTitle = tab.title || '';

    if (originPageUrl) {
      try {
        originHost = new URL(originPageUrl).host;
      } catch {
        originHost = '';
      }
    }

    // Master-detection gate (see openCustomPlayer for rationale).
    const gateHost = originHost || entry.originHost || '';
    if (shouldGateOnMissingMaster(entry.url, gateHost)) {
      log('Refusing toolbar open: master not detected on known platform', {
        originHost: gateHost,
        url: entry.url,
        score: scorePlaylistUrl(entry.url)
      });
      chrome.tabs.sendMessage(tab.id, { type: 'hlsMasterNotDetected' }, () => {});
      return;
    }

    let playerUrl = chrome.runtime.getURL(
      'player.html?src=' + encodeURIComponent(entry.url)
    );
    if (originPageUrl) {
      playerUrl += '&origin=' + encodeURIComponent(originPageUrl);
    }
    if (originHost) {
      playerUrl += '&originHost=' + encodeURIComponent(originHost);
    }
    if (originTitle) {
      playerUrl += '&originTitle=' + encodeURIComponent(originTitle);
    }
    if (tab.id != null && tab.id >= 0) { // eslint-disable-line eqeqeq
      playerUrl += '&sourceTabId=' + encodeURIComponent(String(tab.id));
    }

    chrome.tabs.create({ url: playerUrl }, () => {
      if (chrome.runtime.lastError) {
        log('tabs.create error from action', chrome.runtime.lastError.message);
      }
    });
  } catch (err) {
    console.warn(LOG_PREFIX, 'action.onClicked error', err);
  }
});
}

// Export pure helpers for unit tests (no-op in the service worker runtime).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    scorePlaylistUrl,
    isKnownPlatformOrigin,
    shouldGateOnMissingMaster,
    KNOWN_PLATFORM_HOST_SUFFIXES
  };
}
