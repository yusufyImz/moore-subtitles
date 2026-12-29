// engine-gemini.js: Gemini ayarı, günlük kota, hız sınırı, istek (geminiCall) ve paket çevirisi.
// Anahtar yalnızca x-goog-api-key başlığında gider; günlüğe, adrese ya da yanıta yazılmaz.
'use strict';

const GEM_BASE = 'https://generativelanguage.googleapis.com/v1beta/';
const GEM_TIMEOUT_MS = 35000;
const GEM_FAST_TIMEOUT_MS = 15000;
const GEM_ATTEMPTS = 2;
const GEM_FAST_RETRY_MS = 4000;
const GEM_THINK_BUDGET = 512;
const GEM_KEYS_MAX = 12;
const MODEL_ORDERS = ['balanced', 'speed', 'quota'];

// Menüde ve sekmede gösterilen özet (anahtarın kendisi asla yer almaz)
let GEMINFO = {
  has: false, bad: false, paused: false, quotaSaver: false, modelOrder: 'balanced',
  model: '', n: 0, think: true, autoGlossary: true,
  keyCount: 0, healthyKeys: 0, keyId: '', keyLabel: '', keyMask: '', dailyOut: '', coolingSec: 0, keys: []
};

function keyIdOf(key) {
  const s = String(key || '').trim();
  return s ? 'k_' + hashStr(s) : '';
}

function maskGemKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  return s.length > 10 ? s.slice(0, 4) + '…' + s.slice(-4) : '••••';
}

function cleanKeyLabel(label) {
  return String(label || '').replace(/\s+/g, ' ').trim().slice(0, 24);
}

function sortByOrder(models, order) {
  const list = Array.isArray(models) ? models.slice() : [];
  if (typeof compareModels === 'function') list.sort((a, b) => compareModels(a, b, order));
  return list;
}

// Tek anahtarlı eski ayarları ve çoklu anahtar dizisini tek biçimde birleştirir
function normalizeGem(raw) {
  const r = isObj(raw) ? raw : {};
  const modelOrder = MODEL_ORDERS.includes(r.modelOrder) ? r.modelOrder : 'balanced';
  const keys = [];
  const seen = new Set();
  const pushEntry = (item) => {
    if (!item || typeof item.key !== 'string') return;
    const key = item.key.trim();
    if (!key || seen.has(key)) return;
    seen.add(key);
    const id = typeof item.id === 'string' && item.id ? item.id : keyIdOf(key);
    const models = sortByOrder(Array.isArray(item.models) ? item.models.filter(Boolean) : [], modelOrder);
    keys.push({
      id,
      label: cleanKeyLabel(item.label) || ('Anahtar ' + (keys.length + 1)),
      key,
      models,
      bad: !!item.bad,
      addedAt: Number(item.addedAt) || 0
    });
  };
  if (Array.isArray(r.keys)) for (const it of r.keys) pushEntry(it);
  if (typeof r.key === 'string' && r.key.trim() && !seen.has(r.key.trim())) {
    pushEntry({ id: r.keyId || keyIdOf(r.key.trim()), label: r.keyLabel || 'Anahtar 1', key: r.key.trim(), models: r.models, bad: r.bad });
  }
  const trimmed = keys.slice(0, GEM_KEYS_MAX);
  const active = trimmed.find((k) => k.id === r.activeKeyId && !k.bad)
    || trimmed.find((k) => k.key === r.key && !k.bad)
    || trimmed.find((k) => !k.bad)
    || trimmed[0]
    || null;
  const usable = trimmed.filter((k) => !k.bad);
  const modelSource = usable.length ? usable : trimmed;
  const modelSet = [];
  const modelSeen = new Set();
  for (const k of modelSource) {
    for (const m of k.models) {
      if (m && !modelSeen.has(m)) { modelSeen.add(m); modelSet.push(m); }
    }
  }
  const sortedModels = sortByOrder(modelSet, modelOrder);
  const wanted = typeof r.model === 'string' ? r.model : '';
  const model = wanted && (!modelSeen.size || modelSeen.has(wanted))
    ? wanted
    : ((active && active.models[0]) || sortedModels[0] || '');
  return {
    key: active ? active.key : '',
    keyId: active ? active.id : '',
    keyLabel: active ? active.label : '',
    activeKeyId: active ? active.id : '',
    keys: trimmed,
    models: sortedModels.length ? sortedModels : (Array.isArray(r.models) ? sortByOrder(r.models, modelOrder) : []),
    model,
    bad: trimmed.length > 0 ? trimmed.every((k) => k.bad) : !!r.bad,
    think: r.think !== false,
    autoGlossary: r.autoGlossary !== false,
    quotaSaver: !!r.quotaSaver,
    paused: !!r.paused,
    modelOrder
  };
}

// ---- kayıtlı ayar: storage.local "gem" ----
async function getGemRaw() {
  try { const r = await chrome.storage.local.get('gem'); return r.gem || {}; } catch (e) { return {}; }
}

function orderedKeys(g, startKeyId) {
  const keys = Array.isArray(g && g.keys) ? g.keys.filter((k) => k && k.key && !k.bad) : [];
  if (!keys.length && g && g.key && !g.bad) {
    return [{ id: g.keyId || keyIdOf(g.key), label: g.keyLabel || 'Anahtar 1', key: g.key, models: g.models || [], bad: false }];
  }
  if (!startKeyId) return keys;
  const idx = keys.findIndex((k) => k.id === startKeyId);
  return idx > 0 ? keys.slice(idx).concat(keys.slice(0, idx)) : keys;
}

function keySupportsModel(entry, model) {
  return !entry.models || !entry.models.length || entry.models.includes(model);
}

function pickGemCandidate(g, d, skipBusy, skipPairs, preferModel) {
  const want = preferModel !== undefined ? preferModel : (g && g.model);
  const allModels = [];
  if (want) allModels.push(want);
  for (const m of (Array.isArray(g && g.models) ? g.models : [])) {
    if (m && !allModels.includes(m)) allModels.push(m);
  }
  const keys = orderedKeys(g, g && g.keyId);
  for (const m of allModels) {
    for (const k of keys) {
      if (!keySupportsModel(k, m)) continue;
      if (gemDailyOut(d, m, k.id)) continue;
      if (skipBusy && (gemBusyNow(m, k.id) || isGemCooling(m, k.id))) continue;
      if (skipPairs && skipPairs.has(slotKey(m, k.id))) continue;
      return { key: k.key, keyId: k.id, keyLabel: k.label, model: m };
    }
  }
  return null;
}

function applyGemCandidate(g, cand) {
  g.key = cand.key;
  g.keyId = cand.keyId;
  g.keyLabel = cand.keyLabel;
  g.activeKeyId = cand.keyId;
  g.model = cand.model;
  return g;
}

// Asıl model/anahtar doluysa sağlıklı yedek anahtar veya model seçilir
async function getGem() {
  const g = normalizeGem(await getGemRaw());
  if (!(g.key && g.model)) return g;
  const d = await getGemDaily();
  const prefModel = g.model;
  const prefKeyId = g.keyId;
  const prefDaily = gemDailyOut(d, prefModel, prefKeyId);
  const prefBusy = gemBusyNow(prefModel, prefKeyId) || isGemCooling(prefModel, prefKeyId);
  if (!prefDaily && !prefBusy) return g;

  const healthy = pickGemCandidate(g, d, true, null, prefModel);
  if (healthy) {
    const sameModel = healthy.model === prefModel;
    const allKeysDailyOnPref = orderedKeys(g).every((k) => !keySupportsModel(k, prefModel) || gemDailyOut(d, prefModel, k.id));
    applyGemCandidate(g, healthy);
    if (!sameModel) {
      if (allKeysDailyOnPref) g.dailyOut = prefModel;
      else g.busyFallback = true;
    }
    return g;
  }

  const anyNotDaily = pickGemCandidate(g, d, false, null, prefModel);
  if (anyNotDaily) {
    const allKeysDailyOnPref = orderedKeys(g).every((k) => !keySupportsModel(k, prefModel) || gemDailyOut(d, prefModel, k.id));
    applyGemCandidate(g, anyNotDaily);
    if (anyNotDaily.model !== prefModel && allKeysDailyOnPref) g.dailyOut = prefModel;
    return g;
  }

  return Object.assign(g, { model: '', dailyOut: prefModel });
}

async function setGem(patch) {
  let g = null;
  try {
    g = await updateLocal('gem', (cur) => Object.assign({}, isObj(cur) ? cur : {}, patch));
  } catch (e) {
    g = Object.assign(await getGemRaw(), patch);
  }
  const ng = normalizeGem(g);
  refreshGemInfo(ng);
  return ng;
}

function minCoolingMs(ng, d) {
  if (!ng.keys.length || !ng.model || gemHasHealthyModel(ng)) return 0;
  const now = Date.now();
  let minMs = Infinity;
  for (const k of orderedKeys(ng)) {
    for (const m of (k.models.length ? k.models : [ng.model])) {
      if (!m || gemDailyOut(d, m, k.id)) continue;
      const sk = slotKey(m, k.id);
      const r = gemRates.get(sk);
      const u = Math.max(r ? r.cooldownUntil : 0, gemBusy.get(sk) || 0);
      if (u > now && u - now < minMs) minMs = u - now;
    }
  }
  return Number.isFinite(minMs) ? minMs : 0;
}

function refreshGemInfo(g) {
  const ng = normalizeGem(g);
  const d = gemDailyCache;
  const activeOut = ng.model ? orderedKeys(ng).every((k) => !keySupportsModel(k, ng.model) || gemDailyOut(d, ng.model, k.id)) : false;
  const coolMs = minCoolingMs(ng, d);
  GEMINFO = {
    has: ng.keys.length > 0,
    bad: ng.bad,
    paused: ng.paused,
    quotaSaver: ng.quotaSaver,
    modelOrder: ng.modelOrder,
    model: (g && typeof g.model === 'string' && g.model === '') ? '' : ng.model,
    n: ng.models.length,
    think: ng.think,
    autoGlossary: ng.autoGlossary,
    keyCount: ng.keys.length,
    healthyKeys: ng.keys.filter((k) => !k.bad).length,
    keyId: ng.keyId,
    keyLabel: ng.keyLabel,
    keyMask: maskGemKey(ng.key),
    dailyOut: (g && g.dailyOut) || (activeOut ? ng.model : ''),
    coolingSec: coolMs > 0 ? Math.ceil(coolMs / 1000) : 0,
    keys: ng.keys.map((k) => {
      const until = ng.model ? gemCoolingUntil(ng.model, k.id) : 0;
      const coolingSec = until > Date.now() ? Math.ceil((until - Date.now()) / 1000) : 0;
      return {
        id: k.id,
        label: k.label,
        mask: maskGemKey(k.key),
        bad: !!k.bad,
        n: k.models.length,
        dailyOut: !!(ng.model && gemDailyOut(d, ng.model, k.id)),
        cooling: coolingSec > 0,
        coolingSec
      };
    })
  };
}

// Anahtar geçerli, duraklatılmamış ve model seçili mi?
function gemUsable(g) {
  return !!(g && !g.paused && g.key && g.model && !g.bad);
}

// ---- günlük kota (ücretsiz katman; Pasifik saatiyle gece yarısı sıfırlanır) ----
// keyId|model → kotanın açılacağı an. Testler bu önbelleği adıyla sıfırlar.
let gemDailyCache = null;

async function getGemDaily() {
  if (gemDailyCache) return gemDailyCache;
  try { const r = await chrome.storage.local.get('gemDaily'); gemDailyCache = r.gemDaily || {}; } catch (e) { gemDailyCache = {}; }
  return gemDailyCache;
}

async function saveGemDaily(d) {
  gemDailyCache = d;
  try { await chrome.storage.local.set({ gemDaily: d }); } catch (e) {}
}

function nextPacificMidnight(now) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit'
    }).formatToParts(new Date(now));
    const get = (t) => Number((parts.find((x) => x.type === t) || {}).value || 0);
    const h = get('hour') % 24;
    return now + ((24 - h) * 3600 - get('minute') * 60 - get('second')) * 1000 + 60000;
  } catch (e) {
    return now + 12 * 3600 * 1000;
  }
}

function slotKey(model, keyId) {
  return (keyId ? String(keyId) + '|' : '') + String(model || '');
}

function pairKey(g) {
  return slotKey(g && g.model, g && g.keyId);
}

async function markGemDaily(model, keyId) {
  const d = Object.assign({}, await getGemDaily());
  d[slotKey(model, keyId)] = nextPacificMidnight(Date.now());
  await saveGemDaily(d);
}

function gemDailyOut(d, model, keyId) {
  if (!model || !d) return false;
  const now = Date.now();
  const sk = slotKey(model, keyId);
  return !!(d[sk] && d[sk] > now);
}

function pickGemAlternative(g, d, skipBusy, skipSet) {
  const cand = pickGemCandidate(g, d, skipBusy, skipSet);
  if (!cand) return '';
  if (cand.model === g.model && cand.keyId === g.keyId) return '';
  return cand.model;
}

// ---- geçici olarak yoğun (anahtar, model) çiftleri ----
// Soğuma ve meşgul zamanları chrome.storage.session'da saklanır; MV3 servis çalışanı uyanınca geri yüklenir.
const GEM_BUSY_MS = 90000;
const gemBusy = new Map();
const GEM_GAP_MIN = 350;
const gemRates = new Map();
const gemRateLogAt = new Map();
let gemRuntimeSaveT = 0;

function saveGemRuntimeSoon(immediate) {
  if (!hasSessionStorage()) return;
  const write = () => {
    gemRuntimeSaveT = 0;
    const now = Date.now();
    const rates = [];
    for (const [k, r] of gemRates) {
      if (r.cooldownUntil > now || r.minGapMs > GEM_GAP_MIN) rates.push([k, r.cooldownUntil, r.minGapMs]);
    }
    const busy = [];
    for (const [k, until] of gemBusy) if (until > now) busy.push([k, until]);
    try { chrome.storage.session.set({ gemRuntime: { rates, busy } }).catch(() => {}); } catch (e) {}
  };
  if (immediate) {
    if (gemRuntimeSaveT) { clearTimeout(gemRuntimeSaveT); gemRuntimeSaveT = 0; }
    write();
    return;
  }
  if (gemRuntimeSaveT) return;
  gemRuntimeSaveT = setTimeout(write, 150);
}

async function hydrateGemRuntime() {
  if (!hasSessionStorage()) return;
  try {
    const res = await chrome.storage.session.get('gemRuntime');
    const rt = res && res.gemRuntime;
    if (!rt || typeof rt !== 'object') return;
    const now = Date.now();
    if (Array.isArray(rt.rates)) {
      for (const entry of rt.rates) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        const r = getGemRate(entry[0]);
        if (Number(entry[1]) > now) r.cooldownUntil = Math.min(now + GEM_BUSY_MS, Number(entry[1]));
        if (Number(entry[2]) >= GEM_GAP_MIN) r.minGapMs = Math.min(4500, Number(entry[2]));
      }
    }
    if (Array.isArray(rt.busy)) {
      for (const entry of rt.busy) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
        if (Number(entry[1]) > now) gemBusy.set(entry[0], Math.min(now + GEM_BUSY_MS, Number(entry[1])));
      }
    }
  } catch (e) {}
}

function gemBusyNow(model, keyId) {
  const now = Date.now();
  const t = gemBusy.get(slotKey(model, keyId));
  if (t && t > now) return true;
  if (keyId) {
    const bare = gemBusy.get(slotKey(model, ''));
    if (bare && bare > now) return true;
  }
  return false;
}

function markGemBusy(model, ms, keyId) {
  if (!model) return;
  const dur = typeof ms === 'number' && ms > 0 ? Math.min(GEM_BUSY_MS, Math.max(15000, ms)) : GEM_BUSY_MS;
  gemBusy.set(slotKey(model, keyId), Date.now() + dur);
  saveGemRuntimeSoon(false);
}

// Ağ düzeyinde hata (bağlantı koptu, zaman aşımı): sunucunun 503'ü gibi geçicidir
function isGemNetError(e) {
  if (!e || typeof e !== 'object' || e.status || e.content) return false;
  if (e.name === 'AbortError') return true;
  return e.name === 'TypeError' && /fetch|network|load failed/i.test(String(e.message || ''));
}

function getGemRate(slot) {
  const k = String(slot || '');
  let r = gemRates.get(k);
  if (!r) {
    r = { cooldownUntil: 0, minGapMs: GEM_GAP_MIN, nextSlotAt: 0, chain: Promise.resolve() };
    gemRates.set(k, r);
  }
  return r;
}

function resetGemRate() {
  gemRates.clear();
  gemBusy.clear();
  gemRateLogAt.clear();
  saveGemRuntimeSoon(true);
}

function isGemCooling(model, keyId) {
  if (!model) return false;
  const now = Date.now();
  const r = gemRates.get(slotKey(model, keyId));
  if (r && r.cooldownUntil > now) return true;
  if (keyId) {
    const bare = gemRates.get(slotKey(model, ''));
    if (bare && bare.cooldownUntil > now) return true;
  }
  return false;
}

function gemHasHealthyModel(g) {
  if (!g || g.paused || !g.key || g.bad || !g.model) return false;
  return !!pickGemCandidate(g, gemDailyCache, true);
}

function gemCoolingUntil(model, keyId) {
  const slots = [slotKey(model, keyId), slotKey(model, '')];
  return Math.max(0, ...slots.flatMap((slot) => [
    (gemRates.get(slot) && gemRates.get(slot).cooldownUntil) || 0,
    gemBusy.get(slot) || 0
  ]));
}

function logGemRateOnce(tabId, key, msg) {
  const now = Date.now();
  const k = String(tabId) + '|' + String(key);
  if (now - (gemRateLogAt.get(k) || 0) < 30000) return;
  gemRateLogAt.set(k, now);
  log(tabId, msg);
}

// Sıradaki istek zamanını (anahtar, model) başına ayırır (soğumada beklemez)
function reserveGemSlot(model, keyId) {
  const r = getGemRate(slotKey(model, keyId));
  const p = r.chain.then(async () => {
    const now = Date.now();
    const target = Math.max(now, r.nextSlotAt);
    r.nextSlotAt = target + r.minGapMs;
    if (target > now) await new Promise((res) => setTimeout(res, target - now));
  });
  r.chain = p.catch(() => {});
  return p;
}

function gemRateRelax(model, keyId) {
  const r = getGemRate(slotKey(model, keyId));
  r.minGapMs = Math.max(GEM_GAP_MIN, r.minGapMs - 50);
}

// Yoğunlukta aralığı açar ve soğuma süresini döndürür
function gemRateBackoff(attempt, retryAfterMs, model, keyId) {
  const r = getGemRate(slotKey(model, keyId));
  r.minGapMs = Math.min(4500, Math.max(1200, r.minGapMs * 2));
  const base = Math.round(3000 * Math.pow(2, attempt) * (0.85 + Math.random() * 0.3));
  const d = Math.min(GEM_BUSY_MS, Math.max(base, retryAfterMs || 0));
  r.cooldownUntil = Math.max(r.cooldownUntil, Date.now() + d);
  saveGemRuntimeSoon(false);
  return d;
}

function slotRateCalm(slot) {
  if (!slot) return false;
  const b = gemBusy.get(slot);
  if (b && b > Date.now()) return false;
  const r = gemRates.get(slot);
  return !r || (r.minGapMs < 1500 && Date.now() >= r.cooldownUntil);
}

// Tek satırlık acil istek için Gemini şu an rahat mı?
function gemRateCalm(model, keyId) {
  const m = model || GEMINFO.model;
  if (!m) return false;
  if (keyId !== undefined) return slotRateCalm(slotKey(m, keyId));
  if (GEMINFO.keyId) return slotRateCalm(slotKey(m, GEMINFO.keyId));
  // Anahtar kimliği verilmemişse yalnızca ilgili modelin aktif kayıtlarını denetle
  const suffix = '|' + String(m);
  const now = Date.now();
  for (const [k, u] of gemBusy) {
    if ((k === m || k.endsWith(suffix)) && u > now) return false;
  }
  for (const [k, r] of gemRates) {
    if ((k === m || k.endsWith(suffix)) && (r.cooldownUntil > now || r.minGapMs >= 1500)) return false;
  }
  return true;
}

function parseRetryAfterMs(hdr) {
  if (!hdr) return 0;
  const s = String(hdr).trim();
  if (/^\d+$/.test(s)) return Math.min(60000, parseInt(s, 10) * 1000);
  const dt = Date.parse(s);
  return Number.isNaN(dt) ? 0 : Math.max(0, Math.min(60000, dt - Date.now()));
}

// ---- model yetenekleri ----
// Bir model bir ayarı 400 ile reddederse not edilir ve storage.local "gemCaps" içinde saklanır;
// servis çalışanı yeniden başlasa da aynı reddedilen ayar bir daha denenmez.
// noLevel: "model|seviye", budgetZero/off: düşünme, noSchema: JSON şeması, noSystem: sistem talimatı.
const GEM_CAP_KEYS = ['noLevel', 'budgetZero', 'off', 'noSchema', 'noSystem'];
const gemCaps = { loaded: false };
for (const k of GEM_CAP_KEYS) gemCaps[k] = new Set();

// Aynı anda başlayan istekler yüklemenin bitmesini bekler (boş notlarla istek gitmesin)
function loadGemCaps() {
  if (gemCaps.loaded) return Promise.resolve();
  if (!gemCaps.loading) {
    gemCaps.loading = (async () => {
      try {
        const r = await chrome.storage.local.get('gemCaps');
        const c = (r && r.gemCaps) || {};
        for (const k of GEM_CAP_KEYS) if (Array.isArray(c[k])) for (const v of c[k]) gemCaps[k].add(String(v));
      } catch (e) {}
      gemCaps.loaded = true;
      gemCaps.loading = null;
    })();
  }
  return gemCaps.loading;
}

// persist false: yalnızca bu çalışma boyunca (nedeni belirsiz hata kalıcı not bırakmaz)
function noteGemCap(kind, value, persist) {
  gemCaps[kind].add(value);
  if (persist === false) return;
  try {
    updateLocal('gemCaps', () => {
      const out = {};
      for (const k of GEM_CAP_KEYS) out[k] = Array.from(gemCaps[k]).slice(-60);
      return out;
    }).catch(() => {});
  } catch (e) {}
}

// Anahtar değişince öğrenilmiş model notları sıfırlanır (yeni hesapta modeller farklı davranabilir)
async function clearGemCaps() {
  for (const k of GEM_CAP_KEYS) gemCaps[k].clear();
  try { await chrome.storage.local.remove('gemCaps'); } catch (e) {}
}

function isGemma(model) { return /^gemma-/i.test(String(model || '')); }
function gemVersion(model) {
  const m = /gemini-(\d+(?:\.\d+)?)/.exec(String(model || ''));
  return m ? parseFloat(m[1]) : 0;
}
function usesThinkingLevel(model) { return isGemma(model) || gemVersion(model) >= 3; }

// Denenecek düşünme seviyeleri, iyiden kolaya. Tam paket Google'ın varsayılanına yakın "medium"
// ister (Türkçe ekler ve sen/siz için düşünmek yazım hatasını azaltır); hızlı paket ve
// Gemma gecikmesin diye en düşük seviyeyle başlar.
function thinkingLadder(model, wantThink) {
  if (isGemma(model)) return ['minimal'];
  if (usesThinkingLevel(model)) return wantThink ? ['medium', 'low'] : ['minimal', 'low'];
  return wantThink ? [GEM_THINK_BUDGET, 0] : [0];
}

// null: bu model için düşünme ayarı gönderilmez
function thinkingConfigFor(model, wantThink) {
  if (gemCaps.off.has(model)) return null;
  for (const step of thinkingLadder(model, wantThink)) {
    if (typeof step === 'string') {
      if (gemCaps.noLevel.has(model + '|' + step)) continue;
      return { cfg: { thinkingLevel: step }, level: step };
    }
    if (step > 0 && gemCaps.budgetZero.has(model)) continue;
    return { cfg: { thinkingBudget: step }, budget: step };
  }
  return null;
}

function degradeThinking(model, used, persist) {
  if (used.level) noteGemCap('noLevel', model + '|' + used.level, persist);
  else if (used.budget > 0) noteGemCap('budgetZero', model, persist);
  else noteGemCap('off', model, persist);
}

// ---- HTTP ----
function gemPost(g, body, ms) {
  return timedFetch(GEM_BASE + 'models/' + encodeURIComponent(g.model) + ':generateContent', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': g.key },
    body: JSON.stringify(body)
  }, ms || GEM_TIMEOUT_MS);
}

// Gemini 3+ için Google sıcaklığı varsayılanda (1.0) bırakmayı önerir: düşük sıcaklık bu modellerde
// bozuk kelime ve tekrar döngüsü üretebilir. Bu yüzden sıcaklık yalnızca 2.x ve Gemma'ya gönderilir.
function gemJsonConfig(model, temperature, schema, thinkingConfig) {
  const gc = {};
  if (schema && !gemCaps.noSchema.has(model)) {
    gc.responseMimeType = 'application/json';
    gc.responseSchema = schema;
  }
  if (!usesThinkingLevel(model) || isGemma(model)) gc.temperature = temperature;
  if (thinkingConfig) gc.thinkingConfig = thinkingConfig;
  return gc;
}

const GEM_SCHEMALESS_NOTE = '\n\nYanıtı yalnızca JSON olarak ver: [{"i": numara, "t": "Türkçe"}]. Başka metin, açıklama ya da ``` yazma.';
const GEM_SCHEMALESS_STRINGS_NOTE = '\n\nYanıtı yalnızca JSON metin dizisi olarak ver: ["...", "..."]. Başka metin, açıklama ya da ``` yazma.';

// Şema gönderilemeyen modelde istenen biçim talimata yazılır (satır dizisi ya da metin dizisi)
function schemalessNote(schema) {
  return schema && schema.items && schema.items.type === 'STRING' ? GEM_SCHEMALESS_STRINGS_NOTE : GEM_SCHEMALESS_NOTE;
}

function gemRequest(system, userText, generationConfig, model, schema) {
  const schemaless = !generationConfig.responseSchema;
  const sys = system + (schemaless ? schemalessNote(schema || GEM_LINES_SCHEMA) : '');
  if (gemCaps.noSystem.has(model)) {
    return { contents: [{ role: 'user', parts: [{ text: sys + '\n\n---\n\n' + userText }] }], generationConfig };
  }
  return {
    systemInstruction: { parts: [{ text: sys }] },
    contents: [{ role: 'user', parts: [{ text: userText }] }],
    generationConfig
  };
}

const GEM_THINK_ERR_RE = /think|thought|budget/i;
const GEM_SCHEMA_ERR_RE = /response_?schema|response_?mime|json mode|structured output|responseMimeType/i;
const GEM_SYSTEM_ERR_RE = /system_?instruction|developer instruction|system (?:prompt|role)/i;
const GEM_BADKEY_RE = /API[_ ]?KEY[_ ]?INVALID|API key not valid|api key expired/i;

async function gemErrorBody(r) {
  try { return (await r.json()).error || {}; } catch (e) { return {}; }
}

function bodyRetryDelayMs(ej) {
  const ds = (ej && Array.isArray(ej.details)) ? ej.details : [];
  for (const d of ds) {
    const m = d && typeof d.retryDelay === 'string' && /^(\d+(?:\.\d+)?)s$/.exec(d.retryDelay.trim());
    if (m) return Math.min(90000, Math.round(parseFloat(m[1]) * 1000));
  }
  return 0;
}

function redactGemKeys(s) {
  return String(s || '').replace(/(?:AIza|AQ\.)[A-Za-z0-9._~+/=-]{8,}/g, '[redacted]');
}

function gemHttpError(r, ej) {
  const msg = String((ej && ej.message) || '');
  const rawDetails = msg + ' ' + JSON.stringify((ej && ej.details) || '');
  const zeroQuota = /\blimit:\s*0\b/i.test(rawDetails) || /"quotaValue"\s*:\s*"?0(?="|[,}\s]|$)/.test(rawDetails);
  const daily = /PerDay|per[ _-]?day|daily/i.test(rawDetails) || zeroQuota;
  const safeMsg = redactGemKeys(msg);
  const e = new Error('HTTP ' + r.status + (safeMsg ? ' ' + safeMsg.slice(0, 120) : ''));
  // Geçersiz anahtar bazen 400 ile döner: 401 gibi işlenir
  e.status = r.status === 400 && GEM_BADKEY_RE.test(rawDetails) ? 401 : r.status;
  e.daily = r.status === 429 && daily;
  if (e.daily) e.limit = quotaLimitOf(ej);
  if (r.headers && typeof r.headers.get === 'function') e.retryAfterMs = parseRetryAfterMs(r.headers.get('retry-after'));
  // Ücretsiz katman beklemeyi gövdede verir: details[].retryDelay "41s"
  if (!e.retryAfterMs) e.retryAfterMs = bodyRetryDelayMs(ej);
  return e;
}

// 400'ün nedeni bir ayarsa onu düşürüp yeniden dener. Yalnızca hata metni o ayardan söz ederse
// düşürür (eskiden her 400'de düşünme kapanıyordu; geçersiz anahtar da 400 dönebilir).
// Metin boşsa ve düşünme ayarı gönderildiyse bir kez düşünme suçlanır.
// İstek başta seçili modelle yapılır; bu arada başka bir istek modeli değiştirse de hata bu modele
// yazılır (e.model), böylece kota/404 yanlış modele yüklenmez.
async function gemPostAdaptive(g, system, userText, temp, schema, wantThink, timeoutMs) {
  await loadGemCaps();
  const model = g.model;
  const keyId = g.keyId || keyIdOf(g.key);
  const mg = { key: g.key, model };
  try {
    for (let guard = 0; guard < 8; guard++) {
      const think = thinkingConfigFor(model, wantThink);
      const gc = gemJsonConfig(model, temp, schema, think && think.cfg);
      const r = await gemPost(mg, gemRequest(system, userText, gc, model, schema), timeoutMs);
      if (r.ok) usageCount(model);
      if (r.ok) return { r, schemaless: !gc.responseSchema, model, keyId };
      const ej = await gemErrorBody(r);
      if (r.status !== 400) throw gemHttpError(r, ej);
      const msg = String(ej.message || '') + ' ' + JSON.stringify(ej.details || '');
      if (GEM_BADKEY_RE.test(msg)) throw gemHttpError(r, ej);
      if (think && GEM_THINK_ERR_RE.test(msg)) { degradeThinking(model, think); continue; }
      // Metinsiz 400: bir kez düşünme suçlanır ama kalıcı not bırakılmaz
      if (think && !String(ej.message || '').trim()) { degradeThinking(model, think, false); continue; }
      if (gc.responseSchema && GEM_SCHEMA_ERR_RE.test(msg)) { noteGemCap('noSchema', model); continue; }
      if (!gemCaps.noSystem.has(model) && GEM_SYSTEM_ERR_RE.test(msg)) { noteGemCap('noSystem', model); continue; }
      throw gemHttpError(r, ej);
    }
    throw new Error('Gemini isteği ayarlanamadı');
  } catch (e) {
    if (e && typeof e === 'object') {
      if (!e.model) e.model = model;
      if (!e.keyId) e.keyId = keyId;
      if (e.status === 429) usageRate429(e.model, e.keyId);
    }
    throw e;
  }
}

// Yanıttaki metin (düşünce parçaları ve ``` çitleri atılmış); boşsa ya da kesikse nedeniyle hata
function gemReplyText(j) {
  const cand = j.candidates && j.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  const text = parts.filter((p) => !p.thought).map((p) => p.text || '').join('').trim();
  const why = (j.promptFeedback && j.promptFeedback.blockReason) || (cand && cand.finishReason) || '';
  if (!text) {
    const e = new Error('Gemini içerik üretmedi (' + (why || 'boş yanıt') + ')');
    e.content = true;
    if (why === 'MAX_TOKENS') e.truncated = true;
    throw e;
  }
  return text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
}

// Şemasız yanıtta dizi metnin içinden çıkarılır
function parseGemJson(text, schemaless) {
  try { return JSON.parse(text); } catch (e) {
    if (!schemaless) throw e;
    const a = text.indexOf('['), b = text.lastIndexOf(']');
    if (a < 0 || b <= a) throw e;
    return JSON.parse(text.slice(a, b + 1));
  }
}

const GEM_LINES_SCHEMA = {
  type: 'ARRAY',
  items: { type: 'OBJECT', properties: { i: { type: 'INTEGER' }, t: { type: 'STRING' } }, required: ['i', 't'] }
};

function gemSystemText(base, glossary) {
  return glossary ? base + '\n\n' + GEM_GLOSSARY_HEADER + '\n' + glossary : base;
}

// Tek istek: JSON yanıt (varsayılan [{i, t}] dizisi). opts: { glossary, system, temp, fast, schema, timeoutMs }
async function geminiCall(g, userText, opts) {
  const o = opts || {};
  const system = gemSystemText(o.system || GEM_SYSTEM, o.glossary);
  const temp = typeof o.temp === 'number' ? o.temp : 0.2;
  const schema = o.schema || GEM_LINES_SCHEMA;
  const fast = !!o.fast;
  const keyId = g.keyId || keyIdOf(g.key);
  const rate = gemRates.get(slotKey(g.model, keyId));
  const pressured = !!(g.busyFallback || g.quotaSaver || (rate && rate.minGapMs >= 1200));
  const wantThink = !fast && !pressured && g.think !== false;
  const timeoutMs = o.timeoutMs || (fast ? GEM_FAST_TIMEOUT_MS : GEM_TIMEOUT_MS);
  const { r, schemaless, model } = await gemPostAdaptive(g, system, userText, temp, schema, wantThink, timeoutMs);
  let j;
  try {
    j = await r.json();
    if (j && j.usageMetadata) usageTokens(model, j.usageMetadata);
    return parseGemJson(gemReplyText(j), schemaless);
  } catch (e) {
    if (e && typeof e === 'object') {
      if (!e.model) e.model = model;
      if (!e.keyId) e.keyId = keyId;
      const fin = j && j.candidates && j.candidates[0] && j.candidates[0].finishReason;
      if (fin === 'MAX_TOKENS') e.truncated = true;
    }
    throw e;
  }
}

// ---- paket çevirisi ----
// sl: işin kaynak dili (bölüm ya da önceden çevrilen sıradaki bölüm); İngilizce ise gönderilmez
function gemSourceField(sl) {
  const l = normalizeSrcLang(sl);
  return l && l !== 'en' ? l : undefined;
}

// Tüm 40 karakter adını her pakette yollamak yerine bu pakette/bağlamda geçenler + en sık ilk 4 ad gider
function relevantCharacterNames(names, items, before, after) {
  if (!Array.isArray(names) || !names.length) return undefined;
  const chunks = [];
  for (const it of items || []) if (it && it.text) chunks.push(it.text);
  for (const b of before || []) {
    if (typeof b === 'string') chunks.push(b);
    else if (b && b.en) chunks.push(b.en);
  }
  for (const a of after || []) chunks.push(typeof a === 'string' ? a : (a && a.en) || '');
  const hay = chunks.join('\n').toLowerCase();
  const matched = [];
  for (const n of names) {
    if (hay.includes(String(n).toLowerCase())) matched.push(n);
  }
  const out = matched.length ? matched.concat(names.filter((n) => !matched.includes(n)).slice(0, 4)) : names.slice(0, 8);
  return out.length ? out.slice(0, 16) : undefined;
}

function gemPayload(sl, items, before, after, title, nameCtx) {
  const series = (nameCtx && nameCtx.series) || undefined;
  return JSON.stringify({
    source_language: gemSourceField(sl),
    series_page_title: series ? undefined : (title || undefined),
    series_title: series,
    character_names: relevantCharacterNames(nameCtx && nameCtx.names, items, before, after),
    context_before: before,
    lines: items,
    context_after: after
  });
}

// Yanıttan i → temizlenmiş Türkçe; şüpheli çeviriler atılır
function collectGemLines(arr, items, srcKey, tabId) {
  const byIdx = new Map(items.map((it) => [it.i, it]));
  const m = new Map();
  for (const o of arr) {
    if (!o || !Number.isInteger(o.i) || typeof o.t !== 'string' || !o.t.trim()) continue;
    const src = byIdx.get(o.i);
    const srcText = src ? String(src[srcKey] || src.text || '') : '';
    if (!src) continue; // istenmeyen numara
    const cleaned = postprocessTr(o.t, srcText.includes('\n'), srcText, src.kind, { gemini: true });
    if (cleaned && !isSuspiciousTranslation(srcText, cleaned)) m.set(o.i, cleaned);
    else if (cleaned) { gstat(tabId, 'suspicious'); gsample(tabId, 'suspiciousLines', srcText.slice(0, 60) + ' → ' + cleaned.slice(0, 80)); }
  }
  return m;
}

// Anahtar geçersiz (401/403): yalnızca o anahtarı işaretle; başka sağlam anahtar varsa ona geç
async function switchAfterBadKey(g, tabId, failedKeyId, status, skipPairs) {
  const kid = failedKeyId || (g && g.keyId) || keyIdOf(g && g.key);
  const prevModel = g && g.model;
  let markedAllBad = true;
  if (g && Array.isArray(g.keys)) {
    for (const k of g.keys) if (k.id === kid) k.bad = true;
    markedAllBad = g.keys.every((k) => k.bad);
  }
  gstat(tabId, 'badKey');
  try {
    await updateLocal('gem', (cur) => {
      const ng = normalizeGem(cur);
      for (const k of ng.keys) if (k.id === kid) k.bad = true;
      if (!ng.keys.length) ng.bad = true;
      return ng;
    });
  } catch (e) {}
  if (!markedAllBad && g && g.model) {
    const curSlot = pairKey(g);
    if (curSlot !== slotKey(prevModel, kid)) {
      const curBad = Array.isArray(g.keys) && g.keys.some((k) => k.id === g.keyId && k.bad);
      if (!curBad && !(skipPairs && skipPairs.has(curSlot)) && !gemBusyNow(g.model, g.keyId) && !isGemCooling(g.model, g.keyId)) {
        refreshGemInfo(g);
        return { action: 'switched' };
      }
    }
    const d = await getGemDaily();
    const cand = pickGemCandidate(g, d, true, skipPairs, g.model);
    if (cand) {
      const prevLabel = g.keyLabel || maskGemKey(g.key);
      applyGemCandidate(g, cand);
      refreshGemInfo(g);
      gsample(tabId, 'switches', prevLabel + ' → ' + cand.keyLabel + ' (' + status + ')');
      log(tabId, 'Gemini anahtarı reddedildi (' + status + ': ' + prevLabel + '), ' + cand.keyLabel + ' ile devam ediliyor');
      return { action: 'switched' };
    }
  }
  if (markedAllBad && g) g.bad = true;
  refreshGemInfo(g);
  log(tabId, markedAllBad
    ? 'Gemini anahtarı reddedildi (' + status + ') — Google\'a dönülüyor'
    : 'Gemini anahtarı reddedildi (' + status + '); diğer anahtarlar şu an kullanılamıyor — Google\'a dönülüyor');
  return { action: 'stop' };
}

// Hata sonrası ne yapılacak: { action: 'switched' | 'retry' | 'wait-retry' | 'stop', waitMs? }
async function onGemError(e, g, tabId, attempt, skipPairs) {
  const failedModel = (e && e.model) || (g && g.model) || '';
  const failedKeyId = (e && e.keyId) || (g && g.keyId) || keyIdOf(g && g.key);
  if (e.status === 401 || e.status === 403) {
    return switchAfterBadKey(g, tabId, failedKeyId, e.status, skipPairs);
  }
  if (e.status === 404 && g && failedModel) {
    const act = await dropMissingModel(g, tabId, failedModel, failedKeyId, skipPairs);
    return { action: act === 'retry' ? 'switched' : act };
  }
  if (e.status === 429 && e.daily && g && g.model) {
    gstat(tabId, 'quotaDaily');
    return { action: await switchAfterDailyQuota(g, tabId, failedModel, failedKeyId, skipPairs, e.limit) };
  }
  if (e.status === 429 && e.daily) usageFull(failedModel, e.limit);
  const net = isGemNetError(e);
  if (e.status === 429 || e.status >= 500 || net) {
    gstat(tabId, net ? 'netErr' : e.status === 429 ? 'rate429' : 'server5xx');
    if (net) gsample(tabId, 'errors', failedModel + ': ' + redactGemKeys((e && e.message) || e));
    const d = gemRateBackoff(attempt, e.retryAfterMs, failedModel, failedKeyId);
    const busyMs = e.status === 429 && e.retryAfterMs ? Math.max(15000, Math.min(GEM_BUSY_MS, e.retryAfterMs)) : GEM_BUSY_MS;
    if (await switchAfterBusy(g, tabId, failedModel, failedKeyId, net ? 'bağlantı koptu' : String(e.status), skipPairs, busyMs)) {
      return { action: 'switched' };
    }
    // 429 veya zaman aşımı (AbortError) ve sağlam yedek anahtar/model yok: beklemek yerine hemen Google Çeviri'ye bırak
    if (e.status === 429 || e.name === 'AbortError') {
      const label = e.status === 429 ? 'Gemini hız sınırı/kota (429)' : 'Gemini zaman aşımı';
      logGemRateOnce(tabId, slotKey(failedModel, failedKeyId), label + ', ' + Math.round(Math.max(d, busyMs) / 1000) + ' sn Google Çeviri ile devam ediliyor');
      return { action: 'stop' };
    }
    // Geçici 5xx/ağ hatası: yalnızca ilk denemede ve kısa beklemeyle yeniden dene
    if (attempt === 0 && d <= GEM_FAST_RETRY_MS) {
      logGemRateOnce(tabId, slotKey(failedModel, failedKeyId), 'Gemini geçici hata (' + (net ? 'bağlantı koptu' : e.status) + '), ' + Math.round(d / 1000) + ' sn sonra yeniden deneniyor');
      return { action: 'wait-retry', waitMs: d };
    }
    logGemRateOnce(tabId, slotKey(failedModel, failedKeyId), 'Gemini şu an yanıt vermiyor (' + (net ? 'bağlantı koptu' : e.status) + '), Google Çeviri ile devam ediliyor');
    return { action: 'stop' };
  }
  gstat(tabId, e.content ? 'blocked' : 'otherErr');
  gsample(tabId, 'errors', failedModel + ': ' + redactGemKeys((e && e.message) || e));
  log(tabId, 'Gemini hatası: ' + redactGemKeys((e && e.message) || e));
  // İçerik engeli (RECITATION/SAFETY/MAX_TOKENS) aynı girdiyle tekrar eder: paket bölünerek sorulur
  if (e.content || e.truncated) return { action: 'stop' };
  return { action: attempt >= 1 ? 'stop' : 'retry' };
}

// Çift geçici olarak yoğun: önce diğer anahtarlardaki aynı modele, yoksa sıradaki modele geçilir.
async function switchAfterBusy(g, tabId, failedModel, failedKeyId, why, skipPairs, busyMs) {
  const usedModel = failedModel || g.model;
  const usedKeyId = failedKeyId || g.keyId || keyIdOf(g.key);
  markGemBusy(usedModel, busyMs, usedKeyId);
  const curSlot = pairKey(g);
  const curValid = g.model && curSlot !== slotKey(usedModel, usedKeyId) && !(skipPairs && skipPairs.has(curSlot)) &&
    !gemBusyNow(g.model, g.keyId) && !isGemCooling(g.model, g.keyId);
  if (curValid) { refreshGemInfo(g); return true; }
  const cand = pickGemCandidate(g, await getGemDaily(), true, skipPairs, usedModel);
  if (!cand) { refreshGemInfo(g); return false; }
  const multi = Array.isArray(g.keys) && g.keys.length > 1;
  const prevDesc = (multi && g.keyLabel ? g.keyLabel + '/' : '') + usedModel;
  const nextDesc = (multi && cand.keyLabel ? cand.keyLabel + '/' : '') + cand.model;
  const modelChanged = cand.model !== usedModel;
  applyGemCandidate(g, cand);
  if (modelChanged) g.busyFallback = true;
  refreshGemInfo(g);
  gstat(tabId, 'busySwitch');
  gsample(tabId, 'switches', prevDesc + ' → ' + nextDesc + ' (' + why + ')');
  log(tabId, 'Gemini ' + prevDesc + ' şu an yanıt vermiyor (' + why + '), ' + nextDesc + ' ile devam ediliyor');
  return true;
}

// Model artık yok (404): ilgili anahtarın listesinden çıkarılır, varsa başka anahtar/modelle sürülür
async function dropMissingModel(g, tabId, failedModel, failedKeyId, skipPairs) {
  const gone = failedModel || g.model;
  const kid = failedKeyId || g.keyId || keyIdOf(g.key);
  if (Array.isArray(g.keys)) {
    for (const k of g.keys) if (k.id === kid) k.models = (k.models || []).filter((m) => m !== gone);
    const remaining = new Set(g.keys.filter((k) => !k.bad).flatMap((k) => k.models || []));
    g.models = (Array.isArray(g.models) ? g.models : []).filter((m) => remaining.has(m));
  } else {
    g.models = (Array.isArray(g.models) ? g.models : []).filter((m) => m !== gone);
  }
  const moved = g.model !== gone || (g.keyId && g.keyId !== kid);
  if (!moved) {
    const d = await getGemDaily();
    const cand = pickGemCandidate(g, d, true, skipPairs, gone) || pickGemCandidate(g, d, false, null, gone);
    if (cand) applyGemCandidate(g, cand);
    else g.model = '';
  }
  gstat(tabId, 'missingModel');
  try {
    await updateLocal('gem', (cur) => {
      const ng = normalizeGem(cur);
      for (const k of ng.keys) if (k.id === kid) k.models = (k.models || []).filter((m) => m !== gone);
      if (!ng.keys.length) ng.models = (ng.models || []).filter((m) => m !== gone);
      if (ng.model === gone && !ng.keys.some((k) => !k.bad && k.models.includes(gone))) {
        const nextM = (ng.keys.find((k) => !k.bad && k.models.length) || {}).models || [];
        ng.model = (g.model && nextM.includes(g.model) ? g.model : nextM[0]) || '';
      }
      return ng;
    });
  } catch (e) {}
  refreshGemInfo(g);
  if (!moved) log(tabId, 'Model bulunamadı: ' + gone + (g.model ? ', ' + g.model + ' ile devam ediliyor' : ''));
  if (!g.model) return 'stop';
  return (skipPairs && skipPairs.has(pairKey(g))) ? 'stop' : 'retry';
}

// Günlük kota doldu: önce başka anahtardaki aynı modele, yoksa kotası açık başka modele geç
async function switchAfterDailyQuota(g, tabId, failedModel, failedKeyId, skipPairs, limit) {
  const usedModel = failedModel || g.model;
  const usedKeyId = failedKeyId || g.keyId || keyIdOf(g.key);
  await markGemDaily(usedModel, usedKeyId);
  const d = await getGemDaily();
  if (orderedKeys(g).every((k) => !keySupportsModel(k, usedModel) || gemDailyOut(d, usedModel, k.id))) {
    usageFull(usedModel, limit);
  }
  const curSlot = pairKey(g);
  if (curSlot !== slotKey(usedModel, usedKeyId)) {
    refreshGemInfo(g);
    if (!g.model || (skipPairs && skipPairs.has(curSlot)) || gemBusyNow(g.model, g.keyId) || isGemCooling(g.model, g.keyId)) return 'stop';
    return 'switched';
  }
  const cand = pickGemCandidate(g, d, true, skipPairs, usedModel) || pickGemCandidate(g, d, false, skipPairs, usedModel);
  if (cand) {
    const multi = Array.isArray(g.keys) && g.keys.length > 1;
    const prevDesc = (multi && g.keyLabel ? g.keyLabel + '/' : '') + usedModel;
    const nextDesc = (multi && cand.keyLabel ? cand.keyLabel + '/' : '') + cand.model;
    applyGemCandidate(g, cand);
    refreshGemInfo(g);
    gsample(tabId, 'switches', prevDesc + ' → ' + nextDesc);
    log(tabId, 'Gemini günlük kotası doldu (' + prevDesc + '), ' + nextDesc + ' ile devam ediliyor');
    if ((skipPairs && skipPairs.has(pairKey(g))) || gemBusyNow(cand.model, cand.keyId) || isGemCooling(cand.model, cand.keyId)) return 'stop';
    return 'switched';
  }
  g.model = '';
  refreshGemInfo(g);
  log(tabId, 'Gemini günlük kotası doldu (' + usedModel + '); kota yenilenene kadar Google Çeviri kullanılıyor');
  return 'stop';
}

// Ortak hata kuralları (anahtar reddi, günlük kota → anahtar/model değişimi, hız sınırı/bekleme) ile tek istek
async function gemCallWithPolicy(g, tabId, userText, callOpts, check) {
  if (!g || !g.model || g.paused) return null;
  if (!g.keyId && g.key) g.keyId = keyIdOf(g.key);
  const maxAttempts = (callOpts && callOpts.attempts) || GEM_ATTEMPTS;
  const nModels = Math.max(1, Array.isArray(g.models) ? g.models.length : 1);
  const nKeys = Math.max(1, Array.isArray(g.keys) ? g.keys.length : 1);
  const maxSwitches = nModels * nKeys;
  const triedPairs = new Set();
  let attempt = 0;
  let switches = 0;
  let waitMs = 0;
  while (g.model && attempt < maxAttempts && switches <= maxSwitches) {
    let reqModel = g.model;
    let reqKeyId = g.keyId || keyIdOf(g.key);
    const wasWait = waitMs > 0;
    // Seçili (anahtar, model) şu an soğumada/yoğunsa bekleme: hemen sağlam anahtar/modele geç ya da Google'a bırak
    if (!wasWait && (isGemCooling(reqModel, reqKeyId) || gemBusyNow(reqModel, reqKeyId))) {
      const prevDesc = (nKeys > 1 && g.keyLabel ? g.keyLabel + '/' : '') + reqModel;
      const cand = pickGemCandidate(g, await getGemDaily(), true, triedPairs, reqModel);
      if (!cand) { refreshGemInfo(g); return null; }
      const modelChanged = cand.model !== reqModel;
      applyGemCandidate(g, cand);
      if (modelChanged) g.busyFallback = true;
      refreshGemInfo(g);
      reqModel = cand.model;
      reqKeyId = cand.keyId;
      switches++;
      gstat(tabId, 'busySwitch');
      const nextDesc = (nKeys > 1 && cand.keyLabel ? cand.keyLabel + '/' : '') + cand.model;
      gsample(tabId, 'switches', prevDesc + ' → ' + nextDesc + ' (soğuma)');
    }
    if (wasWait) {
      await new Promise((res) => setTimeout(res, waitMs));
      waitMs = 0;
      if (!g.model) return null;
      reqModel = g.model;
      reqKeyId = g.keyId || keyIdOf(g.key);
    }
    await reserveGemSlot(reqModel, reqKeyId);
    reqModel = g.model;
    reqKeyId = g.keyId || keyIdOf(g.key);
    if (!reqModel) return null;
    if (!wasWait && (isGemCooling(reqModel, reqKeyId) || gemBusyNow(reqModel, reqKeyId))) continue;
    const reqSlot = slotKey(reqModel, reqKeyId);
    triedPairs.add(reqSlot);
    try {
      gstat(tabId, 'calls');
      if (attempt > 0) gstat(tabId, 'retries');
      const out = await geminiCall(g, userText, callOpts);
      if (check) check(out);
      gemBusy.delete(reqSlot);
      gemRateRelax(reqModel, reqKeyId);
      saveGemRuntimeSoon(false);
      const rate = gemRates.get(reqSlot);
      const pressured = !!(g.busyFallback || g.quotaSaver || (rate && rate.minGapMs >= 1200));
      const think = thinkingConfigFor(reqModel, !(callOpts && callOpts.fast) && !pressured && g.think !== false);
      gstat(tabId, 'ok|' + reqModel + '|' + (think ? (think.level || 'b' + think.budget) : 'yok') + (gemCaps.noSchema.has(reqModel) ? '|şemasız' : ''));
      return out;
    } catch (e) {
      if (e && typeof e === 'object') {
        if (!e.model) e.model = reqModel;
        if (!e.keyId) e.keyId = reqKeyId;
      }
      if (callOpts && callOpts.fail) {
        callOpts.fail.kind = e && (e.content || e instanceof SyntaxError || /beklenmeyen yanıt/.test(e.message)) ? 'reply' : 'other';
        if (e && e.truncated) callOpts.fail.truncated = true;
      }
      if (!g.model) return null;
      const next = await onGemError(e, g, tabId, attempt, triedPairs);
      if (!g.model || next.action === 'stop') return null;
      if (next.action === 'switched') {
        switches++;
        attempt = 0;
        continue;
      }
      if (next.action === 'wait-retry') waitMs = next.waitMs || 0;
      attempt++;
    }
  }
  return null;
}

function mustBeArray(arr) {
  if (!Array.isArray(arr)) throw new Error('beklenmeyen yanıt');
}

// items: [{i, text, kind?, speaker?, italic?, break?}] → Map(i → Türkçe) ya da null
// opts: { nameCtx, system, temp, srcField, fast, sl }
async function translateBatchGemini(g, tabId, items, before, after, title, glossary, opts) {
  // Kota bölüm ortasında bitip model boşaldıysa hiç çağırma
  if (!g || !g.model || g.paused) return null;
  const o = opts || {};
  const payload = gemPayload(o.sl, items, before, after, title, o.nameCtx);
  const callOpts = { glossary, system: o.system, temp: o.temp, fast: !!o.fast, fail: o.fail };
  const arr = await gemCallWithPolicy(g, tabId, payload, callOpts, mustBeArray);
  if (!arr) return null;
  const srcKey = o.srcField || 'text';
  const map = collectGemLines(arr, items, srcKey, tabId);
  // Acele yol (ekrandaki satır) beklemesin; o satırlar sonra tam paketle yeniden çevrilir.
  // Bölüm çevirisi yazım denetimini paketten sonra arka planda yapar (spell: false).
  return o.fast || o.spell === false || g.quotaSaver ? map : gemSpellPass(g, tabId, items, map, srcKey, o.nameCtx);
}
