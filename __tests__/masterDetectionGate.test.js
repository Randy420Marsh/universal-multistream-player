/**
 * Unit tests for background.js master-detection gating.
 *
 * The gate refuses to open the player when:
 *   - the origin tab is on a known platform (Kick, Twitch), AND
 *   - the captured playlist URL scores < 2 (i.e. we only saw a rendition).
 *
 * On unknown sites the gate is permissive — whatever was captured is allowed.
 */

const {
  isKnownPlatformOrigin,
  shouldGateOnMissingMaster,
  KNOWN_PLATFORM_HOST_SUFFIXES
} = require('../background');

describe('isKnownPlatformOrigin', () => {
  test('matches the bare apex domains', () => {
    expect(isKnownPlatformOrigin('kick.com')).toBe(true);
    expect(isKnownPlatformOrigin('twitch.tv')).toBe(true);
  });

  test('matches www and other subdomains', () => {
    expect(isKnownPlatformOrigin('www.twitch.tv')).toBe(true);
    expect(isKnownPlatformOrigin('player.kick.com')).toBe(true);
  });

  test('is case-insensitive', () => {
    expect(isKnownPlatformOrigin('WWW.TWITCH.TV')).toBe(true);
    expect(isKnownPlatformOrigin('Kick.Com')).toBe(true);
  });

  test('does not match unrelated hosts that happen to contain the suffix', () => {
    // "evil-twitch.tv.example.com" should NOT match (suffix matching is anchored
    // to the right after a dot).
    expect(isKnownPlatformOrigin('evil-twitch.tv.example.com')).toBe(false);
    // "fake-kick.com.example.org" should NOT match.
    expect(isKnownPlatformOrigin('fake-kick.com.example.org')).toBe(false);
    // A host that merely ENDS in "twitch.tv" without a preceding dot would
    // be a spoof attempt: "spoofedtwitch.tv" → ends with "twitch.tv" but the
    // character before is not a dot.
    expect(isKnownPlatformOrigin('spoofedtwitch.tv')).toBe(false);
  });

  test('returns false for falsy / non-string input', () => {
    expect(isKnownPlatformOrigin('')).toBe(false);
    expect(isKnownPlatformOrigin(null)).toBe(false);
    expect(isKnownPlatformOrigin(undefined)).toBe(false);
    expect(isKnownPlatformOrigin(42)).toBe(false);
  });

  test('returns false for unknown platforms', () => {
    expect(isKnownPlatformOrigin('youtube.com')).toBe(false);
    expect(isKnownPlatformOrigin('example.com')).toBe(false);
  });

  test('Chaturbate is NOT a gated platform (CDN blocks extension origin)', () => {
    expect(isKnownPlatformOrigin('chaturbate.com')).toBe(false);
    expect(isKnownPlatformOrigin('m.chaturbate.com')).toBe(false);
  });

  test('exposes the suffix list for inspection', () => {
    expect(KNOWN_PLATFORM_HOST_SUFFIXES).toEqual(
      expect.arrayContaining(['kick.com', 'twitch.tv'])
    );
    expect(KNOWN_PLATFORM_HOST_SUFFIXES).not.toContain('chaturbate.com');
  });
});

describe('shouldGateOnMissingMaster', () => {
  // Sample URLs at each score level
  const KICK_MASTER =
    'https://fa723.us-west-2.playback.live-video.net/api/video/v1/foo.m3u8?token=jwt'; // score 3
  const KICK_RENDITION =
    'https://video-edge-abc.lax03.abs.playlist.live-video.net/v1/playlist/opaque.m3u8'; // score 1
  const TWITCH_MASTER =
    'https://usher.ttvnw.net/api/v2/channel/hls/foo.m3u8?sig=abc&token=foo'; // score 3
  const TWITCH_RENDITION =
    'https://video-edge-abc.lax01.abs.hls.playlist.ttvnw.net/v1/playlist/opaque.m3u8'; // score 1
  const CHATURBATE_MASTER =
    'https://edge1.mmcdn.com/live-edge/amlst:foo/llhls.m3u8'; // score 2
  const CHATURBATE_RENDITION =
    'https://edge1.mmcdn.com/live-edge/amlst:foo/chunklist_b1000000_video_4_llhls.m3u8'; // score 1
  const UNKNOWN_MASTER = 'https://cdn.example.com/stream/master.m3u8'; // score 2
  const UNKNOWN_RANDOM = 'https://example.com/random.m3u8'; // score 0

  describe('gated platforms (Kick, Twitch) — allow only master', () => {
    test('Kick + master → allowed', () => {
      expect(shouldGateOnMissingMaster(KICK_MASTER, 'kick.com')).toBe(false);
    });

    test('Kick + rendition → gated', () => {
      expect(shouldGateOnMissingMaster(KICK_RENDITION, 'kick.com')).toBe(true);
      expect(shouldGateOnMissingMaster(KICK_RENDITION, 'player.kick.com')).toBe(true);
    });

    test('Twitch + master → allowed', () => {
      expect(shouldGateOnMissingMaster(TWITCH_MASTER, 'www.twitch.tv')).toBe(false);
    });

    test('Twitch + rendition → gated', () => {
      expect(shouldGateOnMissingMaster(TWITCH_RENDITION, 'www.twitch.tv')).toBe(true);
      expect(shouldGateOnMissingMaster(TWITCH_RENDITION, 'twitch.tv')).toBe(true);
    });

    test('Chaturbate + master → allowed', () => {
      expect(shouldGateOnMissingMaster(CHATURBATE_MASTER, 'chaturbate.com')).toBe(false);
    });

    test('Chaturbate + rendition → allowed (not gated)', () => {
      // Chaturbate is no longer in the gated list — renditions play fine.
      expect(shouldGateOnMissingMaster(CHATURBATE_RENDITION, 'chaturbate.com')).toBe(false);
    });
  });

  describe('unknown platforms — permissive', () => {
    test('unknown origin + master → allowed', () => {
      expect(shouldGateOnMissingMaster(UNKNOWN_MASTER, 'example.com')).toBe(false);
    });

    test('unknown origin + unknown score → allowed', () => {
      // We cannot tell whether example.com has a master we missed, so we let
      // the user try whatever was captured.
      expect(shouldGateOnMissingMaster(UNKNOWN_RANDOM, 'example.com')).toBe(false);
    });

    test('empty origin → never gated', () => {
      expect(shouldGateOnMissingMaster(KICK_RENDITION, '')).toBe(false);
      expect(shouldGateOnMissingMaster(KICK_RENDITION, null)).toBe(false);
    });
  });
});
