// offline-host.js — cihaz içi çeviri modeli için gizli çerçeve.
// Tarayıcı "offscreen" belgesini desteklemiyorsa (Android) arka plan modeli bu çerçevede çalıştırır.
// Yalnızca üst çerçevede; komutlar yalnızca arka plandan gelir.
'use strict';

(() => {
  if (window !== window.top) return;
  const FRAME_ID = 'crtr-offline-host';
  const NONCE_RE = /^[a-z0-9]{4,80}$/;

  function removeFrame() {
    const old = document.getElementById(FRAME_ID);
    if (old) old.remove();
  }
  function frameSrc(nonce) {
    const n = typeof nonce === 'string' && NONCE_RE.test(nonce) ? '&n=' + nonce : '';
    return chrome.runtime.getURL('src/offline/offline.html?host=iframe' + n);
  }
  function openFrame(nonce) {
    removeFrame();
    const f = document.createElement('iframe');
    f.id = FRAME_ID;
    f.src = frameSrc(nonce);
    f.setAttribute('aria-hidden', 'true');
    f.tabIndex = -1;
    f.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;opacity:0;pointer-events:none;';
    (document.body || document.documentElement).appendChild(f);
  }

  Env.onRuntime('offlineHost', (msg, respond) => {
    try { openFrame(msg.n); respond({ ok: true }); } catch (e) { respond({ ok: false }); }
  });
  Env.onRuntime('offlineHostClose', (msg, respond) => {
    removeFrame();
    respond({ ok: true });
  });
})();
