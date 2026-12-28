// engine-offline.js: cihaz içi (internetsiz) çeviri modelinin istemcisi.
// Model offscreen belgesinde, yoksa (Android) Crunchyroll sekmesindeki gizli çerçevede çalışır.
// El sıkışma: sayfa tek kullanımlık anahtarla (nonce) "hello" der; yalnızca bizim açtığımız sayfa kabul edilir.
'use strict';

const OFF_DEFAULT = { mode: 'off', ready: false, verified: false, lowPower: true };
const OFF_HELLO_MS = 8000;
const OFF_PING_MS = 2000;
const OFF_LOG_GAP_MS = 60000;
const OFF_PAUSE_MS = 3 * 60 * 1000;
const OFF_FAILS_TO_PAUSE = 2;
const OFF_PAGE = 'src/offline/offline.html';

// Kayıtlı çeviri sayfasının kimliği (tek tek okunabilsin diye ayrı değişken)
let offHostId = null;
// El sıkışma ve devre kesici durumu
const offState = { nonce: '', waiters: [], ensuring: null, fails: 0, pausedUntil: 0, lastLog: 0 };

async function getOffCfg() {
  try {
    const r = await chrome.storage.local.get('off');
    return Object.assign({}, OFF_DEFAULT, r.off || {});
  } catch (e) { return Object.assign({}, OFF_DEFAULT); }
}

async function setOffCfg(p) {
  try {
    return await updateLocal('off', (cur) => Object.assign({}, OFF_DEFAULT, isObj(cur) ? cur : {}, p || {}));
  } catch (e) {
    return Object.assign(await getOffCfg(), p || {});
  }
}

// Sınavı geçmiş ve indirilmiş model, yalnızca İngilizce kaynakta
function offUsable(off, sl) {
  return !!(off.ready && off.verified && sl === 'en');
}

function newOffNonce() {
  const a = new Uint32Array(4);
  crypto.getRandomValues(a);
  offState.nonce = Array.from(a, (x) => x.toString(36)).join('');
  return offState.nonce;
}

// "hello" gelirse true, süre dolarsa false
function offWaitHello(ms) {
  return new Promise((resolve) => {
    const w = { resolve, timer: 0 };
    w.timer = setTimeout(() => {
      offState.waiters = offState.waiters.filter((x) => x !== w);
      resolve(false);
    }, ms);
    offState.waiters.push(w);
  });
}

function acceptOffHello(hostId) {
  offState.nonce = '';
  offHostId = hostId;
  const ws = offState.waiters;
  offState.waiters = [];
  ws.forEach((w) => {
    if (w.timer) clearTimeout(w.timer);
    w.resolve(true);
  });
}

// Sayfaya mesaj; süre dolarsa ya da hata olursa null
function offSend(msg, ms) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v) => { if (!settled) { settled = true; clearTimeout(t); resolve(v); } };
    const t = setTimeout(() => finish(null), ms);
    try {
      chrome.runtime.sendMessage(Object.assign({ offline: true, hostId: offHostId }, msg))
        .then((r) => finish(r || null), () => finish(null));
    } catch (e) { finish(null); }
  });
}

// Boşta kalan çeviri sayfasını kapat: model bellekten çıkar
async function closeOffHost(kind, tabId) {
  try {
    if (kind === 'offscreen' && chrome.offscreen && chrome.offscreen.closeDocument) {
      await chrome.offscreen.closeDocument();
    } else if (kind === 'iframe' && tabId != null) {
      await chrome.tabs.sendMessage(tabId, { cmd: 'offlineHostClose' }, { frameId: 0 });
    }
  } catch (e) {}
}

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || !msg.offline || msg.cmd) return;
  const fromHost = msg.role === 'host' && !!msg.hostId;
  if (msg.op === 'hello' && fromHost) {
    // Yalnızca az önce açtığımız sayfa (tek kullanımlık anahtar)
    if (offState.waiters.length && offState.nonce && msg.nonce === offState.nonce) acceptOffHello(msg.hostId);
  } else if (msg.op === 'bye' && msg.hostId && msg.hostId === offHostId) {
    offHostId = null;
  } else if (msg.op === 'idle' && fromHost) {
    const mine = msg.hostId === offHostId;
    if (mine) offHostId = null;
    // Gizli çerçeve kendi sekmesinde kapatılabilir; offscreen'i yalnızca kayıtlı sayfa kapattırır
    if (mine || msg.kind === 'iframe') closeOffHost(msg.kind, sender && sender.tab && sender.tab.id);
  } else if (msg.op === 'downloaded' && fromHost && msg.hostId === offHostId) {
    setOffCfg({ ready: !!msg.ready });
  }
});

async function offPing() {
  if (!offHostId) return false;
  const r = await offSend({ op: 'ping' }, OFF_PING_MS);
  return !!(r && r.ok);
}

async function openOffscreenHost() {
  if (!chrome.offscreen || typeof chrome.offscreen.createDocument !== 'function') return false;
  try {
    if (chrome.runtime.getContexts) {
      const ctxs = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
      if (ctxs.length) { try { await chrome.offscreen.closeDocument(); } catch (e) {} }
    }
    const wait = offWaitHello(OFF_HELLO_MS);
    await chrome.offscreen.createDocument({
      url: OFF_PAGE + '?host=offscreen&n=' + newOffNonce(),
      reasons: ['WORKERS'],
      justification: 'Altyazıları cihaz içinde, internetsiz çevirmek için çeviri modelini çalıştırır.'
    });
    return await wait;
  } catch (e) { return false; }
}

async function openIframeHost(tabId) {
  if (tabId == null) return false;
  try {
    const wait = offWaitHello(OFF_HELLO_MS);
    await chrome.tabs.sendMessage(tabId, { cmd: 'offlineHost', n: newOffNonce() }, { frameId: 0 });
    return await wait;
  } catch (e) { return false; }
}

async function ensureOffHost(tabId) {
  if (await offPing()) return true;
  if (offState.ensuring) return offState.ensuring;
  offState.ensuring = (async () => {
    offHostId = null;
    return (await openOffscreenHost()) || (await openIframeHost(tabId));
  })();
  try { return await offState.ensuring; } finally { offState.ensuring = null; }
}

// Devre kesici: üst üste bozulursa birkaç dakika denenmez
function offFailed(tabId) {
  if (++offState.fails < OFF_FAILS_TO_PAUSE) return;
  offState.pausedUntil = Date.now() + OFF_PAUSE_MS;
  offState.fails = 0;
  if (tabId != null) log(tabId, 'İnternetsiz çeviri 3 dakika duraklatıldı, Google Çeviri kullanılıyor');
}

// Aynı uyarı dakikada en fazla bir kez
function offLogThrottled(tabId, msg) {
  if (tabId == null || Date.now() - offState.lastLog <= OFF_LOG_GAP_MS) return;
  offState.lastLog = Date.now();
  log(tabId, msg);
}

// Model bazen döngüye girip aynı sözcüğü tekrarlar ya da çok uzun çıktı üretir
function offLineLooksBroken(src, out) {
  const s = String(src || ''), o = String(out || '');
  if (!o.trim()) return true;
  if (o.length > Math.max(40, s.length * 3)) return true;
  if (/(\b\p{L}{2,}\b)(?:[\s,.!?…-]+\1\b){2,}/iu.test(s)) return false; // kaynak zaten tekrar ediyor
  if (/(\b\p{L}{2,}\b)(?:[\s,.!?…]+\1\b){3,}/iu.test(o)) return true;
  return /(.{3,})\1{3,}/u.test(o.replace(/\s+/g, ''));
}

function offTranslateTimeout(n) { return 30000 + 8000 * n; }

async function offTranslate(prepped, tabId) {
  let r = await offSend({ op: 'translate', texts: prepped }, offTranslateTimeout(prepped.length));
  if (r && r.error === 'closing') {
    // Sayfa tam o an boşta kapanıyordu: yenisini açıp bir kez daha dene
    offHostId = null;
    if (await ensureOffHost(tabId)) r = await offSend({ op: 'translate', texts: prepped }, offTranslateTimeout(prepped.length));
  }
  return r;
}

// texts → Türkçe dizisi (bozuk satır null) ya da motor kullanılamazsa null
async function translateBatchOffline(texts, kinds, termPairs, tabId) {
  if (Date.now() < offState.pausedUntil) return null;
  if (!(await ensureOffHost(tabId))) {
    offFailed(tabId);
    offLogThrottled(tabId, 'İnternetsiz çeviri başlatılamadı, Google Çeviri kullanılıyor');
    return null;
  }
  const prepped = texts.map((t) => preprocessForGtx(t, termPairs).replace(/\s*\n\s*/g, ' '));
  const r = await offTranslate(prepped, tabId);
  if (!r || !r.ok || !Array.isArray(r.out) || r.out.length !== texts.length) {
    if (r && r.error === 'not_downloaded') await setOffCfg({ ready: false });
    else offFailed(tabId);
    offLogThrottled(tabId, 'İnternetsiz çeviri hatası: ' + ((r && r.error) || 'yanıt yok') + ' (Google Çeviri kullanılıyor)');
    return null;
  }
  offState.fails = 0;
  return r.out.map((x, i) => (x && !offLineLooksBroken(texts[i], x)
    ? postprocessTr(String(x), false, texts[i], kinds && kinds[i]) || null : null));
}
