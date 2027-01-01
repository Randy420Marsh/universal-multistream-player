/**
 * Tests for the event handling in background.js: which stream is reported for
 * which tab / page, and that it survives a service worker restart.
 *
 * Uses a small fake of the chrome.* events the service worker listens to.
 */

const CH_A = 'https://kick.com/alpha';
const CH_B = 'https://kick.com/beta';
const master = (name, token = '1') =>
  `https://x.us-west-2.playback.live-video.net/api/video/v1/${name}.m3u8?token=${token}`;

describe('background capture state', () => {
  let chrome;
  let tabs;
  let stored;
  let created;
  let sentToTabs;

  function makeEvent() {
    const listeners = [];
    return {
      addListener: (fn) => listeners.push(fn),
      emit: (...args) => listeners.map((fn) => fn(...args))
    };
  }

  function startServiceWorker() {
    chrome = {
      runtime: {
        lastError: null,
        getURL: (p) => 'chrome-extension://test/' + p,
        onMessage: makeEvent()
      },
      storage: {
        sync: { get: (defaults, cb) => cb(defaults) },
        session: {
          get: (key, cb) => setTimeout(() => cb(stored ? JSON.parse(stored) : {}), 20),
          set: jest.fn((items, cb) => {
            stored = JSON.stringify(items);
            cb();
          })
        }
      },
      tabs: {
        get: async (id) => {
          if (!tabs[id]) throw new Error('No tab with id: ' + id);
          return { id, ...tabs[id] };
        },
        create: jest.fn(({ url }, cb) => {
          created.push(url);
          cb({ id: 900 + created.length });
        }),
        sendMessage: jest.fn((id, msg, cb) => {
          sentToTabs.push({ id, msg });
          cb();
        }),
        onUpdated: makeEvent(),
        onRemoved: makeEvent()
      },
      webRequest: { onCompleted: makeEvent(), onBeforeRequest: makeEvent() },
      action: { onClicked: makeEvent() }
    };
    global.chrome = chrome;
    jest.resetModules();
    require('../background');
  }

  const settle = (ms = 0) => jest.advanceTimersByTimeAsync(ms);

  const capture = (tabId, url, extra = {}) =>
    chrome.webRequest.onCompleted.emit({
      tabId,
      url,
      initiator: new URL(tabs[tabId] ? tabs[tabId].url : CH_A).origin,
      statusCode: 200,
      ...extra
    });

  // history.pushState
  const changeUrl = (tabId, url) => {
    tabs[tabId].url = url;
    chrome.tabs.onUpdated.emit(tabId, { url }, { id: tabId, url });
  };

  // a real page load
  const loadPage = (tabId, url) => {
    chrome.webRequest.onBeforeRequest.emit({ tabId, url, type: 'main_frame' });
    changeUrl(tabId, url);
  };

  const closeTab = (tabId) => {
    delete tabs[tabId];
    chrome.tabs.onRemoved.emit(tabId, {});
  };

  async function send(msg, sender = {}) {
    let response;
    chrome.runtime.onMessage.emit(msg, sender, (r) => { response = r; });
    await settle(50);
    return response;
  }

  const latest = (tabId, originPageUrl) => send({ type: 'getLatestPlaylist', tabId, originPageUrl });
  const open = (tabId) =>
    send({ type: 'openCustomPlayer' }, { tab: { id: tabId, url: tabs[tabId].url, title: 'T' } });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    tabs = { 1: { url: CH_A }, 2: { url: CH_B } };
    stored = null;
    created = [];
    sentToTabs = [];
    startServiceWorker();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    delete global.chrome;
  });

  describe('fallback after the source tab is closed', () => {
    test('returns the stream of the same channel, not the latest of the site', async () => {
      capture(1, master('a'));
      capture(2, master('b'));
      closeTab(1);
      expect(await latest(1, CH_A)).toMatchObject({
        ok: true, playlistUrl: master('a'), source: 'page-fallback'
      });
      expect(await latest(2, CH_B)).toMatchObject({
        ok: true, playlistUrl: master('b'), source: 'tab'
      });
    });

    test('fails when only another channel of the site is known', async () => {
      capture(2, master('b'));
      expect(await latest(1, CH_A)).toEqual({ ok: false, error: 'NO_PLAYLIST_FOR_PAGE' });
      expect(await latest(null, null)).toEqual({ ok: false, error: 'NO_ORIGIN_PAGE' });
    });

    test('picks up a fresh URL from a new tab on the same channel', async () => {
      capture(1, master('a'));
      closeTab(1);
      tabs[3] = { url: CH_A + '?ref=x' };
      capture(3, master('a', '2'));
      expect(await latest(1, CH_A)).toMatchObject({ playlistUrl: master('a', '2') });
    });

    test('a source tab that moved to another channel is not used', async () => {
      capture(1, master('a'));
      await settle(5000);
      loadPage(1, CH_B);
      capture(1, master('b'));
      expect(await latest(1, CH_A)).toMatchObject({ playlistUrl: master('a') });
    });
  });

  describe('service worker restart', () => {
    test('streams and the player tab survive, and messages wait for the restore', async () => {
      capture(1, master('a'));
      await open(1);
      await settle(1000);
      startServiceWorker();
      expect(await latest(1, CH_A)).toMatchObject({ ok: true, playlistUrl: master('a') });
      await open(1);
      expect(created).toHaveLength(1);
      expect(sentToTabs[0]).toMatchObject({ id: 901, msg: { type: 'addStream', url: master('a') } });
    });

    test('events that wake the worker do not overwrite the saved streams', async () => {
      capture(1, master('a'));
      await settle(1000);
      startServiceWorker();
      capture(2, master('b'));
      await settle(1000);
      startServiceWorker();
      expect(await latest(1, CH_A)).toMatchObject({ playlistUrl: master('a') });
      expect(await latest(2, CH_B)).toMatchObject({ playlistUrl: master('b') });
    });

    test('closed tabs are removed from the saved state', async () => {
      capture(1, master('a'));
      await settle(1000);
      closeTab(1);
      capture(1, master('a')); // finishes after the tab is gone
      await settle(1000);
      expect(JSON.parse(stored).hlsCaptureState.tabs).toEqual([]);
    });

    test('repeated playlist polls are not written again', async () => {
      tabs[1].url = 'https://live.example/room';
      for (let i = 0; i < 20; i++) {
        capture(1, `https://cdn.example/live.m3u8?_HLS_msn=${i}&token=t`);
        await settle(1000);
      }
      expect(chrome.storage.session.set).toHaveBeenCalledTimes(1);
      expect(await latest(1, 'https://live.example/room')).toMatchObject({
        playlistUrl: 'https://cdn.example/live.m3u8?_HLS_msn=19&token=t'
      });
    });
  });

  describe('moving to another page in the same tab', () => {
    test('a page load drops the old stream, however recent', async () => {
      capture(1, master('a'));
      loadPage(1, CH_B);
      expect(await open(1)).toEqual({ ok: false, error: 'NO_PLAYLIST' });
    });

    test('a URL change without a load drops the old stream', async () => {
      capture(1, master('a'));
      await settle(5000);
      changeUrl(1, CH_B);
      expect(await open(1)).toEqual({ ok: false, error: 'NO_PLAYLIST' });
      capture(1, master('b'));
      expect(await open(1)).toMatchObject({ ok: true });
      expect(created[0]).toContain(encodeURIComponent(master('b')));
    });

    test('a click that overtakes the URL event does not get the old stream', async () => {
      capture(1, master('a'));
      await settle(5000);
      tabs[1].url = CH_B;
      expect(await open(1)).toEqual({ ok: false, error: 'NO_PLAYLIST' });
    });

    test('a new stream requested just before the URL changes is kept for the new page', async () => {
      capture(1, master('a'));
      await settle(5000);
      capture(1, master('b'));
      await settle(100);
      changeUrl(1, CH_B);
      expect(await latest(1, CH_B)).toMatchObject({ playlistUrl: master('b'), source: 'tab' });
      expect(await latest(1, CH_A)).toMatchObject({ playlistUrl: master('a') });
    });

    test('a last request of the old player is ignored', async () => {
      tabs[1].url = 'https://live.example/a';
      capture(1, 'https://cdn.example/a.m3u8');
      await settle(5000);
      changeUrl(1, 'https://live.example/b');
      capture(1, 'https://cdn.example/a.m3u8');
      expect(await open(1)).toEqual({ ok: false, error: 'NO_PLAYLIST' });
      capture(1, 'https://cdn.example/b.m3u8');
      await settle(20000);
      capture(1, 'https://cdn.example/a.m3u8');
      expect(await latest(1, 'https://live.example/b')).toMatchObject({
        playlistUrl: 'https://cdn.example/b.m3u8'
      });
    });

    test('a late rendition of the old master is ignored too', async () => {
      tabs[1].url = 'https://live.example/a';
      capture(1, 'https://cdn.example/a/master.m3u8');
      capture(1, 'https://cdn.example/a/720p.m3u8');
      await settle(5000);
      changeUrl(1, 'https://live.example/b');
      capture(1, 'https://cdn.example/a/720p.m3u8');
      expect(await open(1)).toEqual({ ok: false, error: 'NO_PLAYLIST' });
    });

    test('the mini player of the previous channel never refreshes another card', async () => {
      capture(1, master('a'));
      await settle(5000);
      changeUrl(1, CH_B);
      await settle(20000);
      capture(1, 'https://e.playlist.live-video.net/v1/playlist/a.m3u8');
      expect(await open(1)).toMatchObject({ ok: false, error: 'MASTER_NOT_DETECTED' });
      expect(await latest(1, CH_B)).toEqual({ ok: false, error: 'NO_PLAYLIST_FOR_PAGE' });
    });

    test('a stream that simply keeps playing after a URL change is found again', async () => {
      tabs[1].url = 'https://live.example/a';
      capture(1, 'https://cdn.example/a.m3u8');
      await settle(5000);
      changeUrl(1, 'https://live.example/a?panel=chat');
      await settle(11000);
      capture(1, 'https://cdn.example/a.m3u8');
      expect(await open(1)).toMatchObject({ ok: true });
    });

    test('sub-pages of a channel and going back keep its stream', async () => {
      capture(1, master('a'));
      await settle(5000);
      changeUrl(1, CH_A + '/about');
      expect(await open(1)).toMatchObject({ ok: true });
      changeUrl(1, 'https://kick.com/browse');
      expect(await open(1)).toEqual({ ok: false, error: 'NO_PLAYLIST' });
      changeUrl(1, CH_A);
      expect(await open(1)).toMatchObject({ ok: true });
    });
  });

  test('the toolbar icon passes on the separate audio playlist', async () => {
    tabs[1].url = 'https://live.example/room';
    const video = 'https://cdn.example/chunklist_1_video_2_llhls.m3u8';
    const audio = 'https://cdn.example/chunklist_3_audio_4_llhls.m3u8';
    capture(1, video);
    capture(1, audio);
    chrome.action.onClicked.emit({ id: 1, ...tabs[1] });
    await settle(50);
    const params = new URL(created[0]).searchParams;
    expect(params.get('src')).toBe(video);
    expect(params.get('audioUrl')).toBe(audio);
  });

  test('a master playlist is not paired with a separate audio playlist', async () => {
    tabs[1].url = 'https://live.example/room';
    capture(1, 'https://cdn.example/master.m3u8');
    capture(1, 'https://cdn.example/chunklist_3_audio_4.m3u8');
    expect(await latest(1, tabs[1].url)).toMatchObject({
      playlistUrl: 'https://cdn.example/master.m3u8', audioUrl: null
    });
  });

  test('a refused playlist does not replace a working one', async () => {
    capture(1, master('a'));
    capture(1, master('a', 'expired'), { statusCode: 403 });
    expect(await latest(1, CH_A)).toMatchObject({ playlistUrl: master('a') });
  });
});

describe('getPageKey', () => {
  const { getPageKey } = require('../background');

  test('identifies a Kick / Twitch channel regardless of query, case and sub-page', () => {
    expect(getPageKey('https://www.twitch.tv/Foo?referrer=raid')).toBe('twitch.tv/foo');
    expect(getPageKey('https://www.twitch.tv/foo/about')).toBe('twitch.tv/foo');
    expect(getPageKey('https://kick.com/foo/')).toBe('kick.com/foo');
  });

  test('keeps recordings, embeds and other channels apart', () => {
    const urls = [
      'https://kick.com/foo',
      'https://kick.com/bar',
      'https://kick.com/foo/videos/123',
      'https://www.twitch.tv/videos/1',
      'https://www.twitch.tv/videos/2',
      'https://player.twitch.tv/?channel=foo',
      'https://player.twitch.tv/?channel=bar'
    ];
    expect(new Set(urls.map(getPageKey)).size).toBe(urls.length);
  });

  test('on other sites the query and routes count, scroll targets do not', () => {
    expect(getPageKey('https://a.example/watch?v=1')).not.toBe(getPageKey('https://a.example/watch?v=2'));
    expect(getPageKey('https://a.example/#/one')).not.toBe(getPageKey('https://a.example/#/two'));
    expect(getPageKey('https://a.example/room#chat')).toBe(getPageKey('https://a.example/room/'));
  });

  test('returns null for anything that is not a web page', () => {
    expect(getPageKey('chrome://extensions')).toBeNull();
    expect(getPageKey('')).toBeNull();
    expect(getPageKey(undefined)).toBeNull();
  });
});
