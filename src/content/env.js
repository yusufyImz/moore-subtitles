// env.js — Moore Subtitles içerik betiklerinin ortak zemini.
// Arka planla mesajlaşma, sayfa (MAIN) betiğiyle köprü ve ortak ölçüm sayaçları.
// İçerik betikleri manifest sırasıyla yüklenir ve tek kapsamı paylaşır; her dosya bir nesne tanımlar.
'use strict';

const Env = (() => {
  const TAG = '__crtr';
  const LOG_PREFIX = '[Moore]';
  const INJECT_FALLBACK_MS = 300;

  function warn(...args) {
    try { console.warn(LOG_PREFIX, ...args); } catch (e) {}
  }

  // ---------------- arka plan ----------------
  // Yanıt beklenmeyen ileti (olay)
  function send(msg) {
    try {
      const p = chrome.runtime.sendMessage(msg);
      if (p && p.catch) p.catch(() => {});
      return p;
    } catch (e) { return null; }
  }
  // Yanıtlı ileti: geri çağırma ya da söz (hangisi önce gelirse); hata olursa null
  function request(msg) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (val) => { if (!settled) { settled = true; resolve(val); } };
      try {
        const p = chrome.runtime.sendMessage(msg, (res) => {
          try { void chrome.runtime.lastError; } catch (e) {}
          done(res);
        });
        if (p && typeof p.then === 'function') p.then(done, () => done(null));
      } catch (e) { done(null); }
    });
  }

  // Arka plandan/menüden gelen komutlar: komut başına bir işleyici.
  // İşleyici true dönerse yanıt sonradan verilir (Chrome kuralı).
  const runtimeHandlers = new Map();
  function onRuntime(cmd, handler) {
    if (runtimeHandlers.has(cmd)) warn('komut işleyicisi değişti:', cmd);
    runtimeHandlers.set(cmd, handler);
  }
  try {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      const handler = msg && runtimeHandlers.get(msg.cmd);
      if (!handler) return undefined;
      try { return handler(msg, sendResponse); } catch (e) { warn(e); return undefined; }
    });
  } catch (e) {}

  // ---------------- sayfa (MAIN) köprüsü ----------------
  // Sayfadan gelen veri taklit edilebilir: yalnızca capture/note olarak, kırpılıp arka plana gider.
  const pageHandlers = new Map();
  let hookReady = false;
  function onPage(type, handler) { pageHandlers.set(type, handler); }
  function toPage(type) {
    try { window.postMessage({ [TAG]: true, dir: 'down', type }, '*'); } catch (e) {}
  }
  window.addEventListener('message', (ev) => {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d[TAG] !== true || d.dir !== 'up') return;
    const handler = pageHandlers.get(d.type);
    if (handler) { try { handler(d); } catch (e) { warn(e); } }
  });

  const capped = (v, n) => String(v || '').slice(0, n);
  const list = (v) => (Array.isArray(v) ? v.slice(0, 40) : []);
  const URL_MAX = 4096;
  const FROM_MAX = 16;
  const TEXT_MAX = 8 * 1024 * 1024; // arka planın kabul ettiği en büyük altyazı
  const cutStr = (v, n) => (typeof v === 'string' ? v.slice(0, n) : undefined);
  function forwardCapture(d) {
    send({
      cmd: 'capture', type: d.type, text: cutStr(d.text, TEXT_MAX), url: cutStr(d.url, URL_MAX),
      from: capped(d.from, FROM_MAX), subs: d.subs
    });
  }
  onPage('ready', () => { hookReady = true; });
  onPage('note', (d) => send({ cmd: 'note', msg: capped(d.msg, 200) }));
  onPage('ass', forwardCapture);
  onPage('url', forwardCapture);
  onPage('json', forwardCapture);
  onPage('meta', (d) => send({ cmd: 'capture', type: 'meta', id: capped(d.id, 24), series: capped(d.series, 120) }));
  onPage('nextjson', (d) => {
    if (!Array.isArray(d.subs)) return;
    send({ cmd: 'capture', type: 'nextjson', subs: list(d.subs), nextId: capped(d.nextId, 24) });
  });
  onPage('altjson', (d) => {
    if (!Array.isArray(d.subs)) return;
    send({
      cmd: 'capture', type: 'altjson', subs: list(d.subs), dubSubs: list(d.dubSubs),
      audio: capped(d.audio, 12), origAudio: capped(d.origAudio, 12)
    });
  });

  toPage('ping');
  // "world: MAIN" desteklenmiyorsa sayfa betiğini <script src> ile ekle (yedek yol)
  setTimeout(() => {
    if (hookReady) return;
    try {
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('src/page/inject.js');
      s.onload = () => s.remove();
      (document.head || document.documentElement).appendChild(s);
    } catch (e) {}
  }, INJECT_FALLBACK_MS);

  // ---------------- ölçüm (tanı raporu için yalnızca sayaçlar) ----------------
  const perf = {
    since: performance.now(), ticks: 0, tickMs: 0, tickMax: 0, layouts: 0, layoutMs: 0,
    renders: 0, sweeps: 0, sweepMs: 0, sweepMax: 0, fullSweeps: 0, longN: 0, longMs: 0
  };
  try {
    if (typeof PerformanceObserver === 'function' && (PerformanceObserver.supportedEntryTypes || []).includes('longtask')) {
      new PerformanceObserver((entries) => {
        for (const e of entries.getEntries()) { perf.longN++; perf.longMs += e.duration; }
      }).observe({ type: 'longtask', buffered: false });
    }
  } catch (e) {}

  // Küçük DOM yardımcısı
  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  return {
    TAG, warn, send, request, onRuntime, onPage, toPage, perf, el,
    get hookReady() { return hookReady; }
  };
})();
