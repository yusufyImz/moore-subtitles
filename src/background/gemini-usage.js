// gemini-usage.js: günlük Gemini istek sayacı (menüdeki kota göstergesi için).
// Ücretsiz kota model başına ve Pasifik saatiyle gece yarısı sıfırlanır; sayaç da o güne göre tutulur.
// Sınır sabit yazılmaz (Google değiştiriyor): günlük kota hatasında Gemini'nin bildirdiği sınır saklanır.
// storage.local "gemUsage": { day, models: { [model]: { n, limit, full } }, eps: [bölüm başına istek] }
// Anahtar ya da metin saklanmaz; yalnızca sayılar.
'use strict';

const USAGE_KEY = 'gemUsage';
const USAGE_EPS = 5; // ortalama için son bölüm sayısı
const USAGE_HISTORY_DAYS = 14;
let usageMem = null;
let usageSaveT = 0;

function pacificDay(now) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
  } catch (e) {
    return new Date((now || new Date()).getTime() - 8 * 3600e3).toISOString().slice(0, 10);
  }
}

async function loadUsage() {
  if (!usageMem) {
    let u = null;
    try { u = (await chrome.storage.local.get(USAGE_KEY))[USAGE_KEY]; } catch (e) { u = null; }
    usageMem = u && typeof u === 'object' ? u : {};
    if (!usageMem.models || typeof usageMem.models !== 'object') usageMem.models = {};
    if (!Array.isArray(usageMem.eps)) usageMem.eps = [];
    if (!Array.isArray(usageMem.history)) usageMem.history = [];
    const savedStats = usageMem.keyStats && typeof usageMem.keyStats === 'object' ? Object.entries(usageMem.keyStats) : [];
    usageMem.keyStats = {};
    for (const [keyId, raw] of savedStats.slice(-24)) {
      if (!keyId || keyId === '__proto__' || keyId === 'prototype' || keyId === 'constructor' || !raw || typeof raw !== 'object') continue;
      usageMem.keyStats[keyId.slice(0, 100)] = {
        n: Math.max(0, Math.floor(Number(raw.n) || 0)),
        lastAt: Math.max(0, Number(raw.lastAt) || 0),
        model: String(raw.model || '').slice(0, 80)
      };
    }
  }
  const day = pacificDay();
  if (usageMem.day !== day) {
    // Yeni gün: sayılar sıfırlanır, öğrenilen sınır ve bölüm ortalaması kalır
    const models = {};
    for (const [m, v] of Object.entries(usageMem.models)) if (v && v.limit) models[m] = { n: 0, limit: v.limit };
    usageMem.day = day;
    usageMem.models = models;
  }
  usageMem.history = usageMem.history.filter((x) => x && /^\d{4}-\d{2}-\d{2}$/.test(x.day)).slice(-USAGE_HISTORY_DAYS);
  return usageMem;
}

function saveUsageSoon() {
  if (usageSaveT) return;
  usageSaveT = setTimeout(() => {
    usageSaveT = 0;
    try { chrome.storage.local.set({ [USAGE_KEY]: usageMem }); } catch (e) { /* sayaç kaybı önemsiz */ }
  }, 800);
}

function usageModel(u, model) {
  const k = String(model || '?');
  if (!u.models[k]) u.models[k] = { n: 0 };
  return u.models[k];
}

function dailyUsage(u) {
  let row = u.history.find((x) => x.day === u.day);
  if (!row) {
    row = { day: u.day, n: 0, inTok: 0, outTok: 0, thinkTok: 0 };
    u.history.push(row);
    u.history = u.history.slice(-USAGE_HISTORY_DAYS);
  }
  return row;
}

function addMetaTokens(m, meta) {
  if (!meta || typeof meta !== 'object') return;
  const p = Number(meta.promptTokenCount) || 0;
  const c = Number(meta.candidatesTokenCount) || 0;
  const t = Number(meta.thoughtsTokenCount) || 0;
  if (p > 0) m.inTok = (m.inTok || 0) + p;
  if (c > 0) m.outTok = (m.outTok || 0) + c;
  if (t > 0) m.thinkTok = (m.thinkTok || 0) + t;
}

function addDailyTokens(row, meta) {
  if (!meta || typeof meta !== 'object') return;
  row.inTok += Number(meta.promptTokenCount) || 0;
  row.outTok += Number(meta.candidatesTokenCount) || 0;
  row.thinkTok += Number(meta.thoughtsTokenCount) || 0;
}

// Gemini'ye ulaşan başarılı istek ve (varsa) usageMetadata token sayacı
async function usageCount(model, meta) {
  const u = await loadUsage();
  const m = usageModel(u, model);
  m.n++;
  addMetaTokens(m, meta);
  const day = dailyUsage(u);
  day.n++;
  addDailyTokens(day, meta);
  saveUsageSoon();
}

async function usageTokens(model, meta) {
  if (!meta || typeof meta !== 'object') return;
  const u = await loadUsage();
  addMetaTokens(usageModel(u, model), meta);
  addDailyTokens(dailyUsage(u), meta);
  saveUsageSoon();
}

async function usageRate429(model, keyId) {
  if (!keyId) return;
  const u = await loadUsage();
  const id = String(keyId).slice(0, 100);
  if (id === '__proto__' || id === 'prototype' || id === 'constructor') return;
  const stat = u.keyStats[id] || { n: 0 };
  stat.n = Math.max(0, Math.floor(Number(stat.n) || 0)) + 1;
  stat.lastAt = Date.now();
  stat.model = String(model || '').slice(0, 80);
  u.keyStats[id] = stat;
  const ids = Object.keys(u.keyStats);
  for (const oldId of ids.slice(0, Math.max(0, ids.length - 24))) delete u.keyStats[oldId];
  saveUsageSoon();
}

// Günlük kota doldu: model o gün dolu, bildirilen sınır saklanır
async function usageFull(model, limit) {
  const u = await loadUsage();
  const m = usageModel(u, model);
  m.full = true;
  if (limit > 0) m.limit = limit;
  saveUsageSoon();
}

// Gemini'yle baştan çevrilen bir bölümün istek sayısı (yazım ve yeniden sorma dahil)
async function usageEpisode(calls) {
  if (!(calls > 0)) return;
  const u = await loadUsage();
  u.eps = u.eps.concat(Math.round(calls)).slice(-USAGE_EPS);
  saveUsageSoon();
}

// Gemini hata gövdesinden günlük sınır: "limit: 250" ya da details[].violations[].quotaValue
function quotaLimitOf(ej) {
  const s = String((ej && ej.message) || '') + ' ' + JSON.stringify((ej && ej.details) || '');
  const m = /limit:\s*(\d+)/i.exec(s) || /"quotaValue"\s*:\s*"?(\d+)/.exec(s);
  return m ? parseInt(m[1], 10) : 0;
}

// Menü için özet: { day, model, n, limit, full, perEp, epsLeft, inTok, outTok, thinkTok, others }
async function usageSummary(model) {
  const u = await loadUsage();
  const m = u.models[model] || { n: 0 };
  const perEp = u.eps.length ? Math.round(u.eps.reduce((a, b) => a + b, 0) / u.eps.length) : 0;
  const left = m.limit ? Math.max(0, m.limit - m.n) : null;
  const others = Object.entries(u.models).filter(([k, v]) => k !== model && v.n > 0)
    .map(([k, v]) => ({ model: k, n: v.n, full: !!v.full, inTok: v.inTok || 0, outTok: v.outTok || 0, thinkTok: v.thinkTok || 0 }));
  return {
    day: u.day, model, n: m.n || 0, limit: m.limit || 0, full: !!m.full, perEp,
    inTok: m.inTok || 0, outTok: m.outTok || 0, thinkTok: m.thinkTok || 0,
    epsLeft: m.full ? 0 : (left != null && perEp ? Math.floor(left / perEp) : null),
    others,
    history: u.history.map((x) => ({ day: x.day, n: x.n || 0, inTok: x.inTok || 0, outTok: x.outTok || 0, thinkTok: x.thinkTok || 0 })),
    keyStats: Object.entries(u.keyStats).map(([keyId, stat]) => ({
      keyId, rate429: stat.n || 0, last429At: stat.lastAt || 0, model: stat.model || ''
    }))
  };
}

// Sınamalar için: bellekteki sayacı sıfırla
function resetUsageMem() {
  usageMem = null;
  if (usageSaveT) { clearTimeout(usageSaveT); usageSaveT = 0; }
}
