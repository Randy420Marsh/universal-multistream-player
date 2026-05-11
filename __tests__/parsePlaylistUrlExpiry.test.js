/**
 * Unit tests for player.js parsePlaylistUrlExpiry() and isPlaylistUrlExpired().
 *
 * Kick URLs carry a JWT in the `token` query param; payload.exp is the expiry
 * (Unix seconds). Twitch URLs carry a URL-encoded JSON blob in `token` with
 * an `expires` field (also Unix seconds).
 */

describe('parsePlaylistUrlExpiry / isPlaylistUrlExpired', () => {
  const setupDom = () => {
    document.body.innerHTML = `
      <div id="grid"></div>
      <div id="global-status"></div>
      <div id="error-global"></div>
      <button id="btnExport"></button>
      <button id="btnImport"></button>
    `;
  };

  const loadModule = () => {
    jest.resetModules();
    setupDom();
    window.__HLS_PLAYER_TESTING__ = true;
    return require('../player');
  };

  // Helpers --------------------------------------------------------------

  /** Encode a string as base64url (no padding). */
  function b64url(str) {
    return Buffer.from(str, 'utf-8')
      .toString('base64')
      .replace(/=+$/, '')
      .replace(/\+/g, '-')
      .replace(/\//g, '_');
  }

  /** Build a fake but well-formed JWT carrying the given payload. */
  function makeJwt(payload) {
    const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const body = b64url(JSON.stringify(payload));
    const sig = b64url('signaturedoesnotmatter');
    return `${header}.${body}.${sig}`;
  }

  // base64UrlDecode -----------------------------------------------------

  describe('base64UrlDecode', () => {
    test('decodes a padded base64url string', () => {
      const { base64UrlDecode } = loadModule();
      // "hello" → "aGVsbG8="
      expect(base64UrlDecode('aGVsbG8')).toBe('hello');
    });

    test('decodes URL-safe characters (- and _)', () => {
      const { base64UrlDecode } = loadModule();
      // Bytes 0xff 0xff 0xff → base64 "////" → base64url "____"
      // We just check it doesn't throw and round-trips through a JSON payload.
      const json = JSON.stringify({ foo: 'bar/baz+qux' });
      const encoded = b64url(json);
      expect(JSON.parse(base64UrlDecode(encoded))).toEqual({ foo: 'bar/baz+qux' });
    });

    test('throws on non-string input', () => {
      const { base64UrlDecode } = loadModule();
      expect(() => base64UrlDecode(null)).toThrow(TypeError);
      expect(() => base64UrlDecode(42)).toThrow(TypeError);
    });
  });

  // Kick (JWT) ----------------------------------------------------------

  describe('Kick / Amazon IVS JWT', () => {
    test('parses exp from a Kick master URL', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const jwt = makeJwt({ exp: 1700000000, channel: 'abc' });
      const url = `https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/us-west-2.123.channel.abc.m3u8?token=${jwt}`;
      const result = parsePlaylistUrlExpiry(url);
      expect(result).toEqual({ platform: 'kick', expiresAt: 1700000000 * 1000 });
    });

    test('parses exp from a Kick rendition URL', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const jwt = makeJwt({ exp: 1800000000 });
      const url = `https://video-edge-abc.lax03.abs.playlist.live-video.net/v1/playlist/Opaque.m3u8?token=${jwt}`;
      const result = parsePlaylistUrlExpiry(url);
      expect(result).toEqual({ platform: 'kick', expiresAt: 1800000000 * 1000 });
    });

    test('returns null when JWT payload has no exp', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const jwt = makeJwt({ channel: 'abc' }); // no exp
      const url = `https://x.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=${jwt}`;
      expect(parsePlaylistUrlExpiry(url)).toBeNull();
    });

    test('returns null when token is not a 3-part JWT', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const url = 'https://x.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=notajwt';
      expect(parsePlaylistUrlExpiry(url)).toBeNull();
    });

    test('returns null for malformed JWT body (base64 garbage)', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const url = 'https://x.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=aaa.bbb.ccc';
      expect(parsePlaylistUrlExpiry(url)).toBeNull();
    });
  });

  // Twitch (JSON) -------------------------------------------------------

  describe('Twitch JSON token', () => {
    test('parses expires from a Twitch master URL', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const payload = JSON.stringify({ expires: 1700000123, channel: 'foo' });
      const url = `https://usher.ttvnw.net/api/v2/channel/hls/foo.m3u8?sig=abc&token=${encodeURIComponent(payload)}`;
      const result = parsePlaylistUrlExpiry(url);
      expect(result).toEqual({ platform: 'twitch', expiresAt: 1700000123 * 1000 });
    });

    test('parses expires from a Twitch rendition URL', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const payload = JSON.stringify({ expires: 1700000456 });
      const url = `https://video-edge-abc.lax01.abs.hls.playlist.ttvnw.net/v1/playlist/OpaqueToken.m3u8?token=${encodeURIComponent(payload)}`;
      const result = parsePlaylistUrlExpiry(url);
      expect(result).toEqual({ platform: 'twitch', expiresAt: 1700000456 * 1000 });
    });

    test('returns null when Twitch token JSON has no expires', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const payload = JSON.stringify({ channel: 'foo' });
      const url = `https://usher.ttvnw.net/api/v2/channel/hls/foo.m3u8?token=${encodeURIComponent(payload)}`;
      expect(parsePlaylistUrlExpiry(url)).toBeNull();
    });

    test('returns null for malformed Twitch JSON token', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      const url = 'https://usher.ttvnw.net/api/v2/channel/hls/foo.m3u8?token=notjson';
      expect(parsePlaylistUrlExpiry(url)).toBeNull();
    });
  });

  // Generic / unknown ---------------------------------------------------

  describe('unknown / unsupported URLs', () => {
    test('returns null for an unknown host', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      expect(parsePlaylistUrlExpiry('https://example.com/stream.m3u8?token=abc')).toBeNull();
    });

    test('returns null when no token query param is present', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      expect(parsePlaylistUrlExpiry('https://usher.ttvnw.net/api/v2/channel/hls/foo.m3u8')).toBeNull();
    });

    test('returns null for invalid URL strings', () => {
      const { parsePlaylistUrlExpiry } = loadModule();
      expect(parsePlaylistUrlExpiry('not a url')).toBeNull();
    });
  });

  // isPlaylistUrlExpired ------------------------------------------------

  describe('isPlaylistUrlExpired', () => {
    test('false for URLs with no expiry info', () => {
      const { isPlaylistUrlExpired } = loadModule();
      // Important: unknown URLs must NOT report as expired, otherwise we'd
      // block valid streams from sites we don't have token-parsing support for.
      expect(isPlaylistUrlExpired('https://example.com/stream.m3u8')).toBe(false);
    });

    test('true when JWT exp is in the past', () => {
      const { isPlaylistUrlExpired } = loadModule();
      const past = Math.floor((Date.now() - 60_000) / 1000);
      const jwt = makeJwt({ exp: past });
      const url = `https://x.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=${jwt}`;
      expect(isPlaylistUrlExpired(url)).toBe(true);
    });

    test('false when JWT exp is well in the future', () => {
      const { isPlaylistUrlExpired } = loadModule();
      const future = Math.floor((Date.now() + 60 * 60_000) / 1000); // +1h
      const jwt = makeJwt({ exp: future });
      const url = `https://x.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=${jwt}`;
      expect(isPlaylistUrlExpired(url)).toBe(false);
    });

    test('true within the default grace window (5s)', () => {
      const { isPlaylistUrlExpired } = loadModule();
      const now = Date.now();
      // Expires in 3 seconds → within 5s grace → should report as expired.
      const exp = Math.floor((now + 3000) / 1000);
      const jwt = makeJwt({ exp });
      const url = `https://x.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=${jwt}`;
      expect(isPlaylistUrlExpired(url, now)).toBe(true);
    });

    test('honours custom nowMs and graceMs arguments', () => {
      const { isPlaylistUrlExpired } = loadModule();
      const jwt = makeJwt({ exp: 1000 }); // expires at t=1_000_000 ms
      const url = `https://x.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=${jwt}`;
      // At t=999_000 with 500ms grace → not expired (gap is 1000ms > 500ms grace).
      expect(isPlaylistUrlExpired(url, 999_000, 500)).toBe(false);
      // At t=999_500 with 500ms grace → expired (gap is 500ms <= 500ms grace).
      expect(isPlaylistUrlExpired(url, 999_500, 500)).toBe(true);
    });

    test('true when Twitch token expires field is in the past', () => {
      const { isPlaylistUrlExpired } = loadModule();
      const past = Math.floor((Date.now() - 60_000) / 1000);
      const payload = JSON.stringify({ expires: past });
      const url = `https://usher.ttvnw.net/api/v2/channel/hls/foo.m3u8?token=${encodeURIComponent(payload)}`;
      expect(isPlaylistUrlExpired(url)).toBe(true);
    });
  });
});
