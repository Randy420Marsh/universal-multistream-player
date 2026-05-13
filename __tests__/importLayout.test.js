describe('importLayoutFromText', () => {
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

  test('throws on malformed JSON input', () => {
    const { importLayoutFromText } = loadModule();
    const opts = {
      addStreamFn: jest.fn(),
      streamStore: [],
      grid: document.getElementById('grid')
    };

    expect(() => importLayoutFromText('not-json', opts)).toThrow();
  });

  test('throws when layout JSON is not an array', () => {
    const { importLayoutFromText } = loadModule();
    const opts = {
      addStreamFn: jest.fn(),
      streamStore: [],
      grid: document.getElementById('grid')
    };

    expect(() => importLayoutFromText(JSON.stringify({ url: 'https://example.com/stream' }), opts)).toThrow(
      /array/i
    );
  });

  test('rebuilds layout, clearing existing streams and adding valid entries', () => {
    const { importLayoutFromText } = loadModule();
    const grid = document.getElementById('grid');
    grid.innerHTML = '<div class="stale"></div>';

    const destroyedStream = { destroy: jest.fn() };
    const streamStore = [destroyedStream];
    const addStreamFn = jest.fn();

    const layout = [
      {
        url: ' https://example.com/one.m3u8 ',
        originPageUrl: 'https://example.com/page',
        originHost: 'example.com',
        originTitle: 'Example',
        sourceTabId: '7'
      },
      { url: '   ' },
      { url: 'https://example.com/two.m3u8', sourceTabId: null }
    ];

    importLayoutFromText(JSON.stringify(layout), { addStreamFn, streamStore, grid });

    expect(destroyedStream.destroy).toHaveBeenCalled();
    expect(streamStore).toHaveLength(0);
    expect(grid.innerHTML).toBe('');
    expect(addStreamFn).toHaveBeenCalledTimes(2);
    expect(addStreamFn).toHaveBeenNthCalledWith(
      1,
      'https://example.com/one.m3u8',
      'https://example.com/page',
      'example.com',
      'Example',
      7,
      null
    );
    expect(addStreamFn).toHaveBeenNthCalledWith(
      2,
      'https://example.com/two.m3u8',
      null,
      null,
      null,
      null,
      null
    );
  });
});
