/**
 * Unit tests for player.js populateAudioTracks().
 *
 * Builds a minimal stub of the HLS.js API surface:
 *   hls.audioTracks   — array of { name, lang }
 *   hls.audioTrack    — currently-selected index (getter/setter)
 *   hls.on()          — event registration (we only need AUDIO_TRACKS_UPDATED)
 *
 * Global `Hls.Events.AUDIO_TRACKS_UPDATED` is also stubbed.
 */

describe('populateAudioTracks', () => {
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
    // Stub the global Hls before requiring player.js. The module reads
    // Hls.Events.AUDIO_TRACKS_UPDATED inside populateAudioTracks at call
    // time, so it's enough to have it available on window/global.
    global.Hls = {
      Events: { AUDIO_TRACKS_UPDATED: 'audioTracksUpdated' }
    };
    window.Hls = global.Hls;
    return require('../player');
  };

  /** Build a minimal stub hls instance with controllable audioTracks. */
  function makeHls({ tracks = [], audioTrack = -1 } = {}) {
    const listeners = new Map();
    return {
      audioTracks: tracks,
      audioTrack,
      on(event, fn) {
        if (!listeners.has(event)) listeners.set(event, []);
        listeners.get(event).push(fn);
      },
      // Test helper: invoke all registered listeners for a given event.
      __emit(event, ...args) {
        const fns = listeners.get(event) || [];
        fns.forEach((fn) => fn(...args));
      },
      __listenerCount(event) {
        return (listeners.get(event) || []).length;
      }
    };
  }

  /** Build a minimal stream object with the DOM fields the function reads. */
  function makeStream() {
    const audioSelect = document.createElement('select');
    audioSelect.style.display = 'none';
    audioSelect.disabled = true;
    return { dom: { audioSelect } };
  }

  test('hides the selector when there are zero or one audio tracks', () => {
    const { populateAudioTracks } = loadModule();
    const stream = makeStream();

    // Zero tracks
    populateAudioTracks(stream, makeHls({ tracks: [] }));
    expect(stream.dom.audioSelect.style.display).toBe('none');

    // One track (still hidden — nothing to choose between)
    populateAudioTracks(stream, makeHls({ tracks: [{ name: 'English' }] }));
    expect(stream.dom.audioSelect.style.display).toBe('none');
  });

  test('populates the selector with a Default option and each track when 2+ tracks exist', () => {
    const { populateAudioTracks } = loadModule();
    const stream = makeStream();
    const hls = makeHls({
      tracks: [
        { name: 'English', lang: 'en' },
        { name: 'Spanish', lang: 'es' }
      ],
      audioTrack: 0
    });

    populateAudioTracks(stream, hls);

    const sel = stream.dom.audioSelect;
    expect(sel.style.display).toBe('');
    expect(sel.disabled).toBe(false);
    // 1 Default + 2 tracks
    expect(sel.options.length).toBe(3);
    expect(sel.options[0].value).toBe('-1');
    expect(sel.options[0].textContent).toBe('Default Audio');
    expect(sel.options[1].textContent).toBe('English');
    expect(sel.options[2].textContent).toBe('Spanish');
    // Reflects hls.audioTrack
    expect(sel.value).toBe('0');
  });

  test('falls back to lang then "Audio N" when name is missing', () => {
    const { populateAudioTracks } = loadModule();
    const stream = makeStream();
    const hls = makeHls({
      tracks: [
        { lang: 'en' },         // no name
        {}                      // no name, no lang
      ]
    });

    populateAudioTracks(stream, hls);

    expect(stream.dom.audioSelect.options[1].textContent).toBe('en');
    expect(stream.dom.audioSelect.options[2].textContent).toBe('Audio 2');
  });

  test('user-changing the selector writes back to hls.audioTrack', () => {
    const { populateAudioTracks } = loadModule();
    const stream = makeStream();
    const hls = makeHls({
      tracks: [{ name: 'A' }, { name: 'B' }],
      audioTrack: -1
    });

    populateAudioTracks(stream, hls);

    const sel = stream.dom.audioSelect;
    sel.value = '1';
    sel.onchange();

    expect(hls.audioTrack).toBe(1);
  });

  test('registers a handler for AUDIO_TRACKS_UPDATED that re-populates', () => {
    const { populateAudioTracks } = loadModule();
    const stream = makeStream();
    const hls = makeHls({
      tracks: [{ name: 'A' }, { name: 'B' }]
    });

    populateAudioTracks(stream, hls);
    expect(hls.__listenerCount('audioTracksUpdated')).toBe(1);

    // Simulate HLS.js learning about a third track and emitting the event.
    hls.audioTracks = [{ name: 'A' }, { name: 'B' }, { name: 'C' }];
    hls.__emit('audioTracksUpdated');

    // After re-population there are now 1 Default + 3 tracks = 4 options.
    expect(stream.dom.audioSelect.options.length).toBe(4);
    expect(stream.dom.audioSelect.options[3].textContent).toBe('C');
  });

  test('does nothing when the stream has no audioSelect DOM element', () => {
    const { populateAudioTracks } = loadModule();
    const stream = { dom: { audioSelect: null } };
    const hls = makeHls({ tracks: [{ name: 'A' }, { name: 'B' }] });
    // Just verifying it does not throw.
    expect(() => populateAudioTracks(stream, hls)).not.toThrow();
  });
});
