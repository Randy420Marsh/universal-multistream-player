/**
 * Unit tests for player.js checkStreamActivity() (when a stream is marked as
 * ended) and fetchLatestPlaylistUrlFromBackground() (refreshing its URL).
 */

describe('player stream upkeep', () => {
  const loadModule = () => {
    jest.resetModules();
    document.body.innerHTML = `
      <div id="grid"></div>
      <div id="global-status"></div>
      <div id="error-global"></div>
    `;
    window.__HLS_PLAYER_TESTING__ = true;
    return require('../player');
  };

  afterEach(() => {
    jest.restoreAllMocks();
    delete global.chrome;
  });

  const makeStream = (isLive, video) => ({
    hls: { stopLoad: jest.fn() },
    isLive,
    ended: false,
    lastDataTime: 1000,
    lastPlayhead: 0,
    dom: { video: { currentTime: 0, paused: false, ended: false, pause: jest.fn(), ...video } }
  });

  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(console, 'log').mockImplementation(() => {});
  });
  afterEach(() => jest.useRealTimers());

  test('a live stream without data for 10 seconds is ended', () => {
    const { checkStreamActivity } = loadModule();
    const stream = makeStream(true, { currentTime: 5 });
    checkStreamActivity(stream, 10000);
    expect(stream.ended).toBe(false);
    checkStreamActivity(stream, 12000);
    expect(stream.ended).toBe(true);
  });

  test('a fully loaded recording keeps playing until its real end', () => {
    const { checkStreamActivity } = loadModule();
    const stream = makeStream(false);
    for (let now = 2000; now < 60000; now += 2000) {
      stream.dom.video.currentTime += 2;
      checkStreamActivity(stream, now);
    }
    expect(stream.ended).toBe(false);
    stream.dom.video.ended = true;
    checkStreamActivity(stream, 60000);
    expect(stream.ended).toBe(true);
  });

  test('a paused recording is not ended, a stuck one is', () => {
    const { checkStreamActivity } = loadModule();
    const paused = makeStream(false, { paused: true });
    checkStreamActivity(paused, 60000);
    expect(paused.ended).toBe(false);

    const stuck = makeStream(false);
    checkStreamActivity(stuck, 12000);
    expect(stuck.ended).toBe(true);
  });

  test('asks for its own page and takes over the matching audio playlist', async () => {
    const { fetchLatestPlaylistUrlFromBackground } = loadModule();
    const sendMessage = jest.fn((msg, cb) => cb({ ok: true, playlistUrl: 'v2', audioUrl: 'a2' }));
    global.chrome = { runtime: { sendMessage } };
    const stream = { url: 'v1', audioUrl: 'a1', sourceTabId: 7, originPageUrl: 'https://kick.com/foo' };
    await expect(fetchLatestPlaylistUrlFromBackground(stream)).resolves.toBe('v2');
    expect(sendMessage.mock.calls[0][0]).toEqual({
      type: 'getLatestPlaylist', tabId: 7, originPageUrl: 'https://kick.com/foo'
    });
    expect(stream.audioUrl).toBe('a2');
  });

  test('keeps its URL and audio when the page is unknown', async () => {
    const { fetchLatestPlaylistUrlFromBackground } = loadModule();
    global.chrome = { runtime: { sendMessage: (msg, cb) => cb({ ok: false }) } };
    const stream = { url: 'v1', audioUrl: 'a1', sourceTabId: 7, originPageUrl: 'https://kick.com/foo' };
    await expect(fetchLatestPlaylistUrlFromBackground(stream)).resolves.toBeNull();
    expect(stream.audioUrl).toBe('a1');
  });
});
