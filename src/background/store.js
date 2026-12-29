// store.js: yerel depo. Önbellek, sözlükler, yedek, kelime defteri (Anki CSV), kelime bakma,
// tercih edilen kaynak dil ve bir kez çalışan ayar geçişleri.
'use strict';

const CACHE_MAX = 150;
const CACHE_IMPORT_MAX = 200;
const GLOSSARY_TEXT_MAX = 3000;
const VOCAB_MAX = 1000;
const VOCAB_IMPORT_MAX = 2000;
const WORD_CACHE_MAX = 200;
const PREF_LANG_MAX = 12;
const IMPORT_LINE_MAX = 2000;          // yedekteki tek çeviri satırı
const IMPORT_SERIES_MAX = 200;         // yedekten gelen seri sözlüğü sayısı
const PROFILE_BACKUP_MAX_BYTES = 30 * 1024 * 1024;
const SERIES_KEY_MAX = 120;
const SYNC_SERIES_MAX = 100;
const SYNC_EPISODE_MAX = 500;
const SYNC_DELAY_LIMIT = 15;

// Tek anahtar okur; hata ya da yanlış türde değer → varsayılan
async function readLocal(key, isValid, fallback) {
  try {
    const r = await chrome.storage.local.get(key);
    return isValid(r[key]) ? r[key] : fallback;
  } catch (e) { return fallback; }
}
const isObj = (v) => !!v && typeof v === 'object';
const isStr = (v) => typeof v === 'string';

// ---- sıralı yazım: oku-değiştir-yaz adımları tek kuyrukta, birbirini ezmez ----
const localQueue = { chain: Promise.resolve() };

// task bir önceki adım bitince çalışır; hatası çağırana döner, kuyruğu durdurmaz
function queueLocal(task) {
  const p = localQueue.chain.then(task);
  localQueue.chain = p.catch(() => {});
  return p;
}

// fn(şimdiki değer) → yeni değer (undefined: yazma). Yeni değeri döndürür; yazım hatası fırlatılır.
// fn içinden updateLocal/queueLocal çağırma (kuyruk kendini bekler).
function updateLocal(key, fn) {
  return queueLocal(async () => {
    const r = await chrome.storage.local.get(key);
    const next = await fn(r[key]);
    if (next !== undefined) await chrome.storage.local.set({ [key]: next });
    return next;
  });
}

const errText = (e) => String((e && e.message) || e || 'Kaydedilemedi');

// ---- ayar geçişleri (bir kez çalışır, "migrated" listesine işlenir) ----
// 4.0.1: sıradaki bölümü önceden çevirme herkes için kapatılır; kullanıcı açarsa dokunulmaz.
const MIGRATIONS = [
  {
    id: '4.0.1-prefetch-off',
    run(settings) {
      return isObj(settings) && settings.prefetchNext !== false
        ? { settings: Object.assign({}, settings, { prefetchNext: false }) } : null;
    }
  },
  {
    // 1.0.1: model listesi yeni sırayla dizilir; 1.0.0'ın varsayılan seçtiği Lite bir kez tam Flash olur
    id: '1.0.1-model-order',
    run(settings, all) {
      const g = all && all.gem;
      if (!isObj(g) || !Array.isArray(g.models) || !g.models.length) return null;
      const models = g.models.slice().sort(compareModels);
      const full = models.find((m) => !/lite/.test(m));
      const model = /lite/.test(g.model || '') && full ? full : g.model;
      return { gem: Object.assign({}, g, { models, model }) };
    }
  },
  {
    // 1.0.3: Gemma 4 kotası dolan Flash'ın yedeği olarak listeye eklenir; seçili model değişmez.
    // Anahtarın erişimi yoksa ilk istekte 404 alınır ve model listeden kendiliğinden düşer.
    id: '1.0.3-gemma',
    run(settings, all) {
      const g = all && all.gem;
      if (!isObj(g) || !g.key || !Array.isArray(g.models) || !g.models.length) return null;
      if (g.models.some((m) => /^gemma-/.test(m))) return null;
      const models = g.models.concat(GEMMA_MODELS).sort(compareModels);
      return { gem: Object.assign({}, g, { models }) };
    }
  },
  {
    // 1.0.5: dizi adı okunamayınca "varsayilan" adıyla kaydedilen sözlük silinir (başka dizilere karışabiliyordu)
    id: '1.0.5-drop-default-glossary',
    run(settings, all) {
      const map = all && all.seriesGlossaries;
      if (!isObj(map) || !Object.prototype.hasOwnProperty.call(map, 'varsayilan')) return null;
      const next = Object.assign({}, map);
      delete next.varsayilan;
      return { seriesGlossaries: next };
    }
  },
  {
    // 1.0.6: tek anahtarlı Gemini ayarı çoklu anahtar havuzuna geçirilir; günlük kota anahtar kimliğiyle eşlenir
    id: '1.0.6-multi-key',
    run(settings, all) {
      const patch = {};
      if (isObj(all && all.gem) && typeof normalizeGem === 'function') {
        patch.gem = normalizeGem(all.gem);
      }
      const firstId = patch.gem && patch.gem.keyId;
      const daily = all && all.gemDaily;
      if (isObj(daily) && firstId && typeof slotKey === 'function') {
        const nextDaily = {};
        let changed = false;
        for (const [k, v] of Object.entries(daily)) {
          if (!k) continue;
          if (!k.includes('|')) {
            const sk = slotKey(k, firstId);
            nextDaily[sk] = Math.max(Number(nextDaily[sk]) || 0, Number(v) || 0);
            changed = true;
          } else {
            nextDaily[k] = v;
          }
        }
        if (changed) patch.gemDaily = nextDaily;
      }
      return Object.keys(patch).length ? patch : null;
    }
  }
];

async function migrateSettings() {
  try {
    const r = await chrome.storage.local.get(['settings', 'migrated', 'gem', 'gemDaily', 'seriesGlossaries']);
    const done = Array.isArray(r.migrated) ? r.migrated.slice() : [];
    for (const m of MIGRATIONS) {
      if (done.includes(m.id)) continue;
      const ops = m.run(r.settings, r);
      // Sonraki geçiş bir öncekinin yazdığını görsün (yoksa eski değerin üzerine yazar)
      if (ops) { await chrome.storage.local.set(ops); Object.assign(r, ops); }
      done.push(m.id);
      await chrome.storage.local.set({ migrated: done });
    }
  } catch (e) {}
}

// ---- önbellek: c:<anahtar> + cidx (en yeni sonda) ----
async function cacheGet(key) {
  const value = await readLocal('c:' + key, (v) => v != null, null);
  if (value == null) CACHE_USAGE.misses++;
  else CACHE_USAGE.hits++;
  invalidateCacheStats();
  return value;
}

// Dizine anahtarı en sona ekler; sınırı aşanları düşürülecekler olarak verir
function pushCacheIndex(idx, keys, max) {
  let out = idx.filter((k) => !keys.includes(k)).concat(keys);
  const drop = out.length > max ? out.slice(0, out.length - max) : [];
  out = out.slice(-max);
  return { idx: out, drop };
}

let cacheStatsMemo = { at: 0, val: null };
const CACHE_USAGE = { hits: 0, misses: 0 };
const CACHE_STATS_TTL_MS = 10000;
function invalidateCacheStats() { cacheStatsMemo = { at: 0, val: null }; }

// Satırlar ve dizin tek adımda yazılır
async function cacheSet(key, tr) {
  invalidateCacheStats();
  try {
    await queueLocal(async () => {
      const r = await chrome.storage.local.get('cidx');
      const { idx, drop } = pushCacheIndex(Array.isArray(r.cidx) ? r.cidx : [], [key], CACHE_MAX);
      await chrome.storage.local.set({ ['c:' + key]: tr, cidx: idx });
      if (drop.length) await chrome.storage.local.remove(drop.map((k) => 'c:' + k));
    });
    return true;
  } catch (e) { return false; }
}

// Yarım kayıt: önbellekte zaten olan satırlar korunur (tam kaydı yarımla ezmez)
async function cacheMerge(key, tr) {
  if (!key || !Array.isArray(tr)) return false;
  try {
    const old = await readLocal('c:' + key, (v) => v != null, null);
    const merged = Array.isArray(old) && old.length === tr.length ? tr.map((t, i) => t || old[i] || null) : tr;
    return await cacheSet(key, merged);
  } catch (e) { return false; }
}

async function getCacheStats() {
  if (cacheStatsMemo.val && Date.now() - cacheStatsMemo.at < CACHE_STATS_TTL_MS) {
    return cacheStatsMemo.val;
  }
  const memo = (val) => { cacheStatsMemo = { at: Date.now(), val }; return val; };
  // Hızlı yol: dizin + bayt ölçümü
  try {
    const r = await chrome.storage.local.get('cidx');
    if (Array.isArray(r.cidx) && typeof chrome.storage.local.getBytesInUse === 'function') {
      const keys = r.cidx.map((k) => 'c:' + k);
      const bytes = keys.length ? await chrome.storage.local.getBytesInUse(keys) : 0;
      return memo(Object.assign({ count: r.cidx.length, bytes }, cacheUsageStats()));
    }
  } catch (e) {}
  try {
    const all = await chrome.storage.local.get(null);
    const entries = Object.entries(all || {}).filter(([k]) => k.startsWith('c:'));
    return memo(Object.assign({ count: entries.length, bytes: entries.reduce((a, [, v]) => a + JSON.stringify(v).length, 0) }, cacheUsageStats()));
  } catch (e) { return Object.assign({ count: 0, bytes: 0 }, cacheUsageStats()); }
}

function cacheUsageStats() {
  const total = CACHE_USAGE.hits + CACHE_USAGE.misses;
  return { hits: CACHE_USAGE.hits, misses: CACHE_USAGE.misses, hitRate: total ? CACHE_USAGE.hits / total : null };
}

async function clearCache() {
  invalidateCacheStats();
  try {
    const all = await chrome.storage.local.get(null);
    const keys = Object.keys(all || {}).filter((k) => k.startsWith('c:') || k === 'cidx');
    if (keys.length) await chrome.storage.local.remove(keys);
    return keys.filter((k) => k.startsWith('c:')).length;
  } catch (e) { return 0; }
}

// ---- sözlükler: genel + seri başına ----
function cleanGlossaryText(t) {
  return String(t).replace(/\r/g, '').trim().slice(0, GLOSSARY_TEXT_MAX);
}

function getGlossary() { return readLocal('glossary', isStr, ''); }
function getSeriesGlossaries() { return readLocal('seriesGlossaries', isObj, {}); }

// Japonca hitap ekleri (-san, -kun…) seri başına: varsayılan korunur; kullanıcı bir seride kapatırsa
// sözlüğe kural satırı eklenir (önbellek anahtarı sözlükle değiştiği için eski çeviriler karışmaz)
const HONORIFIC_DROP_RULE = 'Japonca hitap ekleri (-san, -kun, -chan, -sama, -senpai, -sensei, -dono) bu seride yazılmaz; isim eksiz kullanılır.';
function getSeriesHonorifics() { return readLocal('seriesHonorifics', isObj, {}); }
async function honorificsKept(seriesKey) {
  if (!seriesKey) return true;
  return (await getSeriesHonorifics())[seriesKey] !== false;
}
async function setSeriesHonorifics(tabId, seriesKey, keep) {
  const sk = isStr(seriesKey) ? seriesKey.trim() : '';
  if (!sk) return { ok: false, error: 'Seri bulunamadı' };
  await updateLocal('seriesHonorifics', (cur) => {
    const map = Object.assign({}, isObj(cur) ? cur : {});
    if (keep) delete map[sk]; else map[sk] = false;
    return map;
  });
  if (tabId != null) {
    log(tabId, 'Hitap ekleri (' + sk + '): ' + (keep ? 'korunuyor' : 'yazılmıyor'));
    await reTranslate(tabId, false);
  }
  return { ok: true, keep: !!keep };
}

async function getEffectiveGlossary(tabId) {
  const globalG = await getGlossary();
  if (tabId == null) return globalG;
  const sk = await seriesKeyOf(tabId);
  if (!sk) return globalG;
  const map = await getSeriesGlossaries();
  const seriesG = isStr(map[sk]) ? map[sk] : '';
  const honor = (await honorificsKept(sk)) ? '' : HONORIFIC_DROP_RULE;
  return [globalG, seriesG, honor].filter(Boolean).join('\n');
}

function boundedSyncDelay(value) {
  if (value == null || value === '' || typeof value === 'boolean') return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return Math.round(Math.max(-SYNC_DELAY_LIMIT, Math.min(SYNC_DELAY_LIMIT, n)) * 10) / 10;
}

function normalizeSyncMemory(raw) {
  const source = isObj(raw) ? raw : {};
  const series = {};
  const episodes = {};
  for (const [key, value] of Object.entries(isObj(source.series) ? source.series : {})) {
    const cleanKey = String(key).trim().slice(0, SERIES_KEY_MAX);
    const delay = boundedSyncDelay(value);
    if (cleanKey && delay != null && !isUnsafeKey(cleanKey)) series[cleanKey] = delay;
  }
  for (const [rawSeries, rawEpisodes] of Object.entries(isObj(source.episodes) ? source.episodes : {})) {
    const seriesKey = String(rawSeries).trim().slice(0, SERIES_KEY_MAX);
    if (!seriesKey || isUnsafeKey(seriesKey) || !isObj(rawEpisodes)) continue;
    const kept = {};
    for (const [episodeId, value] of Object.entries(rawEpisodes)) {
      const delay = boundedSyncDelay(value);
      if (/^[A-Z0-9]{5,24}$/.test(episodeId) && delay != null) kept[episodeId] = delay;
    }
    if (Object.keys(kept).length) episodes[seriesKey] = kept;
  }
  return { series, episodes };
}

function boundedSyncMemory(raw) {
  const normalized = normalizeSyncMemory(raw);
  const series = Object.fromEntries(Object.entries(normalized.series).slice(-SYNC_SERIES_MAX));
  const episodes = {};
  let remaining = SYNC_EPISODE_MAX;
  for (const [sk, values] of Object.entries(normalized.episodes).reverse()) {
    const kept = Object.entries(values).slice(-remaining);
    if (kept.length) episodes[sk] = Object.fromEntries(kept);
    remaining -= kept.length;
    if (remaining <= 0) break;
  }
  return { series, episodes };
}

async function episodeSyncContext(tabId, pageUrl) {
  if (tabId == null) return { seriesKey: '', episodeId: '' };
  const st = tabs.get(tabId);
  const title = await seriesTitle(tabId);
  return {
    seriesKey: extractSeriesKey(title),
    episodeId: watchIdOf(pageUrl) || watchIdOf(st && st.pageUrl) || ''
  };
}

async function effectiveEpisodeSync(tabId, pageUrl) {
  const context = await episodeSyncContext(tabId, pageUrl);
  let baseDelay = 0;
  try {
    const r = await chrome.storage.local.get('settings');
    baseDelay = boundedSyncDelay(crtrMergeSettings(r.settings).delay) || 0;
  } catch (e) {}
  const memory = normalizeSyncMemory(await readLocal('syncOffsets', isObj, {}));
  const episodeValues = memory.episodes[context.seriesKey];
  if (context.episodeId && episodeValues && Object.prototype.hasOwnProperty.call(episodeValues, context.episodeId)) {
    return Object.assign(context, { delay: episodeValues[context.episodeId], source: 'episode' });
  }
  if (Object.prototype.hasOwnProperty.call(memory.series, context.seriesKey)) {
    return Object.assign(context, { delay: memory.series[context.seriesKey], source: 'series' });
  }
  return Object.assign(context, { delay: baseDelay, source: 'settings' });
}

async function setEpisodeSync(tabId, value, expectedSeries, expectedEpisode) {
  const delay = boundedSyncDelay(value);
  if (delay == null) return { ok: false, error: 'Senkron değeri geçersiz' };
  const context = await episodeSyncContext(tabId);
  if (!context.seriesKey || !context.episodeId) return { ok: false, error: 'Aktif bölüm kimliği bulunamadı' };
  if ((expectedSeries && expectedSeries !== context.seriesKey) || (expectedEpisode && expectedEpisode !== context.episodeId)) {
    return { ok: false, error: 'Bölüm değişti; senkron ayarı uygulanmadı' };
  }
  await updateLocal('syncOffsets', (cur) => {
    const memory = normalizeSyncMemory(cur);
    const series = Object.assign({}, memory.series);
    const episodes = Object.assign({}, memory.episodes);
    const values = Object.assign({}, episodes[context.seriesKey] || {});
    delete values[context.episodeId];
    values[context.episodeId] = delay;
    delete episodes[context.seriesKey];
    episodes[context.seriesKey] = values;
    const episodeEntries = Object.entries(episodes);
    let remaining = SYNC_EPISODE_MAX;
    const compact = {};
    for (const [sk, entries] of episodeEntries.reverse()) {
      const kept = Object.entries(entries).slice(-remaining);
      if (kept.length) compact[sk] = Object.fromEntries(kept);
      remaining -= kept.length;
      if (remaining <= 0) break;
    }
    return { series, episodes: compact };
  });
  const st = tabs.get(tabId);
  if (st) {
    st.syncDelay = delay;
    st.syncSeriesKey = context.seriesKey;
    st.syncEpisodeId = context.episodeId;
    sendReset(tabId, st);
    scheduleSaveTab(tabId, true);
    log(tabId, 'Bölüm senkronu kaydedildi: ' + delay.toFixed(1) + ' sn');
  }
  return { ok: true, seriesKey: context.seriesKey, episodeId: context.episodeId, delay };
}

async function applySeriesSync(tabId) {
  const context = await episodeSyncContext(tabId);
  const st = tabs.get(tabId);
  if (!st || !context.seriesKey || !context.episodeId) return { ok: false, error: 'Aktif bölüm bulunamadı' };
  const delay = boundedSyncDelay(Number.isFinite(st.syncDelay) ? st.syncDelay : (await effectiveEpisodeSync(tabId)).delay);
  if (delay == null) return { ok: false, error: 'Bölüm senkronu henüz hazır değil' };
  await updateLocal('syncOffsets', (cur) => {
    const memory = normalizeSyncMemory(cur);
    const series = Object.assign({}, memory.series);
    const episodes = Object.assign({}, memory.episodes);
    delete episodes[context.seriesKey];
    delete series[context.seriesKey];
    series[context.seriesKey] = delay;
    const keys = Object.keys(series);
    for (const key of keys.slice(0, Math.max(0, keys.length - SYNC_SERIES_MAX))) delete series[key];
    return { series, episodes };
  });
  st.syncDelay = delay;
  st.syncSeriesKey = context.seriesKey;
  st.syncEpisodeId = context.episodeId;
  for (const [id, other] of tabs) {
    if (!other || other.syncSeriesKey !== context.seriesKey) continue;
    other.syncDelay = delay;
    sendReset(id, other);
    scheduleSaveTab(id, true);
  }
  log(tabId, 'Senkron tüm seriye uygulandı: ' + delay.toFixed(1) + ' sn');
  return { ok: true, seriesKey: context.seriesKey, delay };
}

async function setGlossary(tabId, globalText, seriesKey, seriesText) {
  try {
    if (isStr(globalText)) await updateLocal('glossary', () => cleanGlossaryText(globalText));
    if (isStr(seriesKey) && seriesKey.trim() && isStr(seriesText)) {
      const sk = seriesKey.trim();
      const text = cleanGlossaryText(seriesText);
      await updateLocal('seriesGlossaries', (cur) => {
        const map = Object.assign({}, isObj(cur) ? cur : {});
        if (text) map[sk] = text; else delete map[sk];
        return map;
      });
    }
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
  if (tabId == null) return { ok: true };
  log(tabId, 'Terim sözlüğü güncellendi');
  await reTranslate(tabId, false);
  return { ok: true };
}

// ---- dizi hafızası: şarkı (OP/ED) ve tabela satırları seri başına saklanır ----
// Aynı şarkı her bölümde yeniden çevrilmesin (günlük kota). Diyalog paylaşılmaz: sen/siz sahneye bağlıdır.
// model: hafızanın hangi Gemini modeli ve sözlükle yazıldığı; değişirse hafıza kullanılmaz.
const SERIES_MEM_LINES = 300;
const SERIES_MEM_SERIES = 40;
async function getSeriesMem(sk, sig) {
  if (!sk) return null;
  const all = await readLocal('seriesMem', isObj, {});
  const m = all[sk];
  return isObj(m) && m.sig === sig && isObj(m.lines) ? m.lines : null;
}
const isUnsafeKey = (k) => typeof k !== 'string' || k === 'prototype' || k in Object.prototype;
async function saveSeriesMem(sk, sig, pairs) {
  if (!sk || isUnsafeKey(sk) || !pairs.length) return;
  try {
    await updateLocal('seriesMem', (cur) => {
      const all = Object.assign({}, isObj(cur) ? cur : {});
      const old = isObj(all[sk]) && all[sk].sig === sig && isObj(all[sk].lines) ? all[sk].lines : {};
      const lines = Object.assign({}, old);
      for (const [en, tr] of pairs) {
        if (isUnsafeKey(en)) continue;
        delete lines[en];
        lines[en] = tr;
      }
      const keys = Object.keys(lines);
      for (const k of keys.slice(0, Math.max(0, keys.length - SERIES_MEM_LINES))) delete lines[k];
      delete all[sk];
      all[sk] = { sig, lines, at: Date.now() };
      const names = Object.keys(all);
      for (const k of names.slice(0, Math.max(0, names.length - SERIES_MEM_SERIES))) delete all[k];
      return all;
    });
  } catch (e) {}
}

// Bölümde en az iki kez geçen karakter isimleri (seri başına)
function getSeriesNames() { return readLocal('seriesNames', isObj, {}); }

// ---- yedek ----
function cleanProfileSettings(raw) {
  const clean = {};
  if (!isObj(raw)) return clean;
  for (const key of Object.keys(CRTR_DEFAULTS)) {
    const value = raw[key];
    const expected = CRTR_DEFAULTS[key];
    if (typeof expected === 'boolean' && typeof value === 'boolean') clean[key] = value;
    else if (typeof expected === 'number' && typeof value === 'number' && Number.isFinite(value)) clean[key] = value;
    else if (typeof expected === 'string' && typeof value === 'string' && !/[\u0000-\u001f]/.test(value)) clean[key] = value.slice(0, 64);
  }
  return clean;
}

function cleanProfileGemPrefs(raw) {
  if (!isObj(raw)) return {};
  const out = {};
  for (const key of ['think', 'autoGlossary', 'quotaSaver', 'paused']) {
    if (typeof raw[key] === 'boolean') out[key] = raw[key];
  }
  for (const key of ['model', 'modelOrder']) {
    if (typeof raw[key] === 'string' && !/[\u0000-\u001f]/.test(raw[key])) out[key] = raw[key].slice(0, 80);
  }
  return out;
}

async function exportCacheBackup(includeCache) {
  const all = await chrome.storage.local.get(null);
  const entries = {};
  if (includeCache !== false) {
    for (const [k, v] of Object.entries(all || {})) if (k.startsWith('c:') && Array.isArray(v)) entries[k] = v;
  }
  const offline = all.off && typeof all.off === 'object'
    ? {
      mode: ['off', 'backup', 'main'].includes(all.off.mode) ? all.off.mode : 'off',
      lowPower: all.off.lowPower !== false,
      variant: ['q8', 'fp32'].includes(all.off.variant) ? all.off.variant : 'q8',
      opt: ['all', 'disabled'].includes(all.off.opt) ? all.off.opt : 'all',
      remap: !!all.off.remap
    }
    : { mode: 'off', lowPower: true, variant: 'q8', opt: 'all', remap: false };
  const backup = {
    version: 2,
    exportedAt: new Date().toISOString(),
    apiKeysIncluded: false,
    settings: cleanProfileSettings(Object.assign({}, CRTR_DEFAULTS, isObj(all.settings) ? all.settings : {})),
    gemPrefs: Object.assign({ think: true, autoGlossary: true, quotaSaver: false, paused: false, modelOrder: 'balanced' }, cleanProfileGemPrefs(all.gem)),
    offline,
    glossary: isStr(all.glossary) ? all.glossary : '',
    seriesGlossaries: isObj(all.seriesGlossaries) ? all.seriesGlossaries : {},
    seriesHonorifics: isObj(all.seriesHonorifics) ? all.seriesHonorifics : {},
    syncOffsets: boundedSyncMemory(all.syncOffsets),
    prefLang: isStr(all.prefLang) ? all.prefLang : 'auto',
    vocab: Array.isArray(all.vocab) ? all.vocab : [],
    entries
  };
  if (includeCache !== false) backup.cidx = Array.isArray(all.cidx) ? all.cidx : [];
  const encoded = new TextEncoder().encode(JSON.stringify(backup, null, 2));
  if (encoded.byteLength > PROFILE_BACKUP_MAX_BYTES) {
    return { ok: false, error: 'Yedek 30 MB sınırını aşıyor. Önbelleği çıkartıp yeniden deneyin.' };
  }
  return backup;
}

// Yedekteki önbellek kayıtları: en yeni CACHE_MAX tanesi (yedeğin dizinine göre, yoksa yazılış sırası),
// her dizi MAX_SUB_UNIQ satır, her satır IMPORT_LINE_MAX karakter
function backupCacheEntries(entries, order) {
  const valid = Object.keys(entries).filter((k) => k.startsWith('c:') && Array.isArray(entries[k]));
  const ranked = Array.isArray(order)
    ? order.map((k) => 'c:' + k).filter((k) => valid.includes(k)).concat(valid)
    : valid;
  const newest = Array.from(new Set(ranked.reverse())).slice(0, CACHE_MAX).reverse();
  const updates = {};
  const keys = [];
  for (const k of newest) {
    updates[k] = entries[k].slice(0, MAX_SUB_UNIQ).map((x) => (isStr(x) ? x.slice(0, IMPORT_LINE_MAX) : null));
    keys.push(k.slice(2));
  }
  return { updates, keys };
}

function mergeSeriesGlossaries(current, incoming) {
  const merged = Object.assign({}, isObj(current) ? current : {});
  for (const [rawKey, sv] of Object.entries(incoming)) {
    const sk = String(rawKey).trim().slice(0, SERIES_KEY_MAX);
    if (!sk || isUnsafeKey(sk) || !isStr(sv) || !sv.trim()) continue;
    if (!Object.prototype.hasOwnProperty.call(merged, sk) && Object.keys(merged).length >= IMPORT_SERIES_MAX) continue;
    merged[sk] = sv.trim().slice(0, GLOSSARY_TEXT_MAX);
  }
  return merged;
}

function mergeVocab(current, incoming) {
  const byKey = new Map();
  for (const v of (Array.isArray(current) ? current : [])) if (v && v.word) byKey.set(String(v.word).toLowerCase(), v);
  for (const v of incoming.slice(0, VOCAB_IMPORT_MAX)) {
    const e = cleanVocabEntry(v);
    if (e) byKey.set(e.word.toLowerCase(), e);
  }
  return Array.from(byKey.values()).slice(0, VOCAB_MAX);
}

async function importCacheBackup(backup) {
  if (!isObj(backup) || (backup.version !== 2 && !isObj(backup.entries))) return { ok: false, error: 'Geçersiz yedek dosyası' };
  invalidateCacheStats();
  const { updates, keys } = backupCacheEntries(isObj(backup.entries) ? backup.entries : {}, backup.cidx);
  const fullProfile = backup.version === 2;
  try {
    await queueLocal(async () => {
      const r = await chrome.storage.local.get(['cidx', 'seriesGlossaries', 'seriesHonorifics', 'syncOffsets', 'vocab', 'settings', 'gem']);
      const { idx, drop } = pushCacheIndex(Array.isArray(r.cidx) ? r.cidx : [], keys, Math.max(CACHE_MAX, CACHE_IMPORT_MAX));
      const out = Object.assign({}, updates, { cidx: idx });
      if (isStr(backup.glossary)) out.glossary = backup.glossary.trim().slice(0, GLOSSARY_TEXT_MAX);
      else if (fullProfile) out.glossary = '';
      if (isStr(backup.prefLang)) out.prefLang = backup.prefLang.trim().slice(0, PREF_LANG_MAX);
      else if (fullProfile) out.prefLang = 'auto';
      if (isObj(backup.seriesGlossaries)) {
        out.seriesGlossaries = mergeSeriesGlossaries(fullProfile ? {} : r.seriesGlossaries, backup.seriesGlossaries);
      } else if (fullProfile) out.seriesGlossaries = {};
      if (isObj(backup.seriesHonorifics)) {
        const merged = fullProfile ? {} : Object.assign({}, isObj(r.seriesHonorifics) ? r.seriesHonorifics : {});
        for (const [rawKey, value] of Object.entries(backup.seriesHonorifics).slice(0, IMPORT_SERIES_MAX)) {
          const sk = String(rawKey).trim().slice(0, SERIES_KEY_MAX);
          if (sk && !isUnsafeKey(sk) && value === false) merged[sk] = false;
          else if (sk && value === true) delete merged[sk];
        }
        out.seriesHonorifics = merged;
      } else if (fullProfile) out.seriesHonorifics = {};
      if (isObj(backup.syncOffsets)) {
        const incoming = boundedSyncMemory(backup.syncOffsets);
        if (fullProfile) out.syncOffsets = incoming;
        else {
          const current = boundedSyncMemory(r.syncOffsets);
          const series = Object.assign({}, current.series, incoming.series);
          const episodes = Object.assign({}, current.episodes);
          for (const [sk, values] of Object.entries(incoming.episodes)) episodes[sk] = Object.assign({}, episodes[sk] || {}, values);
          out.syncOffsets = boundedSyncMemory({ series, episodes });
        }
      } else if (fullProfile) out.syncOffsets = { series: {}, episodes: {} };
      if (Array.isArray(backup.vocab)) out.vocab = mergeVocab(fullProfile ? [] : r.vocab, backup.vocab);
      else if (fullProfile) out.vocab = [];
      if (isObj(backup.settings)) {
        out.settings = fullProfile
          ? Object.assign({}, CRTR_DEFAULTS, cleanProfileSettings(backup.settings))
          : Object.assign({}, isObj(r.settings) ? r.settings : {}, cleanProfileSettings(backup.settings));
      } else if (fullProfile) out.settings = Object.assign({}, CRTR_DEFAULTS);
      if (isObj(backup.gemPrefs)) {
        out.gem = Object.assign({}, isObj(r.gem) ? r.gem : {}, cleanProfileGemPrefs(backup.gemPrefs));
      }
      if (isObj(backup.offline)) {
        out.off = {
          mode: ['off', 'backup', 'main'].includes(backup.offline.mode) ? backup.offline.mode : 'off',
          lowPower: backup.offline.lowPower !== false,
          variant: ['q8', 'fp32'].includes(backup.offline.variant) ? backup.offline.variant : 'q8',
          opt: ['all', 'disabled'].includes(backup.offline.opt) ? backup.offline.opt : 'all',
          remap: !!backup.offline.remap
        };
      } else if (fullProfile) out.off = { mode: 'off', lowPower: true, variant: 'q8', opt: 'all', remap: false };
      await chrome.storage.local.set(out);
      if (drop.length) await chrome.storage.local.remove(drop.map((k) => 'c:' + k));
    });
    return { ok: true, imported: keys.length };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

async function clearProfileData() {
  if (typeof resetUsageMem === 'function') resetUsageMem();
  try {
    await queueLocal(async () => {
      const all = await chrome.storage.local.get(null);
      const remove = Object.keys(all || {}).filter((key) =>
        key === 'glossary' || key === 'seriesGlossaries' || key === 'seriesHonorifics' ||
        key === 'syncOffsets' || key === 'prefLang' || key === 'vocab' || key === 'settings' ||
        key === 'off' || key === 'seriesNames' || key === 'seriesMem' || key === 'gemUsage' ||
        key === 'cidx' || key.startsWith('c:')
      );
      if (remove.length) await chrome.storage.local.remove(remove);
      if (isObj(all.gem)) {
        await chrome.storage.local.set({
          gem: Object.assign({}, all.gem, { think: true, autoGlossary: true, quotaSaver: false, paused: false, modelOrder: 'balanced' })
        });
      }
      return remove.filter((key) => key.startsWith('c:')).length;
    });
    invalidateCacheStats();
    CACHE_USAGE.hits = 0;
    CACHE_USAGE.misses = 0;
    return { ok: true };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

// ---- kelime defteri ----
function getVocab() { return readLocal('vocab', Array.isArray, []); }

const oneLine = (v, max) => String(v || '').replace(/\s+/g, ' ').trim().slice(0, max);

function cleanVocabEntry(raw) {
  const word = String((raw && raw.word) || '').trim();
  const tr = String((raw && raw.tr) || '').trim();
  if (!word || !tr) return null;
  return {
    word: word.slice(0, 80),
    tr: tr.slice(0, 160),
    defs: Array.isArray(raw.defs) ? raw.defs.slice(0, 3).map((x) => String(x || '').slice(0, 120)) : [],
    en: oneLine(raw.en, 1000),
    ctxTr: oneLine(raw.ctxTr, 1000),
    series: String(raw.series || '').trim().slice(0, 80),
    time: raw.time != null && raw.time !== '' && typeof raw.time !== 'boolean' && Number.isFinite(Number(raw.time)) && Number(raw.time) >= 0
      ? Math.floor(Number(raw.time)) : null,
    sl: normalizeSrcLang(raw.sl) || 'en',
    addedAt: Number(raw.addedAt) || Date.now()
  };
}

const vocabKey = (x) => String((x && x.word) || '').toLowerCase();

const vocabList = (v) => (Array.isArray(v) ? v : []);

async function upsertVocabEntry(raw) {
  const entry = cleanVocabEntry(raw);
  if (!entry) return { ok: false, error: 'Eksik kelime bilgisi' };
  const key = entry.word.toLowerCase();
  try {
    const next = await updateLocal('vocab', (cur) => [entry].concat(vocabList(cur).filter((x) => vocabKey(x) !== key)).slice(0, VOCAB_MAX));
    return { ok: true, entry, vocab: next };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

async function removeVocabWord(word) {
  const key = String(word || '').trim().toLowerCase();
  try {
    const next = await updateLocal('vocab', (cur) => vocabList(cur).filter((x) => vocabKey(x) !== key));
    return { ok: true, vocab: next };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

async function clearVocab() {
  try { await updateLocal('vocab', () => []); } catch (e) {}
}

// CSV hücresi; tablo programında formül olarak çalışmasın diye başına ' eklenir
function csvCell(v) {
  let t = String(v == null ? '' : v).replace(/\r?\n/g, ' ').trim();
  if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;
  return '"' + t.replace(/"/g, '""') + '"';
}

// Anki 2.1.55+ dosya başlıkları: başlık satırı karta dönüşmez
const ANKI_COLUMNS = ['Kelime', 'Anlam', 'Türler', 'Örnek (Kaynak)', 'Örnek (Türkçe)', 'Seri', 'Zaman', 'Dil'];

function vocabCsvRow(item, separator) {
  const cell = separator === '\t' ? tsvCell : csvCell;
  return [item.word, item.tr, Array.isArray(item.defs) ? item.defs.join(' | ') : '',
    item.en || '', item.ctxTr || '', item.series || '', formatVocabTime(item.time), item.sl || ''].map(cell).join(separator);
}

function tsvCell(v) {
  let t = String(v == null ? '' : v).replace(/[\t\r\n]+/g, ' ').trim();
  if (/^[=+\-@]/.test(t)) t = "'" + t;
  return t;
}

function formatVocabTime(value) {
  if (value == null || value === '' || typeof value === 'boolean') return '';
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const n = Math.floor(seconds);
  return [Math.floor(n / 3600), Math.floor((n % 3600) / 60), n % 60].map((x) => String(x).padStart(2, '0')).join(':');
}

async function exportVocabCsv(format) {
  const list = await getVocab();
  if (!list.length) return { ok: false, error: 'Kelime defteri boş' };
  const isTsv = format === 'tsv';
  const separator = isTsv ? '\t' : ',';
  const rows = ['#separator:' + (isTsv ? 'Tab' : 'Comma'), '#html:false', '#columns:' + ANKI_COLUMNS.join(separator)]
    .concat(list.map((v) => vocabCsvRow(v, separator)));
  return {
    ok: true,
    csv: '﻿' + rows.join('\n') + '\n',
    count: list.length,
    filename: 'moore-kelime-defteri-' + new Date().toISOString().slice(0, 10) + (isTsv ? '.tsv' : '.csv')
  };
}

// ---- kelime bakma (Google sözlük yanıtı) ----
const wordCache = new Map();

function lookupSrcLang(o, st) {
  return normalizeSrcLang(o.sl) ||
    (st && (normalizeSrcLang(st.subLang) || (Array.isArray(st.uniq) && looksEnglish(st.uniq) ? 'en' : ''))) || 'en';
}

function parseDictReply(j, word, sl) {
  const primary = (j && j[0] ? j[0] : []).map((x) => (x && x[0]) || '').join('').trim();
  const defs = [];
  for (const entry of (Array.isArray(j && j[1]) ? j[1].slice(0, 3) : [])) {
    if (entry && entry[0] && Array.isArray(entry[1])) defs.push(entry[0] + ': ' + entry[1].slice(0, 4).join(', '));
  }
  return { ok: true, word, sl, tr: postprocessTr(primary, false), defs };
}

function rememberWord(key, res) {
  if (wordCache.size >= WORD_CACHE_MAX) wordCache.delete(wordCache.keys().next().value);
  wordCache.set(key, res);
}

async function lookupWordOffline(word, sl, tabId) {
  try {
    const off = await getOffCfg();
    if (!offUsable(off, sl)) return null;
    const out = await translateBatchOffline([word], ['line'], [], tabId);
    const tr = out && out[0] ? String(out[0]).trim() : '';
    return tr ? { ok: true, word, sl, tr, defs: ['cihaz içi çeviri'] } : null;
  } catch (e) {
    return null;
  }
}

async function lookupWord(rawWord, opts, tabId) {
  const word = String(rawWord || '').replace(/^[^\p{L}\p{N}'’-]+|[^\p{L}\p{N}'’-]+$/gu, '').trim();
  if (!word) return { ok: false, error: 'Geçersiz kelime' };
  const o = opts || {};
  const sl = lookupSrcLang(o, tabId != null ? tabs.get(tabId) : null);
  const key = sl + '|' + word.toLowerCase();
  let res = wordCache.get(key);
  if (!res) {
    const off = await getOffCfg();
    if (off && off.mode === 'main' && offUsable(off, sl)) {
      res = await lookupWordOffline(word, sl, tabId);
      if (res) rememberWord(key, res);
    }
  }
  if (!res) {
    try {
      const j = await fetchJson(gtxSingleUrl(sl, word, ['t', 'bd']));
      res = parseDictReply(j, word, sl);
      rememberWord(key, res);
    } catch (e) {
      res = await lookupWordOffline(word, sl, tabId);
      if (!res) return { ok: false, error: e.message };
      rememberWord(key, res);
    }
  }
  if (!(o.save && o.en)) return res;
  const series = tabId != null ? (await seriesTitle(tabId)) || o.series || '' : o.series || '';
  const saved = await upsertVocabEntry({
    word: res.word, tr: res.tr, defs: res.defs, en: o.en, ctxTr: o.ctxTr || '',
    series, time: o.time, sl: res.sl
  });
  return Object.assign({}, res, { saved: !!saved.ok });
}

// ---- tercih edilen kaynak dil ----
function getPrefLang() {
  return readLocal('prefLang', (v) => isStr(v) && !!v.trim(), 'auto').then((v) => v.trim());
}
