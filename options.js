// options.js

(function () {
  const MAX_GRID_DIM = 10;

  const DEFAULTS = {
    multiPlayer: true,
    retryIntervalSeconds: 10,
    retryMaxAttempts: 3,
    scrollTitlesOnHover: false,
    // Layout: at most ONE of these may be a number; the other must be 'auto'.
    // Both 'auto' means smart aspect-aware tiling.
    maxColumns: 'auto',
    maxRows: 'auto',
    // Local-network streaming: shows a "Share" button in the player header
    // that explains how to cast/mirror the tab to another LAN device.
    localStreaming: false
  };

  function $(id) {
    return document.getElementById(id);
  }

  /**
   * Normalise a select value to either 'auto' or an integer in [1, MAX_GRID_DIM].
   * Mirrors the same helper in player.js — they MUST stay in sync.
   */
  function normalizeGridDimension(value) {
    if (value === 'auto') return 'auto';
    if (value === null || value === undefined) return 'auto';
    if (typeof value !== 'number' && typeof value !== 'string') return 'auto';
    if (typeof value === 'string' && value.trim() === '') return 'auto';
    const n = Number(value);
    if (!Number.isFinite(n)) return 'auto';
    return Math.min(MAX_GRID_DIM, Math.max(1, Math.floor(n)));
  }

  /**
   * Translate either the new keys or the legacy (layoutMode + maxGridColumns)
   * keys into the canonical { maxColumns, maxRows } pair. Mirrors the
   * migration helper in player.js — they MUST stay in sync.
   */
  function migrateLayoutOptions(items) {
    let maxColumns;
    let maxRows;

    const hasNewKeys = 'maxColumns' in items || 'maxRows' in items;
    if (hasNewKeys) {
      maxColumns = normalizeGridDimension(items.maxColumns);
      maxRows = normalizeGridDimension(items.maxRows);
    } else if (items.layoutMode === 'auto') {
      maxColumns = 'auto';
      maxRows = 'auto';
    } else if (items.layoutMode === 'manual') {
      maxColumns = normalizeGridDimension(items.maxGridColumns);
      maxRows = 'auto';
    } else {
      maxColumns = 'auto';
      maxRows = 'auto';
    }

    // Enforce the one-or-none-pinned invariant. Column pin wins because it's
    // by far the more common case.
    if (maxColumns !== 'auto' && maxRows !== 'auto') {
      maxRows = 'auto';
    }
    return { maxColumns, maxRows };
  }

  /**
   * When the user selects a specific number for one dimension, force the
   * OTHER dimension to 'auto' so the layout never gets over-constrained.
   * This runs on every `change` event of either select.
   */
  function applyOneOrNonePinnedInvariant(changedId) {
    const otherId = changedId === 'maxColumns' ? 'maxRows' : 'maxColumns';
    const changedValue = $(changedId).value;
    if (changedValue !== 'auto') {
      $(otherId).value = 'auto';
    }
  }

  function restoreOptions() {
    // Ask for both new and legacy keys so migration can pick the right values.
    chrome.storage.sync.get(
      {
        multiPlayer: DEFAULTS.multiPlayer,
        retryIntervalSeconds: DEFAULTS.retryIntervalSeconds,
        retryMaxAttempts: DEFAULTS.retryMaxAttempts,
        scrollTitlesOnHover: DEFAULTS.scrollTitlesOnHover,
        maxColumns: DEFAULTS.maxColumns,
        maxRows: DEFAULTS.maxRows,
        localStreaming: DEFAULTS.localStreaming,
        // Legacy:
        maxGridColumns: undefined,
        layoutMode: undefined
      },
      (items) => {
        $('multiPlayer').checked = !!items.multiPlayer;

        const interval = Number(items.retryIntervalSeconds);
        $('retryInterval').value = !Number.isNaN(interval)
          ? Math.min(60, Math.max(3, interval))
          : DEFAULTS.retryIntervalSeconds;

        const attempts = Number(items.retryMaxAttempts);
        $('retryMax').value = !Number.isNaN(attempts)
          ? Math.min(5, Math.max(1, attempts))
          : DEFAULTS.retryMaxAttempts;

        $('scrollTitles').checked = !!items.scrollTitlesOnHover;

        const { maxColumns, maxRows } = migrateLayoutOptions(items);
        $('maxColumns').value = String(maxColumns);
        $('maxRows').value = String(maxRows);

        const localCheckbox = $('localStreaming');
        if (localCheckbox) localCheckbox.checked = !!items.localStreaming;
      }
    );
  }

  function saveOptions() {
    const multiPlayer = $('multiPlayer').checked;

    let retryIntervalSeconds = Number($('retryInterval').value);
    if (Number.isNaN(retryIntervalSeconds)) retryIntervalSeconds = DEFAULTS.retryIntervalSeconds;
    retryIntervalSeconds = Math.min(60, Math.max(3, retryIntervalSeconds));

    let retryMaxAttempts = Number($('retryMax').value);
    if (Number.isNaN(retryMaxAttempts)) retryMaxAttempts = DEFAULTS.retryMaxAttempts;
    retryMaxAttempts = Math.min(5, Math.max(1, retryMaxAttempts));

    const scrollTitlesOnHover = $('scrollTitles').checked;

    const maxColumns = normalizeGridDimension($('maxColumns').value);
    let maxRows = normalizeGridDimension($('maxRows').value);
    // Belt-and-braces: enforce the invariant once more before writing.
    if (maxColumns !== 'auto' && maxRows !== 'auto') {
      maxRows = 'auto';
      $('maxRows').value = 'auto';
    }

    const localCheckbox = $('localStreaming');
    const localStreaming = !!(localCheckbox && localCheckbox.checked);

    chrome.storage.sync.set(
      {
        multiPlayer,
        retryIntervalSeconds,
        retryMaxAttempts,
        scrollTitlesOnHover,
        maxColumns,
        maxRows,
        localStreaming
      },
      () => {
        // Clean up legacy keys so storage doesn't accumulate dead values.
        // (Harmless if they don't exist.)
        try {
          chrome.storage.sync.remove(['maxGridColumns', 'layoutMode'], () => {});
        } catch {
          // ignore — not all Chrome versions accept the array form gracefully
        }

        const status = $('status');
        status.textContent = 'Saved.';
        setTimeout(() => {
          status.textContent = '';
        }, 1500);
      }
    );
  }

  document.addEventListener('DOMContentLoaded', () => {
    restoreOptions();

    // Live coupling: pinning one dimension immediately frees the other.
    $('maxColumns').addEventListener('change', () => applyOneOrNonePinnedInvariant('maxColumns'));
    $('maxRows').addEventListener('change', () => applyOneOrNonePinnedInvariant('maxRows'));
  });
  document.getElementById('save').addEventListener('click', saveOptions);
})();
