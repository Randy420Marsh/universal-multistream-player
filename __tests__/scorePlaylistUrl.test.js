/**
 * Unit tests for background.js scorePlaylistUrl().
 *
 * The function is a pure URL classifier with no Chrome API dependencies.
 * background.js wraps its side-effectful API registrations behind a
 * `typeof chrome !== 'undefined'` guard, so this file can be require()d
 * safely in jsdom.
 */

const { scorePlaylistUrl } = require('../background');

describe('scorePlaylistUrl', () => {
  describe('score 3 — master playlists', () => {
    test('Kick / Amazon IVS master playlist (live-video.net)', () => {
      const url =
        'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/us-west-2.123456789.channel.abc123.m3u8?token=eyJhbGciOiJSUzI1NiJ9.payload.sig';
      expect(scorePlaylistUrl(url)).toBe(3);
    });

    test('Twitch usher master playlist', () => {
      const url =
        'https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?sig=abc&token=%7B%22something%22%3Atrue%7D';
      expect(scorePlaylistUrl(url)).toBe(3);
    });
  });

  describe('score 2 — generic / chaturbate masters', () => {
    test('Chaturbate llhls.m3u8 master', () => {
      const url =
        'https://edge1-sof.live.mmcdn.com/live-edge/amlst:somemodel-sd-12345abcdef/llhls.m3u8';
      expect(scorePlaylistUrl(url)).toBe(2);
    });

    test('Generic /index.m3u8 master', () => {
      expect(scorePlaylistUrl('https://cdn.example.com/stream/index.m3u8')).toBe(2);
    });

    test('Generic /master.m3u8 master', () => {
      expect(scorePlaylistUrl('https://cdn.example.com/stream/master.m3u8')).toBe(2);
    });

    test('Generic /variant.m3u8 master', () => {
      expect(scorePlaylistUrl('https://cdn.example.com/stream/variant.m3u8')).toBe(2);
    });
  });

  describe('score 1 — opaque rendition URLs', () => {
    test('Kick rendition (playlist.live-video.net)', () => {
      const url =
        'https://video-edge-12abcd.lax03.abs.hls.live-video.net/v1/playlist/CtwBOpaqueBase58Token12345.m3u8';
      // The exact host above uses a different subdomain pattern in production.
      // Test the documented matcher: *.playlist.live-video.net/v1/playlist/…
      const realUrl =
        'https://video-edge-12abcd.lax03.abs.playlist.live-video.net/v1/playlist/CtwBOpaqueBase58Token12345.m3u8';
      expect(scorePlaylistUrl(realUrl)).toBe(1);
      // The "abs.hls" variant doesn't end in playlist.live-video.net, so it should
      // fall through to 0 (covered below).
      expect(scorePlaylistUrl(url)).toBe(0);
    });

    test('Twitch rendition (playlist.ttvnw.net)', () => {
      const url =
        'https://video-edge-abc123.lax01.abs.hls.playlist.ttvnw.net/v1/playlist/OpaqueTwitchTokenBase64==.m3u8';
      expect(scorePlaylistUrl(url)).toBe(1);
    });

    test('Chaturbate chunklist rendition', () => {
      const url =
        'https://edge1-sof.live.mmcdn.com/live-edge/amlst:somemodel-sd-12345abcdef/chunklist_b1000000_video_4_llhls.m3u8';
      expect(scorePlaylistUrl(url)).toBe(1);
    });
  });

  describe('score 0 — unknown / fallback', () => {
    test('returns 0 for an arbitrary unknown m3u8 URL', () => {
      expect(scorePlaylistUrl('https://example.com/some/random.m3u8')).toBe(0);
    });

    test('returns 0 for a non-URL string (URL constructor throws)', () => {
      expect(scorePlaylistUrl('not a url')).toBe(0);
    });

    test('returns 0 for empty string', () => {
      expect(scorePlaylistUrl('')).toBe(0);
    });
  });

  describe('precedence — master beats rendition when both could match', () => {
    test('a usher.ttvnw.net URL with a chunklist-looking path still scores as Twitch master', () => {
      // Hypothetical: a Twitch master URL whose query string contains "chunklist"
      // should still resolve to 3 because the host check fires first.
      const url = 'https://usher.ttvnw.net/api/v2/channel/hls/foo.m3u8?token=%7B%22chunklist%22%3A1%7D';
      expect(scorePlaylistUrl(url)).toBe(3);
    });
  });
});
