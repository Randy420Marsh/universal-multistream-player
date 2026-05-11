// content.js

(function () {
  if (window.__hlsMultiButtonInjected) return;
  window.__hlsMultiButtonInjected = true;

  const LOG_PREFIX = '[HLSMulti:content]';

  function log(...args) {
    try {
      console.log(LOG_PREFIX, ...args);
    } catch {
      // ignore
    }
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function sendMessage(msg) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(msg, (resp) => {
          if (chrome.runtime.lastError) {
            log('sendMessage error', chrome.runtime.lastError.message);
            resolve(undefined);
          } else {
            resolve(resp);
          }
        });
      } catch (err) {
        log('sendMessage threw', err);
        resolve(undefined);
      }
    });
  }

  async function waitForVideoElement(timeoutMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (document.querySelector('video')) {
        return true;
      }
      await delay(500);
    }
    return false;
  }

  function createOpenButton() {
    const btn = document.createElement('button');
    btn.textContent = 'Open HLS Player';
    btn.style.position = 'fixed';
    btn.style.bottom = '16px';
    btn.style.left = '16px';
    btn.style.zIndex = '2147483647';
    btn.style.padding = '8px 12px';
    btn.style.borderRadius = '4px';
    btn.style.border = 'none';
    btn.style.cursor = 'pointer';
    btn.style.fontSize = '13px';
    btn.style.fontFamily = 'system-ui, sans-serif';
    btn.style.backgroundColor = '#10b981';
    btn.style.color = '#ffffff';
    btn.style.boxShadow = '0 2px 6px rgba(0, 0, 0, 0.35)';
    btn.style.opacity = '0.9';
    btn.style.pointerEvents = 'auto';

    btn.addEventListener('mouseenter', () => {
      btn.style.opacity = '1.0';
    });
    btn.addEventListener('mouseleave', () => {
      btn.style.opacity = '0.9';
    });

    btn.addEventListener('click', async () => {
      btn.disabled = true;
      const originalText = btn.textContent;
      btn.textContent = 'Opening...';

      const resp = await sendMessage({ type: 'openCustomPlayer' });

      if (!resp || !resp.ok) {
        const err = (resp && resp.error) || 'unknown';

        if (err === 'MASTER_NOT_DETECTED') {
          alert(
            'The HLS master playlist has not been detected on this page yet.\n\n' +
            'On Kick, Twitch, and Chaturbate the master playlist is requested\n' +
            'once at the start of playback. If the extension was enabled or\n' +
            'the popup was opened after the stream started, only a single\n' +
            'rendition was captured \u2014 which would limit quality switching\n' +
            'and may fail to play with expired auth.\n\n' +
            'Please refresh this tab and try again once the stream is playing.'
          );
        } else if (err === 'NO_PLAYLIST') {
          alert(
            'No HLS (.m3u8) stream has been detected yet for this tab.\n\n' +
            'Start playback on the page first, then try again.'
          );
        } else {
          alert(
            'Could not open custom HLS player.\n\n' +
            'Make sure the stream is actually playing so an HLS URL (.m3u8) has been detected,\n' +
            'then try again.\n\n' +
            'Error: ' + err
          );
        }
      }

      btn.disabled = false;
      btn.textContent = originalText;
    });

    document.body.appendChild(btn);
    log('Injected Open HLS Player button');
  }

  async function init() {
    log('Content script init...');
    // Optional: wait for a <video> to appear; still allow the button even if not found
    await waitForVideoElement(15000);
    createOpenButton();
  }

  // Inform user if they click the toolbar icon before any HLS was captured
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg) => {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'hlsNoPlaylist') {
        alert(
          'No HLS (.m3u8) stream has been detected yet for this tab.\n\n' +
          'Start playback on the page first, then try again.'
        );
      } else if (msg.type === 'hlsMasterNotDetected') {
        alert(
          'Only a sub-playlist (rendition) has been captured on this page,\n' +
          'not the master playlist. On Kick, Twitch, and Chaturbate the master\n' +
          'is requested once at the start of playback \u2014 if the extension\n' +
          'was enabled or the toolbar icon was clicked after the stream started,\n' +
          'quality switching may not work and the stream may fail with expired auth.\n\n' +
          'Please refresh this tab and try again once the stream is playing.'
        );
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
