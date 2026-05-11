// options.js

(function () {
  const DEFAULTS = {
    multiPlayer: true,
    retryIntervalSeconds: 10,
    retryMaxAttempts: 3,
    scrollTitlesOnHover: false,
    maxGridColumns: 3,
    layoutMode: 'manual'
  };

  function $(id) {
    return document.getElementById(id);
  }

  function restoreOptions() {
    chrome.storage.sync.get(DEFAULTS, (items) => {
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

      const layoutMode = items.layoutMode || DEFAULTS.layoutMode;
      $('layoutMode').value = layoutMode;

      const maxCols = Number(items.maxGridColumns);
      $('maxGridColumns').value = !Number.isNaN(maxCols)
        ? Math.min(8, Math.max(1, maxCols))
        : DEFAULTS.maxGridColumns;
    });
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

    const layoutMode = $('layoutMode').value;

    let maxGridColumns = Number($('maxGridColumns').value);
    if (Number.isNaN(maxGridColumns)) maxGridColumns = DEFAULTS.maxGridColumns;
    maxGridColumns = Math.min(8, Math.max(1, maxGridColumns));

    chrome.storage.sync.set(
      {
        multiPlayer,
        retryIntervalSeconds,
        retryMaxAttempts,
        scrollTitlesOnHover,
        maxGridColumns,
        layoutMode
      },
      () => {
        const status = $('status');
        status.textContent = 'Saved.';
        setTimeout(() => {
          status.textContent = '';
        }, 1500);
      }
    );
  }

  document.addEventListener('DOMContentLoaded', restoreOptions);
  document.getElementById('save').addEventListener('click', saveOptions);
})();
