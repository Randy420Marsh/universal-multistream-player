/**
 * Unit tests for player.js getMasterPlaylistUrl().
 *
 * Loaded via the same test-mode hook used by importLayout.test.js.
 * Returns null when no rewrite is needed (URL is already optimal OR is opaque
 * and unrecoverable). Returns a rewritten master URL string when one can be
 * derived from a rendition.
 */

describe('getMasterPlaylistUrl', () => {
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

  describe('Kick / Amazon IVS', () => {
    test('returns null for a Kick master URL (already optimal)', () => {
      const { getMasterPlaylistUrl } = loadModule();
      const url =
        'https://fa723fc1b171.us-west-2.playback.live-video.net/api/video/v1/us-west-2.123456789.channel.abc.m3u8?token=jwt';
      expect(getMasterPlaylistUrl(url)).toBeNull();
    });

    test('returns null for a Kick rendition (opaque token, cannot reconstruct)', () => {
      const { getMasterPlaylistUrl } = loadModule();
      const url =
        'https://video-edge-abc.lax03.abs.playlist.live-video.net/v1/playlist/OpaqueTokenBase58.m3u8';
      expect(getMasterPlaylistUrl(url)).toBeNull();
    });
  });

  describe('Twitch', () => {
    test('returns null for a Twitch master URL (usher)', () => {
      const { getMasterPlaylistUrl } = loadModule();
      const url =
        'https://usher.ttvnw.net/api/v2/channel/hls/somechannel.m3u8?sig=abc&token=foo';
      expect(getMasterPlaylistUrl(url)).toBeNull();
    });

    test('returns null for a Twitch rendition (opaque token)', () => {
      const { getMasterPlaylistUrl } = loadModule();
      const url =
        'https://video-edge-abc.lax01.abs.hls.playlist.ttvnw.net/v1/playlist/OpaqueTwitchToken.m3u8';
      expect(getMasterPlaylistUrl(url)).toBeNull();
    });
  });

  describe('Chaturbate', () => {
    test('rewrites /chunklist_<X>_video_<N>_llhls.m3u8 to /llhls.m3u8', () => {
      const { getMasterPlaylistUrl } = loadModule();
      const url =
        'https://edge1-sof.live.mmcdn.com/live-edge/amlst:somemodel-sd-abc/chunklist_b1000000_video_4_llhls.m3u8';
      const result = getMasterPlaylistUrl(url);
      expect(result).toBe(
        'https://edge1-sof.live.mmcdn.com/live-edge/amlst:somemodel-sd-abc/llhls.m3u8'
      );
    });

    test('preserves query string when rewriting chunklist URL', () => {
      const { getMasterPlaylistUrl } = loadModule();
      const url =
        'https://edge1.example.com/stream/chunklist_b500000_video_2_llhls.m3u8?session=xyz';
      const result = getMasterPlaylistUrl(url);
      expect(result).toBe(
        'https://edge1.example.com/stream/llhls.m3u8?session=xyz'
      );
    });

    test('generic chunklist fallback rewrites the filename to llhls.m3u8', () => {
      const { getMasterPlaylistUrl } = loadModule();
      // A path with "chunklist" in the filename but not matching the strict
      // _video_ pattern should still be rewritten via the generic fallback.
      const url = 'https://cdn.example.com/foo/bar/chunklist.m3u8';
      const result = getMasterPlaylistUrl(url);
      expect(result).toBe('https://cdn.example.com/foo/bar/llhls.m3u8');
    });
  });

  describe('unknown / passthrough', () => {
    test('returns null for an arbitrary unrecognised URL', () => {
      const { getMasterPlaylistUrl } = loadModule();
      expect(
        getMasterPlaylistUrl('https://example.com/some/stream.m3u8')
      ).toBeNull();
    });

    test('returns null for invalid URLs (URL constructor throws)', () => {
      const { getMasterPlaylistUrl } = loadModule();
      expect(getMasterPlaylistUrl('not a url')).toBeNull();
    });

    test('returns null for an already-master /llhls.m3u8 URL', () => {
      const { getMasterPlaylistUrl } = loadModule();
      // Already a master; should not be rewritten and currently returns null
      // because the chunklist-detection branches don't match.
      const url = 'https://edge1.example.com/stream/llhls.m3u8';
      expect(getMasterPlaylistUrl(url)).toBeNull();
    });
  });
});
