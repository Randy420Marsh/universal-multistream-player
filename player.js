// player.js

(function () {
  const gridEl = document.getElementById('grid');
  const globalStatusEl = document.getElementById('global-status');
  const globalErrorEl = document.getElementById('error-global');
  const btnExport = document.getElementById('btnExport');
  const btnImport = document.getElementById('btnImport');

  const streams = [];
  let inactivityTimer = null;
  let layoutObserver = null;
  let layoutSyncTimer = null;
  let lastLayoutSignature = '';
  let urlInputCounter = 0;

  // Layout model:
  //   maxColumns / maxRows can each be 'auto' or a number 1..MAX_GRID_DIM.
  //   AT MOST ONE of the two may be pinned to a number at any time — the
  //   options UI enforces this. When one is pinned, the other dimension
  //   grows to fit. When both are 'auto', smart aspect-aware tiling kicks in.
  const MAX_GRID_DIM = 10;

  const config = {
    retryIntervalSeconds: 10,
    retryMaxAttempts: 3,
    scrollTitlesOnHover: false,
    footerHideDelayMs: 5000,
    maxColumns: 'auto',
    maxRows: 'auto'
  };

  const isTesting =
    typeof window !== 'undefined' && window.__HLS_PLAYER_TESTING__ === true;

  function log(...args) {
    console.log('[HLSMulti:player]', ...args);
  }

  function setGlobalStatus(text) {
    globalStatusEl.textContent = text || '';
  }

  function setGlobalError(text) {
    globalErrorEl.textContent = text || '';
  }

  function getActiveStreams() {
    return streams.filter(
      (s) => s && s.dom && s.dom.container && s.dom.container.isConnected
    );
  }

  function getActiveStreamsInDomOrder() {
    const connected = getActiveStreams();
    if (!gridEl || connected.length === 0) return connected;

    const ordered = Array.from(gridEl.children)
      .map((child) => connected.find((s) => s.dom.container === child))
      .filter(Boolean);

    // Add any connected streams that are not currently in the DOM order list.
    connected.forEach((s) => {
      if (!ordered.includes(s)) {
        ordered.push(s);
      }
    });

    return ordered;
  }

  function updateStreamCount() {
    const count = getActiveStreams().length;
    if (count === 0) {
      setGlobalStatus('No streams yet');
    } else if (count === 1) {
      setGlobalStatus('1 stream (muted by default)');
    } else {
      setGlobalStatus(`${count} streams (muted by default)`);
    }

    applyGridLayout();
  }

  /**
   * Coerces a stored layout-dimension value into either 'auto' or an integer
   * in [1, MAX_GRID_DIM]. Anything that isn't 'auto' or a finite number /
   * numeric string collapses to 'auto'.
   */
  function normalizeGridDimension(value) {
    if (value === 'auto') return 'auto';
    if (value === null || value === undefined) return 'auto';
    if (typeof value !== 'number' && typeof value !== 'string') return 'auto';
    if (typeof value === 'string' && value.trim() === '') return 'auto';
    const n = Number(value);
    if (!Number.isFinite(n)) return 'auto';
    return Math.min(MAX_GRID_DIM, Math.max(1, Math.floor(n)));
  }

  /**
   * Translates the four possible storage shapes into the new
   * { maxColumns, maxRows } pair.
   *
   *  - Fresh storage with new keys                  → use as-is
   *  - Legacy storage (layoutMode + maxGridColumns) → migrate:
   *      layoutMode === 'auto'   → { maxColumns: 'auto', maxRows: 'auto' }
   *      layoutMode === 'manual' → { maxColumns: <N>,     maxRows: 'auto' }
   *  - Anything else / empty                         → both 'auto'
   *
   * Invariant: at most one of the two is a number. If somehow both arrive as
   * numbers (corrupt storage), we force maxRows back to 'auto' — the column
   * pin wins because that's by far the more common use case.
   */
  function migrateLayoutOptions(items) {
    let maxColumns;
    let maxRows;

    const hasNewKeys = 'maxColumns' in items || 'maxRows' in items;
    if (hasNewKeys) {
      maxColumns = normalizeGridDimension(items.maxColumns);
      maxRows = normalizeGridDimension(items.maxRows);
    } else if (items.layoutMode === 'auto') {
      maxColumns = 'auto';
      maxRows = 'auto';
    } else if (items.layoutMode === 'manual') {
      maxColumns = normalizeGridDimension(items.maxGridColumns);
      maxRows = 'auto';
    } else {
      maxColumns = 'auto';
      maxRows = 'auto';
    }

    if (maxColumns !== 'auto' && maxRows !== 'auto') {
      maxRows = 'auto';
    }
    return { maxColumns, maxRows };
  }

  function loadPlayerConfig() {
    return new Promise((resolve) => {
      if (
        typeof chrome === 'undefined' ||
        !chrome.storage ||
        !chrome.storage.sync
      ) {
        resolve();
        return;
      }
      chrome.storage.sync.get(
        {
          retryIntervalSeconds: 10,
          retryMaxAttempts: 3,
          scrollTitlesOnHover: false,
          // New keys (preferred):
          maxColumns: 'auto',
          maxRows: 'auto',
          // Legacy keys (used as fallback during migration):
          maxGridColumns: undefined,
          layoutMode: undefined
        },
        (items) => {
          const interval = Number(items.retryIntervalSeconds);
          if (!Number.isNaN(interval)) {
            config.retryIntervalSeconds = Math.min(60, Math.max(3, interval));
          }
          const attempts = Number(items.retryMaxAttempts);
          if (!Number.isNaN(attempts)) {
            config.retryMaxAttempts = Math.min(5, Math.max(1, attempts));
          }
          config.scrollTitlesOnHover = !!items.scrollTitlesOnHover;

          const { maxColumns, maxRows } = migrateLayoutOptions(items);
          config.maxColumns = maxColumns;
          config.maxRows = maxRows;

          applyGridLayout();
          resolve();
        }
      );
    });
  }

  /**
   * Listens for live changes to the relevant `chrome.storage.sync` keys and
   * re-applies the grid layout without requiring a page reload. The options
   * page writes to storage; this handler picks up the change in every open
   * player tab.
   */
  function watchPlayerConfigChanges() {
    if (
      typeof chrome === 'undefined' ||
      !chrome.storage ||
      !chrome.storage.onChanged
    ) return;

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area !== 'sync') return;
      const relevant = [
        'maxColumns', 'maxRows',
        'maxGridColumns', 'layoutMode',
        'scrollTitlesOnHover',
        'retryIntervalSeconds', 'retryMaxAttempts'
      ];
      if (!relevant.some((k) => k in changes)) return;
      log('Player config changed in storage \u2014 re-applying');
      loadPlayerConfig();
    });
  }

  /**
   * Pure layout computation. Decides how many columns and rows the grid
   * should have, and which dimension (if any) should be expressed as a
   * fixed `grid-template-rows` (filling the available height) versus an
   * `grid-auto-rows` (growing naturally and scrolling).
   *
   * Exposed for unit testing — the DOM-touching wrapper `applyGridLayout`
   * just calls this and applies CSS.
   *
   *   activeCount       — number of streams in the grid (≥ 0)
   *   maxColumns        — 'auto' or integer 1..MAX_GRID_DIM
   *   maxRows           — 'auto' or integer 1..MAX_GRID_DIM
   *   viewport.width    — grid container width in px (or window width)
   *   viewport.height   — grid container height in px (or window height)
   *
   * Returns:
   *   { cols, rows, fillRows }
   *     fillRows: true when rows are pinned and should distribute the
   *               available height evenly via grid-template-rows;
   *               false when rows should grow naturally via grid-auto-rows.
   */
  function computeGridDimensions({ activeCount, maxColumns, maxRows, viewport }) {
    if (activeCount <= 0) {
      return { cols: 1, rows: 1, fillRows: false };
    }
    if (activeCount === 1) {
      // A lone stream always fills the grid. fillRows=true so the single cell
      // stretches to fill the available height (matches old behaviour).
      return { cols: 1, rows: 1, fillRows: true };
    }

    const colsPinned = maxColumns !== 'auto';
    const rowsPinned = maxRows !== 'auto';

    let cols;
    let rows;
    let fillRows;

    if (!colsPinned && !rowsPinned) {
      // Smart auto-tiling. Use the viewport aspect to pick column count.
      const width = (viewport && viewport.width) || 1;
      const height = (viewport && viewport.height) || 1;
      const isPortrait = height > width * 1.2;

      if (isPortrait) {
        cols = Math.min(2, Math.ceil(Math.sqrt(activeCount)));
      } else {
        cols = Math.ceil(Math.sqrt(activeCount));
        if (activeCount <= 4) cols = Math.min(cols, 2);
        if (activeCount <= 9) cols = Math.min(cols, 3);
      }
      cols = Math.min(MAX_GRID_DIM, Math.max(1, cols));
      rows = Math.ceil(activeCount / cols);
      fillRows = false;
    } else if (colsPinned && !rowsPinned) {
      // User pinned columns — e.g. "1 column, rows grow" (portrait stack).
      cols = Math.max(1, Math.min(maxColumns, activeCount));
      rows = Math.ceil(activeCount / cols);
      fillRows = false;
    } else if (!colsPinned && rowsPinned) {
      // User pinned rows — e.g. "1 row, columns grow" (wide-monitor strip).
      rows = Math.max(1, Math.min(maxRows, activeCount));
      cols = Math.ceil(activeCount / rows);
      fillRows = true;
    } else {
      // Defensive: UI prevents both being pinned, but if storage was edited
      // manually we still produce a sensible grid (column pin wins).
      cols = Math.max(1, Math.min(maxColumns, activeCount));
      rows = Math.max(1, Math.min(maxRows, Math.ceil(activeCount / cols)));
      fillRows = true;
    }

    return { cols, rows, fillRows };
  }

  function applyGridLayout() {
    if (!gridEl) return;

    const activeCount = getActiveStreams().length;
    const { cols, rows, fillRows } = computeGridDimensions({
      activeCount,
      maxColumns: config.maxColumns,
      maxRows: config.maxRows,
      viewport: {
        width: gridEl.clientWidth || (typeof window !== 'undefined' ? window.innerWidth : 0),
        height: gridEl.clientHeight || (typeof window !== 'undefined' ? window.innerHeight : 0)
      }
    });

    gridEl.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;

    if (fillRows) {
      // Distribute available height evenly across the pinned row count.
      gridEl.style.gridTemplateRows = `repeat(${rows}, minmax(0, 1fr))`;
      gridEl.style.gridAutoRows = '';
    } else {
      // Rows grow naturally; container scrolls if they overflow.
      gridEl.style.gridTemplateRows = '';
      gridEl.style.gridAutoRows = 'minmax(180px, auto)';
    }
  }

  /**
   * Tries to convert a specific rendition URL into the master playlist URL,
   * or confirms the URL is already a master playlist.
   *
   * Returns the (possibly rewritten) master URL, or null if we should use
   * the URL as-is (already optimal / unknown pattern).
   *
   * Supported sites:
   *  - Chaturbate : /chunklist_*_video_* → /llhls.m3u8
   *  - Kick (Amazon IVS): *.playback.live-video.net/api/video/v1/*.m3u8 — already master ✓
   *  - Twitch renditions: *.playlist.ttvnw.net/v1/playlist/[opaque].m3u8
   *      → cannot reconstruct master (token is opaque); use rendition as-is
   *  - Twitch master: usher.ttvnw.net — already master ✓
   */
  function getMasterPlaylistUrl(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.toLowerCase();
      const pathname = u.pathname;
      const pathLower = pathname.toLowerCase();

      // ── Kick / Amazon IVS ──────────────────────────────────────────────────
      // Master URL: *.playback.live-video.net/api/video/v1/…channel….m3u8
      // Already a master playlist — pass through unchanged.
      if (host.endsWith('.playback.live-video.net') && pathLower.startsWith('/api/video/v1/')) {
        return null; // already ideal
      }

      // Kick rendition: *.playlist.live-video.net/v1/playlist/[opaque].m3u8
      // The token is opaque — we cannot reconstruct the master URL from this.
      // Return null so the rendition itself is used (HLS.js can still play it).
      if (host.endsWith('.playlist.live-video.net') && pathLower.startsWith('/v1/playlist/')) {
        return null;
      }

      // ── Twitch ─────────────────────────────────────────────────────────────
      // Master URL: usher.ttvnw.net — already a master playlist.
      if (host === 'usher.ttvnw.net') {
        return null; // already ideal
      }

      // Twitch rendition: *.playlist.ttvnw.net/v1/playlist/[opaque].m3u8
      // Opaque token — cannot reconstruct master.
      if (host.endsWith('.playlist.ttvnw.net') && pathLower.startsWith('/v1/playlist/')) {
        return null;
      }

      // ── Chaturbate ─────────────────────────────────────────────────────────
      // Rendition pattern: /chunklist_*_video_* → master: /llhls.m3u8
      if (pathname.includes('/chunklist_') && pathname.includes('_video_')) {
        const newPath = pathname.replace(/\/chunklist_[^/]+/, '/llhls.m3u8');
        if (newPath !== pathname) {
          u.pathname = newPath;
          return u.toString();
        }
      }

      // Generic chunklist fallback (other Chaturbate-like CDNs)
      if (pathname.includes('chunklist') && !pathname.endsWith('/llhls.m3u8')) {
        const parts = pathname.split('/');
        const last = parts[parts.length - 1];
        if (last.includes('chunklist')) {
          parts[parts.length - 1] = 'llhls.m3u8';
          u.pathname = parts.join('/');
          return u.toString();
        }
      }
    } catch {
      // ignore
    }
    return null;
  }

  /**
   * Decodes a base64url string (used by JWTs). Throws on malformed input.
   */
  function base64UrlDecode(str) {
    if (typeof str !== 'string') throw new TypeError('base64UrlDecode expects a string');
    let s = str.replace(/-/g, '+').replace(/_/g, '/');
    const pad = s.length % 4;
    if (pad === 2) s += '==';
    else if (pad === 3) s += '=';
    else if (pad !== 0) throw new Error('invalid base64url string');
    return atob(s);
  }

  /**
   * Parses the expiry timestamp out of a Kick or Twitch playlist URL.
   *
   * Kick / Amazon IVS:
   *   ?token=<JWT>   (header.payload.signature, base64url encoded)
   *   payload.exp is a Unix-seconds timestamp.
   *
   * Twitch:
   *   ?token=<URL-encoded JSON>
   *   payload.expires is a Unix-seconds timestamp.
   *
   * Returns { platform, expiresAt (ms since epoch) } when known, otherwise null.
   */
  function parsePlaylistUrlExpiry(url) {
    try {
      const u = new URL(url);
      const host = u.hostname.toLowerCase();
      const token = u.searchParams.get('token');
      if (!token) return null;

      // Kick / Amazon IVS — JWT
      if (
        host.endsWith('.playback.live-video.net') ||
        host.endsWith('.playlist.live-video.net')
      ) {
        const parts = token.split('.');
        if (parts.length !== 3) return null;
        const payload = JSON.parse(base64UrlDecode(parts[1]));
        if (typeof payload.exp === 'number') {
          return { platform: 'kick', expiresAt: payload.exp * 1000 };
        }
        return null;
      }

      // Twitch — URL-encoded JSON
      if (host === 'usher.ttvnw.net' || host.endsWith('.playlist.ttvnw.net')) {
        const payload = JSON.parse(token);
        if (typeof payload.expires === 'number') {
          return { platform: 'twitch', expiresAt: payload.expires * 1000 };
        }
        return null;
      }
    } catch {
      // ignore parsing errors — treat as unknown
    }
    return null;
  }

  /**
   * Returns true when the playlist URL's token has already expired, or is
   * within `graceMs` of expiring. Returns false for unknown / non-tokenized
   * URLs so we don't accidentally block valid streams.
   */
  function isPlaylistUrlExpired(url, nowMs, graceMs) {
    const now = typeof nowMs === 'number' ? nowMs : Date.now();
    const grace = typeof graceMs === 'number' ? graceMs : 5000;
    const info = parsePlaylistUrlExpiry(url);
    if (!info) return false;
    return info.expiresAt <= now + grace;
  }

  /**
   * Asks the background service worker for the latest captured playlist URL
   * for this stream's source tab (preferred) or origin host (fallback).
   * Returns the new URL string, or null if nothing newer is available.
   *
   * This is the shared building block used by both pre-flight expiry refresh
   * and the explicit Reload / retry paths — so all three resume strategies
   * end up loading the freshest master playlist URL from the same source tab.
   */
  async function fetchLatestPlaylistUrlFromBackground(stream) {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime ||
      !chrome.runtime.sendMessage
    ) {
      return null;
    }

    const ask = (message) =>
      new Promise((resolve) => {
        try {
          chrome.runtime.sendMessage(message, (res) => {
            if (chrome.runtime.lastError) {
              log('fetchLatestPlaylistUrlFromBackground error', chrome.runtime.lastError.message);
              resolve(null);
            } else {
              resolve(res);
            }
          });
        } catch (err) {
          log('fetchLatestPlaylistUrlFromBackground threw', err);
          resolve(null);
        }
      });

    let resp = null;

    if (typeof stream.sourceTabId === 'number' && stream.sourceTabId >= 0) {
      resp = await ask({ type: 'getLatestPlaylistForTab', tabId: stream.sourceTabId });
    }

    if ((!resp || !resp.ok) && stream.originHost) {
      resp = await ask({ type: 'getLatestPlaylistForOrigin', originHost: stream.originHost });
    }

    if (!resp || !resp.ok || !resp.playlistUrl) return null;
    return resp.playlistUrl;
  }

  /**
   * Filters out audio-only renditions from a list of HLS quality levels.
   *
   * Some sites (notably Twitch) include an `audio_only` variant in the master
   * playlist with no video track. Including it in the quality selector is
   * confusing — the user can switch to it and lose all video. We hide it from
   * the UI; the underlying HLS.js audioTracks list still drives audio language
   * selection separately.
   *
   * A level is treated as audio-only when it has no resolution AND no video
   * codec, OR when its name explicitly says "audio_only".
   *
   * Returns an array of { level, index } pairs preserving the original index
   * (so HLS.js currentLevel assignment still works).
   */
  function filterAudioOnlyLevels(levels) {
    if (!Array.isArray(levels)) return [];
    return levels
      .map((level, index) => ({ level, index }))
      .filter(({ level }) => {
        if (!level) return false;
        const name = String(level.name || '').toLowerCase();
        if (name.includes('audio_only') || name === 'audio only') return false;
        const hasResolution =
          (typeof level.height === 'number' && level.height > 0) ||
          (typeof level.width === 'number' && level.width > 0);
        if (hasResolution) return true;
        const codecs = String(level.videoCodec || level.codecs || '').toLowerCase();
        // If we know there is a video codec, keep it even without a height value.
        if (codecs && !/^(mp4a|opus|vorbis|ec-3|ac-3)/.test(codecs)) {
          // codecs may contain comma-separated values like "avc1.64001f,mp4a.40.2"
          if (/avc|hev|hvc|vp0?9|av01/.test(codecs)) return true;
        }
        // Nothing identifies this as a video rendition → treat as audio-only.
        return false;
      });
  }

  function populateAudioTracks(stream, hls) {
    const audioSelect = stream.dom.audioSelect;
    if (!audioSelect) return;

    const tracks = hls.audioTracks || [];

    if (tracks.length <= 1) {
      audioSelect.style.display = 'none';
      return;
    }

    audioSelect.innerHTML = '';
    audioSelect.style.display = '';

    const defaultOpt = document.createElement('option');
    defaultOpt.value = '-1';
    defaultOpt.textContent = 'Default Audio';
    audioSelect.appendChild(defaultOpt);

    tracks.forEach((track, index) => {
      const opt = document.createElement('option');
      opt.value = String(index);
      opt.textContent = track.name || track.lang || `Audio ${index + 1}`;
      audioSelect.appendChild(opt);
    });

    audioSelect.disabled = false;
    audioSelect.value = String(hls.audioTrack ?? -1);

    audioSelect.onchange = () => {
      const idx = parseInt(audioSelect.value, 10);
      if (!isNaN(idx)) {
        hls.audioTrack = idx;
      }
    };

    // Listen for audio track changes from HLS
    hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
      populateAudioTracks(stream, hls);
    });
  }

  function startInactivityMonitor() {
    if (inactivityTimer) return;
    inactivityTimer = setInterval(() => {
      const now = Date.now();
      for (const stream of streams) {
        if (!stream.hls && !stream.usesNativeHls) continue;
        if (stream.ended) continue;
        if (!stream.lastDataTime) continue;
        if (now - stream.lastDataTime > 10000) {
          markStreamEnded(stream);
        }
      }
    }, 2000);
  }

  function refreshLayoutState() {
    const ordered = getActiveStreamsInDomOrder();
    const signature = ordered.map((s) => s.url).join('|');

    if (signature !== lastLayoutSignature) {
      streams.length = 0;
      streams.push(...ordered);
      lastLayoutSignature = signature;
      updateStreamCount();
      saveLayoutToSession();
      return;
    }

    // Keep the grid sizing fresh even if nothing structural changed.
    applyGridLayout();
  }

  function startLayoutTracking() {
    if (!gridEl) return;

    refreshLayoutState();

    if (layoutObserver) {
      layoutObserver.disconnect();
    }
    layoutObserver = new MutationObserver(() => refreshLayoutState());
    layoutObserver.observe(gridEl, { childList: true });

    if (layoutSyncTimer) {
      clearInterval(layoutSyncTimer);
    }
    layoutSyncTimer = setInterval(refreshLayoutState, 2000);
  }

  function markStreamEnded(stream) {
    if (stream.ended) return;
    stream.ended = true;
    try {
      if (stream.dom.endedOverlay) {
        stream.dom.endedOverlay.classList.add('visible');
      }
      if (stream.dom.video) {
        stream.dom.video.pause();
      }
      if (stream.hls) {
        stream.hls.stopLoad();
      }
    } catch (e) {
      log('Error while marking stream ended', e);
    }
    startRetryForStream(stream);
  }

  function clearEnded(stream) {
    if (!stream.ended) return;
    stream.ended = false;
    try {
      if (stream.dom.endedOverlay) {
        stream.dom.endedOverlay.classList.remove('visible');
      }
    } catch (e) {
      log('Error while clearing ended state', e);
    }
  }

  function cancelStreamRetry(stream) {
    if (stream.retryTimeoutId) {
      clearTimeout(stream.retryTimeoutId);
      stream.retryTimeoutId = null;
    }
  }

  function scheduleRetry(stream) {
    cancelStreamRetry(stream);
    if (config.retryMaxAttempts <= 0) return;
    if (stream.retryAttempts >= config.retryMaxAttempts) return;

    const delayMs = config.retryIntervalSeconds * 1000;
    stream.retryTimeoutId = setTimeout(async () => {
      if (!stream.ended) {
        cancelStreamRetry(stream);
        return;
      }

      const success = await retryCheckForStream(stream);
      if (success) {
        stream.retryAttempts = 0;
        cancelStreamRetry(stream);
        return;
      }

      stream.retryAttempts += 1;
      scheduleRetry(stream);
    }, delayMs);
  }

  async function retryCheckForStream(stream) {
    const newUrl = await fetchLatestPlaylistUrlFromBackground(stream);
    if (!newUrl) return false;
    if (stream.destroyed) return false;

    stream.url = newUrl;
    stream.dom.urlInput.value = newUrl;

    initializeStreamPlayback(stream);
    return true;
  }

  function startRetryForStream(stream) {
    stream.retryAttempts = 0;
    scheduleRetry(stream);
  }

  function showFooter(stream) {
    const footer = stream.dom.footer;
    if (!footer) return;
    footer.classList.add('visible');
    if (stream.footerHideTimer) {
      clearTimeout(stream.footerHideTimer);
      stream.footerHideTimer = null;
    }
    stream.footerHideTimer = setTimeout(() => {
      hideFooter(stream);
    }, config.footerHideDelayMs);
  }

  function hideFooter(stream) {
    const footer = stream.dom.footer;
    if (!footer) return;
    footer.classList.remove('visible');
    if (stream.footerHideTimer) {
      clearTimeout(stream.footerHideTimer);
      stream.footerHideTimer = null;
    }
  }

  function createStreamCard(url, originTitle) {
    const container = document.createElement('div');
    container.className = 'stream';

    const header = document.createElement('div');
    header.className = 'stream-header';

    const titleText = document.createElement('span');
    titleText.className = 'stream-title-text';
    titleText.textContent = originTitle || 'Stream';
    header.appendChild(titleText);
    container.appendChild(header);

    const video = document.createElement('video');
    video.controls = true;
    video.muted = true;
    video.playsInline = true;
    container.appendChild(video);

    const endedOverlay = document.createElement('div');
    endedOverlay.className = 'stream-ended-overlay';
    endedOverlay.textContent = 'Stream ended';
    container.appendChild(endedOverlay);

    const footer = document.createElement('div');
    footer.className = 'stream-footer';

    const footerLeft = document.createElement('div');
    footerLeft.className = 'stream-footer-left';

    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = 'HLS';

    const urlInput = document.createElement('input');
    urlInput.className = 'stream-url-input';
    urlInput.type = 'text';
    urlInput.readOnly = true;
    urlInput.name = 'stream-url';
    urlInput.id = `stream-url-${++urlInputCounter}`;
    urlInput.value = url;

    footerLeft.appendChild(badge);
    footerLeft.appendChild(urlInput);

    const footerRight = document.createElement('div');
    footerRight.className = 'stream-footer-right';

    const qualitySelect = document.createElement('select');
    qualitySelect.className = 'stream-quality';
    qualitySelect.disabled = true;
    qualitySelect.innerHTML = '<option>Loading...</option>';

    const audioSelect = document.createElement('select');
    audioSelect.className = 'stream-audio';
    audioSelect.style.display = 'none';
    audioSelect.disabled = true;

    const reloadBtn = document.createElement('button');
    reloadBtn.className = 'stream-button';
    reloadBtn.textContent = 'Reload';

    const openSourceBtn = document.createElement('button');
    openSourceBtn.className = 'stream-button';
    openSourceBtn.textContent = 'Open page';

    const removeBtn = document.createElement('button');
    removeBtn.className = 'stream-button danger';
    removeBtn.textContent = '✕';

    footerRight.appendChild(qualitySelect);
    footerRight.appendChild(audioSelect);
    footerRight.appendChild(reloadBtn);
    footerRight.appendChild(openSourceBtn);
    footerRight.appendChild(removeBtn);

    footer.appendChild(footerLeft);
    footer.appendChild(footerRight);

    container.appendChild(footer);
    gridEl.appendChild(container);

    return {
      container,
      header,
      titleText,
      video,
      urlInput,
      qualitySelect,
      audioSelect,
      reloadBtn,
      openSourceBtn,
      removeBtn,
      endedOverlay,
      footer
    };
  }

  function setupFooterAutoHide(stream) {
    const container = stream.dom.container;
    const footer = stream.dom.footer;

    const trigger = () => {
      showFooter(stream);
    };

    container.addEventListener('mouseenter', trigger);
    container.addEventListener('mousemove', trigger);
    footer.addEventListener('mouseenter', trigger);

    // Show briefly on initial creation
    showFooter(stream);
  }

  function setupTitleScrolling(stream) {
    const titleText = stream.dom.titleText;
    if (!titleText) return;

    titleText.addEventListener('mouseenter', () => {
      if (!config.scrollTitlesOnHover) return;
      if (titleText.scrollWidth > titleText.clientWidth) {
        titleText.classList.add('scrolling');
      }
    });

    titleText.addEventListener('mouseleave', () => {
      titleText.classList.remove('scrolling');
    });
  }

  function setupDragAndDrop(stream) {
    const el = stream.dom.container;
    el.draggable = true;

    el.addEventListener('dragstart', (e) => {
      try {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', stream.url);
      } catch {
        // ignore
      }
      el.classList.add('dragging');
      showFooter(stream);
    });

    el.addEventListener('dragend', () => {
      el.classList.remove('dragging');
      el.classList.remove('drag-over');
    });

    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (e.dataTransfer) {
        e.dataTransfer.dropEffect = 'move';
      }
      el.classList.add('drag-over');
    });

    el.addEventListener('dragleave', () => {
      el.classList.remove('drag-over');
    });

    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('drag-over');
      let sourceUrl = '';
      try {
        sourceUrl = e.dataTransfer.getData('text/plain');
      } catch {
        return;
      }
      const targetUrl = stream.url;
      if (!sourceUrl || sourceUrl === targetUrl) return;
      swapStreamsByUrl(sourceUrl, targetUrl);
    });
  }

  function swapStreamsByUrl(urlA, urlB) {
    const indexA = streams.findIndex((s) => s.url === urlA);
    const indexB = streams.findIndex((s) => s.url === urlB);
    if (indexA === -1 || indexB === -1 || indexA === indexB) return;

    const streamA = streams[indexA];
    const streamB = streams[indexB];

    // Swap in the array
    streams[indexA] = streamB;
    streams[indexB] = streamA;

    // Swap DOM nodes
    const nodeA = streamA.dom.container;
    const nodeB = streamB.dom.container;
    const siblingA = nodeA.nextSibling;
    const siblingB = nodeB.nextSibling;

    if (siblingA === nodeB) {
      gridEl.insertBefore(nodeB, nodeA);
    } else if (siblingB === nodeA) {
      gridEl.insertBefore(nodeA, nodeB);
    } else {
      if (siblingA) {
        gridEl.insertBefore(nodeB, siblingA);
      } else {
        gridEl.appendChild(nodeB);
      }
      if (siblingB) {
        gridEl.insertBefore(nodeA, siblingB);
      } else {
        gridEl.appendChild(nodeA);
      }
    }

    saveLayoutToSession();
  }


  async function initializeStreamPlayback(stream) {
    const { video, qualitySelect } = stream.dom;

    cancelStreamRetry(stream);
    clearEnded(stream);

    stream.lastDataTime = Date.now();
    stream.ended = false;

    // Pre-flight: if the URL token has expired (Kick JWT, Twitch JSON token),
    // try to grab a fresh URL from the source tab before we waste time on a
    // load that's guaranteed to 403.
    if (isPlaylistUrlExpired(stream.url)) {
      log('Stream URL token is expired or near-expiry, refreshing from origin', stream.url);
      try {
        const refreshed = await fetchLatestPlaylistUrlFromBackground(stream);
        if (refreshed && refreshed !== stream.url && !isPlaylistUrlExpired(refreshed)) {
          stream.url = refreshed;
          if (stream.dom.urlInput) stream.dom.urlInput.value = refreshed;
          log('Pre-flight refresh succeeded', refreshed);
        } else if (!refreshed) {
          log('Pre-flight refresh: background has no newer URL; trying current URL anyway');
        }
      } catch (err) {
        log('Pre-flight refresh threw', err);
      }
      if (stream.destroyed) return;
    }

    // Reset UI
    qualitySelect.disabled = true;
    qualitySelect.innerHTML = '<option>Loading...</option>';

    // Clear old hls instance
    if (stream.hls) {
      try {
        stream.hls.destroy();
      } catch {
        // ignore
      }
      stream.hls = null;
    }

    // Reset video element
    try {
      video.pause();
      video.removeAttribute('src');
      video.load();
    } catch {
      // ignore
    }

    stream.usesNativeHls = false;

    // Try to use master playlist for better audio/quality support (Chaturbate, etc.)
    const effectiveUrl = getMasterPlaylistUrl(stream.url) || stream.url;
    if (effectiveUrl !== stream.url) {
      log('Using master playlist instead of rendition:', effectiveUrl);
    }

    // Hls.js path
    if (typeof Hls !== 'undefined' && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        // Better handling for streams with separate audio (Chaturbate, etc.)
        enableWebVTT: false,
        maxBufferLength: 30
      });
      stream.hls = hls;

      const updateActivity = () => {
        stream.lastDataTime = Date.now();
        if (stream.ended) clearEnded(stream);
      };

      hls.loadSource(effectiveUrl);
      hls.attachMedia(video);

      // Handle quality levels
      hls.on(Hls.Events.MANIFEST_PARSED, (event, data) => {
        log('MANIFEST_PARSED for stream', stream.url, data);

        updateActivity();

        const levels = (data && data.levels) || [];
        qualitySelect.innerHTML = '';

        const autoOpt = document.createElement('option');
        autoOpt.value = '-1';
        autoOpt.textContent = 'Auto';
        qualitySelect.appendChild(autoOpt);

        const visibleLevels = filterAudioOnlyLevels(levels);
        visibleLevels.forEach(({ level, index }) => {
          const opt = document.createElement('option');
          opt.value = String(index);
          const res = level.height ? `${level.height}p` : '';
          const br = level.bitrate ? `${(level.bitrate / 1000).toFixed(0)} kbps` : '';
          const label = [res, br].filter(Boolean).join(' ') || `Level ${index + 1}`;
          opt.textContent = label;
          qualitySelect.appendChild(opt);
        });

        qualitySelect.disabled = false;
        qualitySelect.value = '-1';

        // Populate audio tracks if available (important for Chaturbate-style streams)
        populateAudioTracks(stream, hls);

        video
          .play()
          .catch((err) => {
            log('Autoplay blocked, user interaction required', err);
          });
      });

      hls.on(Hls.Events.FRAG_LOADED, () => {
        updateActivity();
      });

      hls.on(Hls.Events.LEVEL_UPDATED, () => {
        updateActivity();
      });

      hls.on(Hls.Events.ERROR, (event, data) => {
        log('HLS error for stream', stream.url, data);
        // Handling is via inactivity + retries
      });

      qualitySelect.onchange = () => {
        const value = parseInt(qualitySelect.value, 10);
        if (isNaN(value) || value === -1) {
          hls.currentLevel = -1;
        } else {
          hls.currentLevel = value;
        }
      };

      startInactivityMonitor();
      return;
    }

    // Native HLS path (e.g. Safari)
    if (video.canPlayType('application/vnd.apple.mpegurl')) {
      stream.usesNativeHls = true;
      video.src = stream.url;

      const updateActivity = () => {
        stream.lastDataTime = Date.now();
        if (stream.ended) clearEnded(stream);
      };

      video.addEventListener('timeupdate', updateActivity);
      video.addEventListener('progress', updateActivity);
      video.addEventListener('playing', updateActivity);
      video.addEventListener('ended', () => {
        markStreamEnded(stream);
      });

      video.addEventListener('loadedmetadata', () => {
        video
          .play()
          .catch((err) => {
            log('Autoplay blocked (native), user interaction required', err);
          });
      });

      qualitySelect.disabled = true;
      qualitySelect.innerHTML = '<option>Native</option>';

      startInactivityMonitor();
      return;
    }

    // No HLS support at all
    qualitySelect.disabled = true;
    qualitySelect.innerHTML = '<option>No HLS support</option>';
    setGlobalError('HLS is not supported in this browser.');
    log('HLS not supported in this environment');
  }

  async function reloadStreamFromOrigin(stream) {
    showFooter(stream);
    cancelStreamRetry(stream);
    clearEnded(stream);
    stream.ended = false;

    const newUrl = await fetchLatestPlaylistUrlFromBackground(stream);

    if (stream.destroyed) return;

    // If background didn't give us anything, keep using the current URL.
    if (newUrl) {
      stream.url = newUrl;
      stream.dom.urlInput.value = newUrl;
    }

    initializeStreamPlayback(stream);
  }


  function addStream(url, originPageUrl, originHost, originTitle, sourceTabId) {
    // Avoid exact duplicates by URL
    const existing = streams.find((s) => s.url === url);
    if (existing) {
      log('Stream already added, ignoring duplicate', url);
      return;
    }

    log('Adding stream', url);

    let host = originHost;
    if (!host && originPageUrl) {
      try {
        host = new URL(originPageUrl).host;
      } catch {
        host = null;
      }
    }

    const dom = createStreamCard(url, originTitle || host || 'Stream');
    const stream = {
      url,
      originPageUrl: originPageUrl || null,
      originHost: host || null,
      originTitle: originTitle || null,
      sourceTabId:
        typeof sourceTabId === 'number' && !Number.isNaN(sourceTabId)
          ? sourceTabId
          : null,
      dom,
      hls: null,
      audioSelect: dom.audioSelect, // reference for audio track UI
      usesNativeHls: false,
      lastDataTime: Date.now(),
      ended: false,
      retryAttempts: 0,
      retryTimeoutId: null,
      footerHideTimer: null,
      destroyed: false,
      destroy: null
    };

    dom.removeBtn.addEventListener('click', () => {
      if (stream.destroy) {
        stream.destroy();
      }
    });

    dom.reloadBtn.addEventListener('click', () => {
      reloadStreamFromOrigin(stream);
    });

    dom.openSourceBtn.addEventListener('click', () => {
      showFooter(stream);
      const targetUrl =
        stream.originPageUrl ||
        (stream.originHost ? 'https://' + stream.originHost : null) ||
        stream.url;
      if (!targetUrl) return;

      if (typeof chrome !== 'undefined' && chrome.tabs && chrome.tabs.create) {
        chrome.tabs.create({ url: targetUrl });
      } else {
        window.open(targetUrl, '_blank');
      }
    });

    stream.destroy = function () {
      stream.destroyed = true;
      const idx = streams.indexOf(stream);
      if (idx !== -1) {
        streams.splice(idx, 1);
      }

      cancelStreamRetry(stream);
      hideFooter(stream);

      try {
        if (stream.hls) {
          stream.hls.destroy();
        }
      } catch {
        // ignore
      }
      stream.hls = null;

      try {
        if (dom.video) {
          dom.video.pause();
          dom.video.removeAttribute('src');
          dom.video.load();
        }
      } catch {
        // ignore
      }

      if (dom.container.parentNode === gridEl) {
        gridEl.removeChild(dom.container);
      }

      updateStreamCount();
      if (streams.length === 0) {
        clearLayoutFromSession();
      } else {
        saveLayoutToSession();
      }
    };

    streams.push(stream);
    setupDragAndDrop(stream);
    setupFooterAutoHide(stream);
    setupTitleScrolling(stream);
    initializeStreamPlayback(stream);
    updateStreamCount();
    saveLayoutToSession();
  }

  function getInitialStreamFromQuery() {
    try {
      const params = new URLSearchParams(window.location.search);
      const src = params.get('src');
      const origin = params.get('origin');
      const originHost = params.get('originHost');
      const originTitle = params.get('originTitle');
      const sourceTabIdRaw = params.get('sourceTabId');

      let sourceTabId = null;
      if (sourceTabIdRaw != null) { // eslint-disable-line eqeqeq
        const n = Number(sourceTabIdRaw);
        if (!Number.isNaN(n)) {
          sourceTabId = n;
        }
      }

      if (!src) return null;
      return {
        url: src,
        originPageUrl: origin || null,
        originHost: originHost || null,
        originTitle: originTitle || null,
        sourceTabId
      };
    } catch (err) {
      log('Error parsing query params', err);
      return null;
    }
  }

  function initMessaging() {
    if (
      typeof chrome === 'undefined' ||
      !chrome.runtime ||
      !chrome.runtime.onMessage
    ) {
      return;
    }

    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'addStream' && msg.url) {
        addStream(
          msg.url,
          msg.originPageUrl || null,
          msg.originHost || null,
          msg.originTitle || null,
          typeof msg.sourceTabId === 'number' ? msg.sourceTabId : null
        );
        sendResponse && sendResponse({ ok: true });
      }
    });
  }

  const LAYOUT_STORAGE_KEY = 'hlsMultiPlayerLayout';

  function saveLayoutToSession() {
    try {
      if (typeof sessionStorage === 'undefined') return;
      const layout = getLayoutSnapshot();
      sessionStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layout));
    } catch (e) {
      log('Failed to save layout to sessionStorage', e);
    }
  }

  function loadLayoutFromSession() {
    try {
      if (typeof sessionStorage === 'undefined') return null;
      const raw = sessionStorage.getItem(LAYOUT_STORAGE_KEY);
      if (!raw) return null;
      const layout = JSON.parse(raw);
      if (!Array.isArray(layout)) return null;
      return layout;
    } catch (e) {
      log('Failed to load layout from sessionStorage', e);
      return null;
    }
  }

  function clearLayoutFromSession() {
    try {
      if (typeof sessionStorage === 'undefined') return;
      sessionStorage.removeItem(LAYOUT_STORAGE_KEY);
    } catch (e) {
      log('Failed to clear layout from sessionStorage', e);
    }
  }

  function exportLayout() {
    try {
      const layout = getLayoutSnapshot();
      const json = JSON.stringify(layout, null, 2);

      // Try modern clipboard API first
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(json).then(() => {
          const status = document.getElementById('global-status');
          if (status) {
            const original = status.textContent;
            status.textContent = 'Layout copied to clipboard!';
            setTimeout(() => { status.textContent = original || ''; }, 2000);
          } else {
            window.prompt('Layout JSON (copied to clipboard):', json);
          }
        }).catch(() => {
          window.prompt('Copy this layout JSON to save it:', json);
        });
      } else {
        window.prompt('Copy this layout JSON to save it:', json);
      }
    } catch (e) {
      alert('Failed to export layout: ' + e.message);
    }
  }

  function getLayoutSnapshot() {
    return getActiveStreamsInDomOrder().map((s, index) => ({
      url: s.url,
      originPageUrl: s.originPageUrl || null,
      originHost: s.originHost || null,
      originTitle: s.originTitle || null,
      sourceTabId: typeof s.sourceTabId === 'number' ? s.sourceTabId : null,
      position: index
    }));
  }

  function parseLayoutJSON(text) {
    if (typeof text !== 'string') {
      throw new Error('Layout JSON must be a string');
    }

    const layout = JSON.parse(text);
    if (!Array.isArray(layout)) {
      throw new Error('Layout JSON must be an array');
    }
    return layout;
  }

  function rebuildLayout(layout, options = {}) {
    if (!Array.isArray(layout)) {
      throw new Error('Layout JSON must be an array');
    }

    const {
      addStreamFn = addStream,
      streamStore = streams,
      grid = gridEl
    } = options;

    const existing = streamStore.slice();
    existing.forEach((s) => {
      if (s && typeof s.destroy === 'function') s.destroy();
    });
    streamStore.length = 0;
    if (grid) {
      grid.innerHTML = '';
    }

    const sortedLayout = layout
      .slice()
      .sort((a, b) => {
        const posA = Number.isFinite(a.position) ? a.position : Number.POSITIVE_INFINITY;
        const posB = Number.isFinite(b.position) ? b.position : Number.POSITIVE_INFINITY;
        return posA - posB;
      });

    sortedLayout.forEach((item) => {
      if (!item || typeof item.url !== 'string') return;
      const url = item.url.trim();
      if (!url) return;

      let sourceTabId = null;
      if (typeof item.sourceTabId === 'number') {
        sourceTabId = !Number.isNaN(item.sourceTabId) ? item.sourceTabId : null;
      } else if (
        typeof item.sourceTabId === 'string' &&
        item.sourceTabId.trim() !== '' &&
        !Number.isNaN(Number(item.sourceTabId))
      ) {
        sourceTabId = Number(item.sourceTabId);
      }

      addStreamFn(
        url,
        item.originPageUrl || null,
        item.originHost || null,
        item.originTitle || null,
        sourceTabId
      );
    });

    if (layout.length === 0) {
      updateStreamCount();
      clearLayoutFromSession();
    }
  }

  function importLayoutFromText(text, options) {
    const layout = parseLayoutJSON(text);
    rebuildLayout(layout, options);
    return layout;
  }

  function importLayout() {
    const text = window.prompt('Paste previously exported layout JSON:', '');
    if (!text) return;
    try {
      importLayoutFromText(text);
    } catch (e) {
      alert('Failed to import layout: ' + e.message);
    }
  }

  async function init() {
    await loadPlayerConfig();
    watchPlayerConfigChanges();
    initMessaging();

    if (btnExport) {
      btnExport.addEventListener('click', exportLayout);
    }
    if (btnImport) {
      btnImport.addEventListener('click', importLayout);
    }

    const restoredLayout = loadLayoutFromSession();
    if (restoredLayout && restoredLayout.length > 0) {
      restoredLayout.forEach((item) => {
        if (item && item.url) {
          const n =
            typeof item.sourceTabId === 'number'
              ? item.sourceTabId
              : Number(item.sourceTabId);
          const sourceTabId = !Number.isNaN(n) ? n : null;
          addStream(
            item.url,
            item.originPageUrl || null,
            item.originHost || null,
            item.originTitle || null,
            sourceTabId
          );
        }
      });
    } else {
      const initial = getInitialStreamFromQuery();
      if (initial && initial.url) {
        addStream(
          initial.url,
          initial.originPageUrl,
          initial.originHost,
          initial.originTitle,
          initial.sourceTabId
        );
      } else {
        updateStreamCount();
      }
    }


    startInactivityMonitor();
    startLayoutTracking();

    // Recompute auto-layout columns when the viewport changes size.
    // Debounce so we don't thrash on continuous resize events.
    let resizeRaf = null;
    window.addEventListener('resize', () => {
      if (resizeRaf != null) return; // eslint-disable-line eqeqeq
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        applyGridLayout();
      });
    });

    window.addEventListener('beforeunload', () => {
      if (layoutObserver) {
        layoutObserver.disconnect();
      }
      if (layoutSyncTimer) {
        clearInterval(layoutSyncTimer);
      }
      streams.forEach((s) => {
        try {
          if (s.hls) s.hls.destroy();
        } catch {
          // ignore
        }
      });
    });
  }

  const testApi = {
    parseLayoutJSON,
    rebuildLayout,
    importLayoutFromText,
    getMasterPlaylistUrl,
    filterAudioOnlyLevels,
    base64UrlDecode,
    parsePlaylistUrlExpiry,
    isPlaylistUrlExpired,
    populateAudioTracks,
    computeGridDimensions,
    migrateLayoutOptions,
    normalizeGridDimension,
    MAX_GRID_DIM
  };

  if (typeof window !== 'undefined' && isTesting) {
    window.__PLAYER_TESTING__ = testApi;
    window.__PLAYER_TESTING_INIT__ = init;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = testApi;
  }

  if (!isTesting) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
