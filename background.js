// background.js (MV3 service worker)

const LOG_PREFIX = '[HLSMulti:bg]';

const playlistsByTab = new Map();
// latestByOriginHost maps originHost -> { playlistUrl, originUrl, tabId, seenAt }
const latestByOriginHost = new Map();
let playerTabId = null;

const DEFAULT_OPTIONS = {
  multiPlayer: false,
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

      // Store per-tab info (now includes originHost / originUrl)
      playlistsByTab.set(details.tabId, {
        url: details.url,
        seenAt: now,
        originHost,
        originUrl
      });

      // Also track latest by origin host (for rare cases / fallback)
      if (originHost) {
        latestByOriginHost.set(originHost, {
          playlistUrl: details.url,
          originUrl,
          tabId: details.tabId,
          seenAt: now
        });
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
