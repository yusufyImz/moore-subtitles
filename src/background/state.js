// state.js: sekme durumu, oturum kaydı (statik + dinamik), sekmeye mesaj ve günlük.
// Arka plan dosyaları aynı global kapsamı paylaşır (index.js sırayla yükler).
'use strict';

const TL = 'tr';
const SESSION_PREFIX = 't:';
const SESSION_STATIC = ':s';
const LOG_MAX = 50;
const STATIC_TEXT_MAX = 250000;
const SAVE_DELAY_MS = 1000;
const LOG_PREFIX = '[Moore]';

// Sekme kimliği → bölüm durumu
const tabs = new Map();
// Sekme başına zamanlayıcılar: aday seçimi bekleyişi ve oturum yazımı
const tabTimers = { pending: new Map(), save: new Map() };
// Her yeni çeviri işi bir kuşak numarası alır; eski işler kendini durdurur
const genCounter = { value: Math.floor(Date.now() / 1000) };
function nextGen() { return ++genCounter.value; }

function hasSessionStorage() {
  return !!(typeof chrome !== 'undefined' && chrome.storage && chrome.storage.session);
}

function freshTabState() {
  return { gen: -1, key: null, recentUrls: new Map(), lastDirectAt: 0, status: 'wait', pos: 0, log: [] };
}

function getTab(id) {
  let st = tabs.get(id);
  if (!st) {
    st = freshTabState();
    tabs.set(id, st);
  }
  return st;
}

function clearPending(tabId) {
  const t = tabTimers.pending.get(tabId);
  if (!t) return;
  clearTimeout(t);
  tabTimers.pending.delete(tabId);
}

// ---- oturum kaydı ----
// Statik kısım bölüm başına bir kez yazılır (satırlar, zamanlar, adaylar);
// dinamik kısım çeviri ilerledikçe yazılır (çeviriler, durum, günlük).
function serializeStatic(st) {
  const cands = (st.cands || []).map((c) => ({
    label: c.label, url: c.url, lang: c.lang, kind: c.kind, count: c.count, alt: c.alt ? true : undefined
  }));
  return {
    gen: st.gen,
    candSig: st.candSig,
    cands,
    uniq: st.uniq,
    kinds: st.kinds,
    styles: st.styles,
    speakers: st.speakers,
    italics: st.italics,
    styleColors: st.styleColors,
    cues: st.cues,
    rawCount: st.rawCount,
    text: typeof st.text === 'string' && st.text.length <= STATIC_TEXT_MAX ? st.text : undefined
  };
}

function serializeDyn(st) {
  return {
    gen: st.gen,
    key: st.key,
    cfgSig: st.cfgSig,
    url: st.url,
    pageUrl: st.pageUrl,
    srcPage: st.srcPage,
    srcKind: st.srcKind,
    source: st.source,
    engine: st.engine,
    subLang: st.subLang,
    acceptedAt: st.acceptedAt,
    epAt: st.epAt,
    tr: st.tr,
    weak: st.weak || [],
    gstat: st.gstat || null,
    fixedIdx: st.fixedIdx || [],
    dropHonor: !!st.dropHonor,
    songsHidden: !!st.songsHidden,
    done: st.done,
    total: st.total,
    status: st.status,
    pos: st.pos || 0,
    syncDelay: Number.isFinite(st.syncDelay) ? st.syncDelay : null,
    syncSeriesKey: st.syncSeriesKey || '',
    syncEpisodeId: st.syncEpisodeId || '',
    log: st.log || []
  };
}

// Statik kısım değişti mi? (aynıysa yeniden yazılmaz)
function staticSigOf(st) {
  const c = st.cands || [];
  return st.gen + '|' + (st.candSig || '') + '|' + c.length + '|' + c.map((x) => x.url + ':' + x.count).join(',');
}

function hasAnythingToSave(st) {
  return st && (st.gen >= 0 || (st.cands && st.cands.length) || (st.log && st.log.length));
}

async function saveTabNow(tabId) {
  if (!hasSessionStorage() || tabId == null) return;
  const st = tabs.get(tabId);
  if (!hasAnythingToSave(st)) return;
  const key = SESSION_PREFIX + tabId;
  const out = { [key]: serializeDyn(st) };
  const sig = staticSigOf(st);
  if (st.savedStaticSig !== sig) out[key + SESSION_STATIC] = serializeStatic(st);
  try {
    await chrome.storage.session.set(out);
    st.savedStaticSig = sig;
  } catch (e) {}
}

// Ertelenmiş yazım saniyede en fazla bir kez olur; immediate hemen yazar
function scheduleSaveTab(tabId, immediate) {
  if (!hasSessionStorage() || tabId == null) return;
  const timers = tabTimers.save;
  const old = timers.get(tabId);
  if (immediate) {
    if (old) { clearTimeout(old); timers.delete(tabId); }
    saveTabNow(tabId);
    return;
  }
  if (old) return;
  timers.set(tabId, setTimeout(() => { timers.delete(tabId); saveTabNow(tabId); }, SAVE_DELAY_MS));
}

function forgetTab(id) {
  seriesMeta.delete(id);
  clearPending(id);
  stopPrefetch(id);
  const t = tabTimers.save.get(id);
  if (t) { clearTimeout(t); tabTimers.save.delete(id); }
  // Süren iş (translateAll, cilalama) kuşak değişince kendini durdurur
  const st = tabs.get(id);
  // Sekme kapanırken yarım çeviri önbelleğe yazılır; bölüm yeniden açılınca yalnızca eksikler çevrilir
  if (st && st.key && st.status === 'translating' && Array.isArray(st.tr) && countDone(st.tr) > 0) cacheMerge(st.key, cacheableTr(st));
  if (st) st.gen = -1;
  tabs.delete(id);
  if (!hasSessionStorage()) return;
  try {
    chrome.storage.session.remove([SESSION_PREFIX + id, SESSION_PREFIX + id + SESSION_STATIC]).catch(() => {});
  } catch (e) {}
}
chrome.tabs.onRemoved.addListener(forgetTab);

// Oturum kaydını geri yükler; yarım kalan çeviriler sürdürülür
async function hydrate() {
  await migrateSettings();
  try { await hydrateGemRuntime(); } catch (e) {}
  try { await getGemDaily(); } catch (e) {}
  try { refreshGemInfo(await getGem()); } catch (e) {}
  if (!hasSessionStorage()) return;
  let all;
  try { all = await chrome.storage.session.get(null); } catch (e) { return; }
  for (const [k, dyn] of Object.entries(all || {})) {
    const tabId = sessionTabId(k);
    if (tabId == null || !dyn || typeof dyn !== 'object') continue;
    const st = restoreTab(dyn, all[k + SESSION_STATIC]);
    tabs.set(tabId, st);
    if (st.status === 'translating' && Array.isArray(st.uniq) && Array.isArray(st.cues)) {
      startJob(tabId, st, st.gen);
    }
  }
}

// 't:12' → 12; 't:12:s' ve diğer anahtarlar → null
function sessionTabId(key) {
  if (!/^t:\d+$/.test(key)) return null;
  const id = Number(key.slice(SESSION_PREFIX.length));
  return Number.isInteger(id) ? id : null;
}

function restoreTab(dyn, stat) {
  if (typeof dyn.gen === 'number' && dyn.gen > genCounter.value) genCounter.value = dyn.gen;
  // Eski sürümün tek parça kaydı da okunur; statik kısım aynı kuşağa ait olmalı
  const base = stat && typeof stat === 'object' && stat.gen === dyn.gen ? stat : null;
  const val = Object.assign({}, dyn);
  if (!base && !Array.isArray(val.uniq) && val.status === 'translating') val.status = 'wait';
  const st = Object.assign(freshTabState(), base || {}, val);
  if (base) st.savedStaticSig = staticSigOf(st);
  return st;
}

let readyPromise = null;
function ensureReady() {
  if (!readyPromise) readyPromise = hydrate();
  return readyPromise;
}

// ---- sekmeye mesaj ----
function sendTab(tabId, msg) {
  if (tabId == null) return;
  try {
    const p = chrome.tabs.sendMessage(tabId, msg);
    if (p && p.catch) p.catch(() => {});
  } catch (e) {}
}

// Sık güncellemeler yalnızca videoyu oynatan çerçeveye; çerçeve bilinmiyorsa hepsine
function sendTabVideo(tabId, msg) {
  if (tabId == null) return;
  const st = tabs.get(tabId);
  const frames = st && st.videoFrames;
  if (!frames || !frames.size) { sendTab(tabId, msg); return; }
  for (const f of Array.from(frames)) {
    try {
      const p = chrome.tabs.sendMessage(tabId, msg, { frameId: f });
      if (p && p.catch) p.catch(() => { frames.delete(f); });
    } catch (e) { frames.delete(f); }
  }
}

function noteVideoFrame(tabId, frameId) {
  if (tabId == null || typeof frameId !== 'number') return;
  const st = tabs.get(tabId);
  if (!st) return;
  if (!(st.videoFrames instanceof Set)) st.videoFrames = new Set();
  if (st.videoFrames.size > 4) st.videoFrames.clear();
  st.videoFrames.add(frameId);
}

function candSummary(st) {
  return (st.cands || []).map((c) => c.label + (c.count != null ? ' (' + c.count + ')' : ''));
}

// Tanı raporu: altyazı stilleri (ad=satır, nasıl sayıldığı) ve cümle türleri
function styleSummary(st) {
  if (!st || !Array.isArray(st.styles)) return '';
  const kinds = { line: 0, lyric: 0, sign: 0 };
  for (const k of st.kinds || []) if (k in kinds) kinds[k]++;
  const list = st.styles.map(([n, c, k]) => n + '=' + c + (k ? ' (' + k + ')' : '')).join(', ');
  return list + ' | cümle: konuşma ' + kinds.line + ', şarkı ' + kinds.lyric + ', tabela ' + kinds.sign;
}

function dbgMessage(st) {
  return { cmd: 'dbg', log: st.log || [], cands: candSummary(st), gem: GEMINFO, gstat: st.gstat || null, styles: styleSummary(st) };
}

function broadcastDbg() {
  for (const [id, st] of tabs) sendTabVideo(id, dbgMessage(st));
}

function snapshot(st) {
  return {
    gen: st.gen,
    uniq: st.uniq,
    kinds: st.kinds || [],
    speakers: st.speakers || [],
    italics: st.italics || [],
    styleColors: st.styleColors || [],
    cues: st.cues,
    tr: st.tr,
    done: st.done,
    total: st.total,
    status: st.status,
    source: st.source,
    subLang: st.subLang || '',
    engine: st.engine,
    gem: GEMINFO,
    gstat: st.gstat || null,
    rawCount: st.rawCount,
    page: st.srcPage || '',
    syncDelay: Number.isFinite(st.syncDelay) ? st.syncDelay : null,
    syncSeriesKey: st.syncSeriesKey || '',
    syncEpisodeId: st.syncEpisodeId || '',
    log: st.log || [],
    cands: candSummary(st),
    styles: styleSummary(st)
  };
}

function sendReset(tabId, st) {
  sendTab(tabId, Object.assign({ cmd: 'reset' }, snapshot(st)));
}

function sendTrItems(tabId, st, gen, items) {
  sendTabVideo(tabId, { cmd: 'tr', gen, items, done: st.done, total: st.total });
}

// ---- Gemini sayaçları (tanı raporunda görünür; anahtar ya da çeviri metni yok, yalnızca sayılar ve kısa örnekler) ----
const GSTAT_SAMPLES = 12;
function gstat(tabId, field, n) {
  const st = tabId != null ? tabs.get(tabId) : null;
  if (!st) return;
  if (!st.gstat || typeof st.gstat !== 'object') st.gstat = {};
  st.gstat[field] = (st.gstat[field] || 0) + (n == null ? 1 : n);
}
function gsample(tabId, field, text) {
  const st = tabId != null ? tabs.get(tabId) : null;
  if (!st) return;
  if (!st.gstat || typeof st.gstat !== 'object') st.gstat = {};
  const arr = Array.isArray(st.gstat[field]) ? st.gstat[field] : [];
  st.gstat[field] = arr.concat(String(text).slice(0, 160)).slice(-GSTAT_SAMPLES);
}

// ---- günlük (menüde görünür) ----
// Durumu olmayan (ör. kapanmış) sekme için yalnızca konsola yazar; durum yaratmaz
function log(tabId, msg) {
  console.log(LOG_PREFIX, msg);
  if (tabId == null) return;
  const st = tabs.get(tabId);
  if (!st) return;
  const line = new Date().toTimeString().slice(0, 8) + ' ' + msg;
  st.log = (st.log || []).concat(line).slice(-LOG_MAX);
  sendTabVideo(tabId, dbgMessage(st));
  scheduleSaveTab(tabId, false);
}

// ---- hedef sekme ----
// Telefonda menü ayrı sekmede açılır; hedef bilinmiyorsa son Crunchyroll sekmesi kullanılır
const crTab = { last: null };
const CR_URL_RE = /crunchyroll\.com/i;

function noteCrTab(id) {
  if (id == null || id === crTab.last) return;
  crTab.last = id;
  if (!hasSessionStorage()) return;
  try { chrome.storage.session.set({ lastCrTab: id }).catch(() => {}); } catch (e) {}
}

async function isLiveCrTab(id) {
  if (id == null) return false;
  try {
    const t = await chrome.tabs.get(id);
    return !!(t && CR_URL_RE.test(String(t.url || '')));
  } catch (e) { return false; }
}

async function fallbackCrTab() {
  if (crTab.last == null && hasSessionStorage()) {
    try {
      const r = await chrome.storage.session.get('lastCrTab');
      if (r && typeof r.lastCrTab === 'number') crTab.last = r.lastCrTab;
    } catch (e) {}
  }
  if (await isLiveCrTab(crTab.last)) return crTab.last;
  // Son altyazı alınan sekme
  let best = null, bestAt = -1;
  for (const [id, st] of tabs) {
    const at = Math.max(st.acceptedAt || 0, st.lastDirectAt || 0);
    if (at > bestAt && await isLiveCrTab(id)) { best = id; bestAt = at; }
  }
  return best;
}

function pageKeyOf(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch (e) {
    return String(url || '').split('#')[0];
  }
}

// Dizi adları: sekme → (bölüm kimliği → dizi adı), Crunchyroll'un bölüm bilgisinden
const seriesMeta = new Map();
const SERIES_META_MAX = 30;
function noteSeriesMeta(tabId, id, series) {
  if (tabId == null) return;
  let m = seriesMeta.get(tabId);
  if (!m) { m = new Map(); seriesMeta.set(tabId, m); }
  m.delete(id);
  m.set(id, String(series).replace(/\s+/g, ' ').trim().slice(0, 120));
  while (m.size > SERIES_META_MAX) m.delete(m.keys().next().value);
}

function watchIdOf(url) {
  const m = /\/watch\/([A-Z0-9]{5,24})(?:[/?#]|$)/.exec(String(url || ''));
  return m ? m[1] : '';
}

// Dizi adı: önce bölüm bilgisi (izlenen bölümün kimliğiyle), yoksa sekme başlığı
async function seriesTitle(tabId) {
  const m = seriesMeta.get(tabId);
  if (m && m.size) {
    let url = '';
    try { url = (await chrome.tabs.get(tabId)).url || ''; } catch (e) {}
    const st = tabs.get(tabId);
    const id = watchIdOf(url) || watchIdOf(st && st.pageUrl);
    if (id && m.has(id)) return m.get(id);
  }
  return tabTitle(tabId);
}

async function seriesKeyOf(tabId) {
  return extractSeriesKey(await seriesTitle(tabId));
}

async function tabTitle(tabId) {
  try {
    const t = await chrome.tabs.get(tabId);
    return crtrCleanTitle(t.title);
  } catch (e) { return ''; }
}
