/**
 * Unit tests for player.js computeGridDimensions(),
 * normalizeGridDimension(), and migrateLayoutOptions().
 *
 * computeGridDimensions is the pure layout-decision function; the DOM
 * wrapper applyGridLayout just calls it and applies CSS. By testing the
 * pure function we cover every layout permutation deterministically.
 */

describe('layout dimension helpers', () => {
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

  // normalizeGridDimension --------------------------------------------

  describe('normalizeGridDimension', () => {
    test("returns 'auto' for the literal string 'auto'", () => {
      const { normalizeGridDimension } = loadModule();
      expect(normalizeGridDimension('auto')).toBe('auto');
    });

    test('clamps numbers into [1, MAX_GRID_DIM]', () => {
      const { normalizeGridDimension, MAX_GRID_DIM } = loadModule();
      expect(normalizeGridDimension(0)).toBe(1);
      expect(normalizeGridDimension(-5)).toBe(1);
      expect(normalizeGridDimension(1)).toBe(1);
      expect(normalizeGridDimension(MAX_GRID_DIM)).toBe(MAX_GRID_DIM);
      expect(normalizeGridDimension(MAX_GRID_DIM + 100)).toBe(MAX_GRID_DIM);
    });

    test('coerces numeric strings', () => {
      const { normalizeGridDimension } = loadModule();
      expect(normalizeGridDimension('3')).toBe(3);
      expect(normalizeGridDimension('10')).toBe(10);
    });

    test("falls back to 'auto' for garbage", () => {
      const { normalizeGridDimension } = loadModule();
      expect(normalizeGridDimension('manual')).toBe('auto');
      expect(normalizeGridDimension(undefined)).toBe('auto');
      expect(normalizeGridDimension(null)).toBe('auto');
      expect(normalizeGridDimension(NaN)).toBe('auto');
    });

    test('floors non-integer numbers', () => {
      const { normalizeGridDimension } = loadModule();
      expect(normalizeGridDimension(2.9)).toBe(2);
      expect(normalizeGridDimension(7.1)).toBe(7);
    });
  });

  // migrateLayoutOptions ----------------------------------------------

  describe('migrateLayoutOptions', () => {
    test('uses new keys when present', () => {
      const { migrateLayoutOptions } = loadModule();
      expect(migrateLayoutOptions({ maxColumns: 3, maxRows: 'auto' })).toEqual({
        maxColumns: 3,
        maxRows: 'auto'
      });
      expect(migrateLayoutOptions({ maxColumns: 'auto', maxRows: 2 })).toEqual({
        maxColumns: 'auto',
        maxRows: 2
      });
    });

    test("migrates legacy layoutMode='auto' to both 'auto'", () => {
      const { migrateLayoutOptions } = loadModule();
      expect(migrateLayoutOptions({ layoutMode: 'auto', maxGridColumns: 5 })).toEqual({
        maxColumns: 'auto',
        maxRows: 'auto'
      });
    });

    test("migrates legacy layoutMode='manual' to a column pin", () => {
      const { migrateLayoutOptions } = loadModule();
      expect(migrateLayoutOptions({ layoutMode: 'manual', maxGridColumns: 4 })).toEqual({
        maxColumns: 4,
        maxRows: 'auto'
      });
    });

    test('returns both auto for empty / unknown storage shapes', () => {
      const { migrateLayoutOptions } = loadModule();
      expect(migrateLayoutOptions({})).toEqual({ maxColumns: 'auto', maxRows: 'auto' });
      expect(migrateLayoutOptions({ layoutMode: 'weird' })).toEqual({
        maxColumns: 'auto',
        maxRows: 'auto'
      });
    });

    test('enforces the one-or-none-pinned invariant when storage was corrupted', () => {
      const { migrateLayoutOptions } = loadModule();
      // Both pinned in storage \u2014 must collapse to column-pin only.
      expect(migrateLayoutOptions({ maxColumns: 3, maxRows: 2 })).toEqual({
        maxColumns: 3,
        maxRows: 'auto'
      });
    });
  });

  // computeGridDimensions ---------------------------------------------

  describe('computeGridDimensions', () => {
    const landscape = { width: 1920, height: 1080 };
    const portrait = { width: 1080, height: 1920 };

    describe('edge cases', () => {
      test('zero streams \u2192 1x1 placeholder, rows grow naturally', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 0,
            maxColumns: 'auto',
            maxRows: 'auto',
            viewport: landscape
          })
        ).toEqual({ cols: 1, rows: 1, fillRows: false });
      });

      test('one stream \u2192 1x1 filling the available height', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 1,
            maxColumns: 'auto',
            maxRows: 'auto',
            viewport: landscape
          })
        ).toEqual({ cols: 1, rows: 1, fillRows: true });
      });

      test('one stream ignores pin settings (always 1x1)', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 1,
            maxColumns: 5,
            maxRows: 'auto',
            viewport: landscape
          })
        ).toEqual({ cols: 1, rows: 1, fillRows: true });
      });
    });

    describe('both auto \u2014 smart tiling', () => {
      test('landscape, 4 streams \u2192 2 cols x 2 rows', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 4,
            maxColumns: 'auto',
            maxRows: 'auto',
            viewport: landscape
          })
        ).toEqual({ cols: 2, rows: 2, fillRows: false });
      });

      test('landscape, 9 streams \u2192 3 cols x 3 rows', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 9,
            maxColumns: 'auto',
            maxRows: 'auto',
            viewport: landscape
          })
        ).toEqual({ cols: 3, rows: 3, fillRows: false });
      });

      test('portrait, 4 streams \u2192 narrower (2 cols x 2 rows)', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 4,
            maxColumns: 'auto',
            maxRows: 'auto',
            viewport: portrait
          })
        ).toEqual({ cols: 2, rows: 2, fillRows: false });
      });

      test('portrait, 6 streams \u2192 still capped at 2 cols', () => {
        const { computeGridDimensions } = loadModule();
        // sqrt(6) \u2248 2.45 \u2192 ceil = 3, but portrait caps cols at 2 \u2192 cols=2, rows=3
        expect(
          computeGridDimensions({
            activeCount: 6,
            maxColumns: 'auto',
            maxRows: 'auto',
            viewport: portrait
          })
        ).toEqual({ cols: 2, rows: 3, fillRows: false });
      });
    });

    describe('column-pinned (the portrait-stack case)', () => {
      test('1 column, 5 streams \u2192 1 col x 5 rows (stacked vertically)', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 5,
            maxColumns: 1,
            maxRows: 'auto',
            viewport: portrait
          })
        ).toEqual({ cols: 1, rows: 5, fillRows: false });
      });

      test('3 columns, 7 streams \u2192 3 cols x 3 rows (last row partial)', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 7,
            maxColumns: 3,
            maxRows: 'auto',
            viewport: landscape
          })
        ).toEqual({ cols: 3, rows: 3, fillRows: false });
      });

      test('column cap exceeds stream count \u2192 clamp to stream count', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 2,
            maxColumns: 5,
            maxRows: 'auto',
            viewport: landscape
          })
        ).toEqual({ cols: 2, rows: 1, fillRows: false });
      });
    });

    describe('row-pinned (the wide-monitor strip case)', () => {
      test('1 row, 6 streams \u2192 6 cols x 1 row (filling height)', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 6,
            maxColumns: 'auto',
            maxRows: 1,
            viewport: landscape
          })
        ).toEqual({ cols: 6, rows: 1, fillRows: true });
      });

      test('2 rows, 7 streams \u2192 4 cols x 2 rows (last cell empty)', () => {
        const { computeGridDimensions } = loadModule();
        // ceil(7 / 2) = 4
        expect(
          computeGridDimensions({
            activeCount: 7,
            maxColumns: 'auto',
            maxRows: 2,
            viewport: landscape
          })
        ).toEqual({ cols: 4, rows: 2, fillRows: true });
      });

      test('row cap exceeds stream count \u2192 clamp', () => {
        const { computeGridDimensions } = loadModule();
        expect(
          computeGridDimensions({
            activeCount: 2,
            maxColumns: 'auto',
            maxRows: 5,
            viewport: landscape
          })
        ).toEqual({ cols: 1, rows: 2, fillRows: true });
      });
    });

    describe('defensive: both pinned (UI should prevent this)', () => {
      test('both pinned still yields a usable grid (column wins)', () => {
        const { computeGridDimensions } = loadModule();
        const { cols, rows } = computeGridDimensions({
          activeCount: 6,
          maxColumns: 2,
          maxRows: 2,
          viewport: landscape
        });
        expect(cols).toBe(2);
        // rows is capped at maxRows even if streams overflow
        expect(rows).toBeLessThanOrEqual(2);
        expect(rows).toBeGreaterThanOrEqual(1);
      });
    });
  });
});
