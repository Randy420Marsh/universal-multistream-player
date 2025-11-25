// options.js

(function () {
  const DEFAULTS = {
    multiPlayer: false,
    retryIntervalSeconds: 10,
    retryMaxAttempts: 3,
    scrollTitlesOnHover: false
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

    chrome.storage.sync.set(
      {
        multiPlayer,
        retryIntervalSeconds,
        retryMaxAttempts,
        scrollTitlesOnHover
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
