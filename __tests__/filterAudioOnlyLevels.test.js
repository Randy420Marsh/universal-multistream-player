/**
 * Unit tests for player.js filterAudioOnlyLevels().
 *
 * Twitch master playlists include an `audio_only` variant we don't want to
 * expose in the quality selector. This helper filters such levels while
 * preserving the original index for each kept level (so HLS.js currentLevel
 * assignment still works after filtering).
 */

describe('filterAudioOnlyLevels', () => {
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

  test('returns [] for non-array input', () => {
    const { filterAudioOnlyLevels } = loadModule();
    expect(filterAudioOnlyLevels(null)).toEqual([]);
    expect(filterAudioOnlyLevels(undefined)).toEqual([]);
    expect(filterAudioOnlyLevels('not an array')).toEqual([]);
  });

  test('returns [] for empty array', () => {
    const { filterAudioOnlyLevels } = loadModule();
    expect(filterAudioOnlyLevels([])).toEqual([]);
  });

  test('keeps video levels with explicit resolution', () => {
    const { filterAudioOnlyLevels } = loadModule();
    const levels = [
      { height: 1080, width: 1920, bitrate: 6000000, name: '1080p60' },
      { height: 720, width: 1280, bitrate: 3500000, name: '720p60' },
      { height: 480, width: 854, bitrate: 1500000, name: '480p' }
    ];
    const result = filterAudioOnlyLevels(levels);
    expect(result).toHaveLength(3);
    expect(result.map((r) => r.index)).toEqual([0, 1, 2]);
    expect(result[0].level).toBe(levels[0]);
  });

  test('drops a Twitch-style audio_only level and preserves original indices', () => {
    const { filterAudioOnlyLevels } = loadModule();
    // Mimics what HLS.js exposes for a Twitch master:
    // [0] audio_only, [1..N] video renditions.
    const levels = [
      {
        bitrate: 160000,
        name: 'audio_only',
        codecs: 'mp4a.40.2'
        // no height/width
      },
      { height: 160, width: 284, bitrate: 230000, name: '160p30' },
      { height: 1080, width: 1920, bitrate: 6000000, name: '1080p60' }
    ];
    const result = filterAudioOnlyLevels(levels);
    expect(result).toHaveLength(2);
    // Critically, the kept indices are the ORIGINAL positions (1, 2), not
    // re-numbered to 0, 1 — HLS.js currentLevel uses these.
    expect(result.map((r) => r.index)).toEqual([1, 2]);
    expect(result[0].level.height).toBe(160);
    expect(result[1].level.height).toBe(1080);
  });

  test('drops levels that have no resolution AND only audio codecs', () => {
    const { filterAudioOnlyLevels } = loadModule();
    const levels = [
      { bitrate: 128000, codecs: 'mp4a.40.2' }, // audio-only, no name
      { height: 720, bitrate: 2500000, codecs: 'avc1.64001f,mp4a.40.2' }
    ];
    const result = filterAudioOnlyLevels(levels);
    expect(result).toHaveLength(1);
    expect(result[0].index).toBe(1);
  });

  test('keeps a level with video codec but missing height (e.g. malformed manifest)', () => {
    const { filterAudioOnlyLevels } = loadModule();
    const levels = [
      // No height but codec list contains avc1 → treat as a video level.
      { bitrate: 2500000, codecs: 'avc1.64001f,mp4a.40.2' }
    ];
    const result = filterAudioOnlyLevels(levels);
    expect(result).toHaveLength(1);
    expect(result[0].index).toBe(0);
  });

  test('handles a null entry in the levels array gracefully', () => {
    const { filterAudioOnlyLevels } = loadModule();
    const levels = [null, { height: 720, bitrate: 2500000 }];
    const result = filterAudioOnlyLevels(levels);
    expect(result).toHaveLength(1);
    expect(result[0].index).toBe(1);
  });
});
