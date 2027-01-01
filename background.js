// background.js (MV3 service worker)

const LOG_PREFIX = '[HLSMulti:bg]';

// tabStates maps tabId -> { pageKey, entry, seen, stale, changedAt, loading }
//   pageKey   - the page the tab is showing (see getPageKey)
//   entry     - the stream captured on that page, or null
//   seen      - [{ id, at }] every playlist requested on that page (see getStreamId)
//   stale     - [{ id, pageKey }] the same for earlier pages of the same document
//   changedAt - when the tab last changed page without a document load
//   loading   - true while a new document is being requested
const tabStates = new Map();
// latestByPage maps pageKey -> entry, and outlives the tab it came from.
// An entry is { url, audioUrl, seenAt, firstSeenAt, originHost, originUrl, tabId, previous }
const latestByPage = new Map();
let playerTabId = null;

// The service worker is stopped after ~30s without events, so all of the above
// is mirrored to chrome.storage.session (in memory, cleared with the browser).
const STATE_KEY = 'hlsCaptureState';
const SAVE_DELAY_MS = 250;
const MAX_PAGES = 200;
const MAX_SEEN = 20;

// A page that changes its URL without a document load may request the new
// stream just before the URL changes. Anything first seen this recently is
// taken to belong to the new page.
const EARLY_CAPTURE_MS = 1000;
// The old page's player can finish one last request after the URL changed. If
// the same stream is still being requested after this long, and nothing else
// was found, it really is what the tab is playing.
const STALE_STREAM_MS = 10000;

/**
 * Returns true if the URL looks like an audio-only chunklist rendition.
 * These are separate audio streams used by platforms like Chaturbate where
 * audio is delivered as a distinct HLS stream alongside video-only chunklists.
 * We store these separately so the player can build a synthetic master playlist.
 */
function isAudioChunklistUrl(url) {
  try {
    const path = new URL(url).pathname.toLowerCase();
    // Chaturbate pattern: chunklist_N_audio_<opaque>_llhls.m3u8
    if (path.includes('/chunklist_') && path.includes('_audio_')) return true;
    // Generic audio chunklist patterns
    if (/\/chunklist[^/]*_audio[^/]*\.m3u8/i.test(path)) return true;
    return false;
  } catch { return false; }
}

/**
 * Returns a numeric "rank" for an HLS URL — higher = more preferred (master > rendition).
 * We prefer to store the master/top-level playlist rather than a rendition.
 *
 * Ranking heuristics:
 *  3 – Kick master  (*.playback.live-video.net/api/video/v1/…channel….m3u8)
 *  3 – Twitch master (usher.ttvnw.net/…)
 *  2 – Generic master-looking path (/index.m3u8, /master.m3u8, /variant.m3u8)
 *  1 – Known video rendition patterns (playlist.live-video.net, playlist.ttvnw.net,
 *       chunklist with _video_ …)
 *  0 – Fallback / unknown, llhls.m3u8 (Chaturbate master — CDN blocks it
 *       from chrome-extension:// origin), AND audio-only chunklists (stored
 *       separately, not used as the primary URL)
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

    // NOTE: llhls.m3u8 (Chaturbate's master playlist) is intentionally NOT
    // given a high score here. Although it is a master playlist, fetching it
    // from the chrome-extension:// origin fails on Chaturbate CDNs due to
    // Referer/Origin checks. The chunklist rendition plays fine on its own and
    // scores 1 (below), so it will replace any llhls.m3u8 entry that was
    // captured first (because 1 >= 0 triggers replacement). Scoring llhls.m3u8
    // at 0 ensures the chunklist always wins when both URLs are captured.

    // Known rendition/sub-playlist patterns → low score
    // Kick renditions:   *.playlist.live-video.net/v1/playlist/…
    // Twitch renditions: *.playlist.ttvnw.net/v1/playlist/…
    if (
      (host.endsWith('.playlist.live-video.net') || host.endsWith('.playlist.ttvnw.net')) &&
      path.startsWith('/v1/playlist/')
    ) {
      return 1;
    }

    // Chaturbate / generic chunklist renditions
    if (path.includes('/chunklist')) {
      // Audio-only chunklists are stored separately (see isAudioChunklistUrl),
      // not as the primary URL. Score 0 so they never replace a video URL.
      if (path.includes('_audio_')) return 0;
      return 1; // video chunklist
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
// Only gate platforms where a master playlist is REQUIRED for quality
// switching to work AND the rendition token is opaque (so there's no way to
// reconstruct the master from a rendition).  Chaturbate is intentionally
// excluded: its chunklist rendition URLs play perfectly fine on their own
// (they contain the full stream), and the master (llhls.m3u8) may not be
// fetchable from the extension's chrome-extension:// origin due to CDN
// Referer/Origin checks.
const KNOWN_PLATFORM_HOST_SUFFIXES = [
  'kick.com',
  'twitch.tv'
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

// Sub-pages of a Kick / Twitch channel that keep showing the same live stream.
const CHANNEL_SUB_PAGES = ['about', 'chat', 'clips', 'community', 'home', 'schedule', 'videos'];

/**
 * Returns a key identifying the page (on Kick / Twitch: the channel) a tab is
 * showing, or null if the URL is not a web page. Streams are only ever handed
 * out for the page they were captured on, so when in doubt two URLs count as
 * different pages.
 */
function getPageKey(pageUrl) {
  try {
    const u = new URL(pageUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.host.toLowerCase().replace(/^www\./, '');
    const path = u.pathname.replace(/\/+$/, '');

    if (isKnownPlatformOrigin(u.hostname) && path) {
      const parts = path.toLowerCase().split('/').slice(1);
      if (parts.length === 2 && CHANNEL_SUB_PAGES.includes(parts[1])) parts.pop();
      return host + '/' + parts.join('/');
    }

    // "#/room" and "#!room" are routes; other fragments are just scroll targets.
    const route = /^#[/!]/.test(u.hash) ? u.hash : '';
    return host + path + u.search + route;
  } catch {
    return null;
  }
}

/**
 * Identifies a stream across playlist polls: low-latency HLS adds a new
 * _HLS_msn / _HLS_part to the URL of every request.
 */
function getStreamId(url) {
  if (!url) return null;
  return url.replace(/([?&])_HLS_[^&#]*/g, '$1').replace(/&{2,}/g, '&').replace(/\?&/, '?').replace(/[?&]+$/, '');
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

const sessionStore =
  hasChrome && chrome.storage && chrome.storage.session ? chrome.storage.session : null;

function loadState() {
  return new Promise((resolve) => {
    if (!sessionStore) {
      resolve();
      return;
    }
    sessionStore.get(STATE_KEY, (items) => {
      if (chrome.runtime.lastError) {
        log('Could not restore captured streams', chrome.runtime.lastError.message);
      }
      const saved = items && items[STATE_KEY];
      if (saved) {
        saved.tabs.forEach(([id, state]) => tabStates.set(id, state));
        saved.pages.forEach(([key, entry]) => latestByPage.set(key, entry));
        playerTabId = saved.playerTabId;
      }
      resolve();
    });
  });
}

let saveTimer = null;

// Live playlists are polled every few seconds per stream, so writes are batched.
function saveState() {
  if (!sessionStore || saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const state = {
      tabs: Array.from(tabStates),
      pages: Array.from(latestByPage),
      playerTabId
    };
    sessionStore.set({ [STATE_KEY]: state }, () => {
      if (chrome.runtime.lastError) {
        log('Could not save captured streams', chrome.runtime.lastError.message);
      }
    });
  }, SAVE_DELAY_MS);
}

// Every event handler goes through this queue: it starts once the saved state
// is back, and handles events one at a time in the order they arrived.
let queue = loadState();

function enqueue(task) {
  queue = queue.then(task).catch((err) => {
    console.warn(LOG_PREFIX, 'event handler error', err);
  });
  return queue;
}

function rememberForPage(pageKey, entry) {
  if (!pageKey) return;
  const known = latestByPage.get(pageKey);
  if (known && scorePlaylistUrl(entry.url) < scorePlaylistUrl(known.url)) return;
  // Re-insert so the map stays ordered from oldest to newest.
  latestByPage.delete(pageKey);
  latestByPage.set(pageKey, entry);
  if (latestByPage.size > MAX_PAGES) {
    latestByPage.delete(latestByPage.keys().next().value);
  }
}

/** The tab now shows `pageKey`: stop reporting the previous page's stream. */
function applyPageChange(tabId, pageKey, now) {
  const state = tabStates.get(tabId);
  if (!state) return;

  const newDocument = state.loading;
  state.loading = false;
  if (state.pageKey === pageKey) return;

  const oldKey = state.pageKey;
  const oldEntry = state.entry;
  state.pageKey = pageKey;
  saveState();

  if (newDocument) {
    // The old page is gone, and so are its requests.
    state.entry = null;
    state.seen = [];
    state.stale = [];
    return;
  }

  state.changedAt = now;
  const isEarly = (at) => now - at <= EARLY_CAPTURE_MS;
  const carryOver = !!oldEntry && isEarly(oldEntry.firstSeenAt);
  const left = state.seen.filter((s) => !(carryOver && isEarly(s.at)));
  state.seen = state.seen.filter((s) => !left.includes(s));
  state.stale = state.stale
    .concat(left.map((s) => ({ id: s.id, pageKey: oldKey })))
    .slice(-MAX_SEEN);

  if (carryOver) {
    // Requested by the new page just before the URL changed: move it over and
    // give the old page its own stream back.
    const known = latestByPage.get(oldKey);
    if (known && known.tabId === tabId && known.url === oldEntry.url) {
      latestByPage.delete(oldKey);
      if (oldEntry.previous) latestByPage.set(oldKey, oldEntry.previous);
    }
    const oldAudioUrl = oldEntry.previous && oldEntry.previous.audioUrl;
    state.entry = {
      ...oldEntry,
      audioUrl: oldEntry.audioUrl === oldAudioUrl ? null : oldEntry.audioUrl,
      previous: null
    };
    rememberForPage(pageKey, state.entry);
    return;
  }

  // Going back to an earlier page may resume its player without a new request.
  const known = latestByPage.get(pageKey);
  state.entry = known && known.tabId === tabId ? known : null;
}

async function recordPlaylist(details, tabLookup, now) {
  const { tabId, url } = details;

  let state = tabStates.get(tabId);
  if (!state) {
    const tab = await tabLookup;
    if (!tab) return; // already closed
    state = {
      pageKey: getPageKey(tab.url),
      entry: null,
      seen: [],
      stale: [],
      changedAt: 0,
      loading: false
    };
    tabStates.set(tabId, state);
  }

  const existing = state.entry;
  const streamId = getStreamId(url);

  // A late request from the page the user just left
  if (
    state.stale.some((s) => s.id === streamId && s.pageKey !== state.pageKey) &&
    (existing || now - state.changedAt < STALE_STREAM_MS)
  ) {
    return;
  }

  if (!state.seen.some((s) => s.id === streamId)) {
    state.seen = state.seen.concat({ id: streamId, at: now }).slice(-MAX_SEEN);
    saveState();
  }

  let originHost = null;
  let originUrl = null;
  if (details.initiator) {
    try {
      originHost = new URL(details.initiator).host;
      originUrl = details.initiator;
    } catch {
      // ignore
    }
  }

  const isAudio = isAudioChunklistUrl(url);
  let entry;
  if (isAudio && existing) {
    // Audio chunklists are stored in a separate `audioUrl` field — they
    // never replace the primary (video) URL. Always keep the freshest one.
    entry = { ...existing, audioUrl: url, seenAt: now };
  } else if (!existing || scorePlaylistUrl(url) >= scorePlaylistUrl(existing.url)) {
    // Only replace the stored video URL if the new one is at least as good.
    // Preserve any existing audioUrl across video URL updates.
    const sameStream = existing && getStreamId(existing.url) === streamId;
    let previous = existing ? existing.previous : null;
    if (existing && !sameStream && now - existing.firstSeenAt > EARLY_CAPTURE_MS) {
      previous = { ...existing, previous: null };
    }
    entry = {
      url,
      audioUrl: isAudio ? url : (existing && existing.audioUrl) || null,
      seenAt: now,
      firstSeenAt: sameStream ? existing.firstSeenAt : now,
      originHost,
      originUrl,
      tabId,
      previous
    };
  } else {
    return;
  }

  // A master playlist already names its audio. Pairing it with an audio playlist
  // as well makes the player wrap a master in a master, which does not play.
  if (scorePlaylistUrl(entry.url) >= 2) entry.audioUrl = null;

  state.entry = entry;
  rememberForPage(state.pageKey, entry);

  // Nothing worth saving when the same playlists are merely polled again.
  if (
    !existing ||
    getStreamId(existing.url) !== getStreamId(entry.url) ||
    getStreamId(existing.audioUrl) !== getStreamId(entry.audioUrl)
  ) {
    saveState();
  }

  log('Captured HLS playlist', { tabId, url, page: state.pageKey, originHost, originUrl });
}

/** The stream captured on the page `tab` is showing right now, if any. */
function getEntryForTab(tab) {
  const state = tabStates.get(tab.id);
  if (!state) return null;
  const pageKey = getPageKey(tab.url);
  // The click can overtake the tabs.onUpdated event for the new URL.
  if (pageKey !== state.pageKey) applyPageChange(tab.id, pageKey, Date.now());
  return state.entry;
}

if (hasChrome && chrome.webRequest) {
// Capture HLS (.m3u8) playlist URLs on any site
chrome.webRequest.onCompleted.addListener(
  (details) => {
    if (details.tabId == null || details.tabId < 0) return; // eslint-disable-line eqeqeq
    if (!details.url) return;

    // A refused playlist (offline channel, expired token) must not replace a working one
    if (details.statusCode >= 400) return;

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
    // For a tab we don't know yet, ask right away which page it is showing:
    // by the time the queue gets here it may have moved on.
    const tabLookup = tabStates.has(details.tabId)
      ? null
      : chrome.tabs.get(details.tabId).catch(() => null);
    enqueue(() => recordPlaylist(details, tabLookup, now));
  },
  {
    urls: ['http://*/*', 'https://*/*'],
    types: ['xmlhttprequest', 'media', 'other']
  }
);

// Tells a real page load apart from a page that only changes its URL.
chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.documentLifecycle === 'prerender') return;
    enqueue(() => {
      const state = tabStates.get(details.tabId);
      if (state) state.loading = true;
    });
  },
  {
    urls: ['http://*/*', 'https://*/*'],
    types: ['main_frame']
  }
);
}

if (hasChrome && chrome.tabs && chrome.tabs.onUpdated) {
// Fires with a URL for page loads and for history.pushState alike.
chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  const now = Date.now();
  if (changeInfo.url) {
    enqueue(() => applyPageChange(tabId, getPageKey(changeInfo.url), now));
  }
  if (changeInfo.status === 'complete') {
    enqueue(() => {
      const state = tabStates.get(tabId);
      if (state) state.loading = false;
    });
  }
});
}

if (hasChrome && chrome.tabs && chrome.tabs.onRemoved) {
// Clean up when tabs close.
//
// IMPORTANT: We intentionally do NOT evict `latestByPage` here.
// The player needs to be able to refresh a stream's URL even after the
// user closes the source tab — e.g. they open kick.com/foo, wait for the
// stream to play in the multi-player, then close the kick.com tab. The
// captured URL is still perfectly valid (until the token expires) and is
// the only thing that lets reload / reconnect work.
//
// `tabStates` IS cleared because per-tab entries can't survive the
// tab — the tabId becomes stale and may be reused for a different page.
chrome.tabs.onRemoved.addListener((tabId) => {
  enqueue(() => {
    if (tabStates.delete(tabId)) saveState();

    if (playerTabId === tabId) {
      playerTabId = null;
      saveState();
    }
  });
});
}

if (hasChrome && chrome.runtime.onMessage) {
// Messaging
function handleMessage(msg, sender, sendResponse) {
  const respondWithEntry = (entry, source) => {
    sendResponse({
      ok: true,
      playlistUrl: entry.url,
      audioUrl: entry.audioUrl || null,
      originUrl: entry.originUrl || null,
      originHost: entry.originHost || null,
      seenAt: entry.seenAt || null,
      source
    });
  };

  // Player asking for the latest playlist of a stream it already shows.
  //
  // The source tab is preferred, but only while it still shows the page the
  // stream came from. If it was closed or moved on, fall back to whatever was
  // last captured on that same page — never to another page of the site, which
  // would turn the card into a different channel.
  if (msg.type === 'getLatestPlaylist') {
    const pageKey = getPageKey(msg.originPageUrl);
    if (!pageKey) {
      sendResponse({ ok: false, error: 'NO_ORIGIN_PAGE' });
      return;
    }
    // On Kick / Twitch a lone rendition may come from the site's mini player,
    // which keeps showing the previous channel, so only a master will do.
    const host = new URL(msg.originPageUrl).hostname;
    const isUsable = (entry) => !!entry && !shouldGateOnMissingMaster(entry.url, host);

    const state = tabStates.get(msg.tabId);
    if (state && state.pageKey === pageKey && isUsable(state.entry)) {
      respondWithEntry(state.entry, 'tab');
      return;
    }
    const entry = latestByPage.get(pageKey);
    if (isUsable(entry)) {
      respondWithEntry(entry, 'page-fallback');
      return;
    }
    sendResponse({ ok: false, error: 'NO_PLAYLIST_FOR_PAGE' });
    return;
  }

  // Content scripts requesting the custom player
  if (msg.type === 'openCustomPlayer') {
    const tabId = sender.tab && sender.tab.id;
    if (tabId == null || tabId < 0) { // eslint-disable-line eqeqeq
      sendResponse({ ok: false, error: 'NO_TAB' });
      return;
    }

    const entry = getEntryForTab(sender.tab);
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
    if (entry.audioUrl) {
      playerUrl += '&audioUrl=' + encodeURIComponent(entry.audioUrl);
    }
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
          saveState();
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
          audioUrl: entry.audioUrl || null,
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
              saveState();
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
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || (msg.type !== 'getLatestPlaylist' && msg.type !== 'openCustomPlayer')) {
    return;
  }
  enqueue(() => handleMessage(msg, sender, sendResponse));

  // Keep the message channel open for async sendResponse
  return true;
});
}

if (hasChrome && chrome.action && chrome.action.onClicked) {
// Toolbar icon: open player for the active tab
function openPlayerFromToolbar(tab) {
  try {
    if (!tab || tab.id == null) return; // eslint-disable-line eqeqeq
    const entry = getEntryForTab(tab);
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
    if (entry.audioUrl) {
      playerUrl += '&audioUrl=' + encodeURIComponent(entry.audioUrl);
    }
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
}

chrome.action.onClicked.addListener((tab) => {
  enqueue(() => openPlayerFromToolbar(tab));
});
}

// Export pure helpers for unit tests (no-op in the service worker runtime).
if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    scorePlaylistUrl,
    isKnownPlatformOrigin,
    shouldGateOnMissingMaster,
    isAudioChunklistUrl,
    getPageKey,
    getStreamId,
    KNOWN_PLATFORM_HOST_SUFFIXES
  };
}
