// engine-google.js: Google Çeviri (gtx) ağ çağrıları ve paket çevirisi.
// Metin ön/son işleme, bağlam ve isim kuralları src/core/ içindedir; burada yalnızca istekler.
'use strict';

const GTX_BASE = 'https://translate.googleapis.com/translate_a/';
const GTX_RETRIES = 4;
const GTX_CLIENTS = ['gtx', 'dict-chrome-ex'];
const GTX_SPLIT_MIN = 6;          // çoklu istek başarısızsa bu kadardan uzun paket ikiye bölünür
const GTX_FAIL_STREAK = 3;        // üst üste bu kadar başarısızlıkta çoklu istek dinlenir
const GTX_COOLDOWN_MS = 30000;
const GTX_SINGLE_PARALLEL = 5;
const NAME_RESCUE_MAX = 6;

// Çoklu istek durumu (kullanılan yöntem paylaşılmaz; sonuç dizisinin .method alanında döner)
const gtxState = { client: 'gtx', failStreak: 0, cooldownUntil: 0 };

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

// 429/5xx ve ağ hatalarında üstel bekleme; diğer HTTP hataları kesin
async function fetchJson(url) {
  let lastErr;
  for (let attempt = 0; attempt < GTX_RETRIES; attempt++) {
    try {
      const r = await timedFetch(url, { credentials: 'omit' });
      if (r.status === 429 || r.status >= 500) throw new Error('HTTP ' + r.status);
      if (!r.ok) { const e = new Error('HTTP ' + r.status); e.fatal = true; e.status = r.status; throw e; }
      return await r.json();
    } catch (e) {
      lastErr = e;
      if (e.fatal) break;
      await pause(700 * Math.pow(2, attempt) * (0.75 + Math.random() * 0.5));
    }
  }
  throw lastErr;
}

function gtxSingleUrl(sl, text, dts) {
  return GTX_BASE + 'single?client=gtx&sl=' + encodeURIComponent(sl || 'auto') + '&tl=' + TL +
    dts.map((d) => '&dt=' + d).join('') + '&q=' + encodeURIComponent(text);
}

function gtxMultiUrl(client, sl, texts) {
  return GTX_BASE + 't?client=' + client + '&sl=' + encodeURIComponent(sl || 'auto') + '&tl=' + TL +
    '&format=text&' + texts.map((t) => 'q=' + encodeURIComponent(t)).join('&');
}

const hasNewline = (t) => String(t).includes('\n');

async function gtxSingle(text, sl, kind, termPairs) {
  const j = await fetchJson(gtxSingleUrl(sl, preprocessForGtx(text, termPairs), ['t']));
  const raw = (j && j[0] ? j[0] : []).map((x) => (x && x[0]) || '').join('').trim();
  return raw ? postprocessTr(raw, hasNewline(text), text, kind) : '';
}

// Çoklu yanıt: her öğe ya düz metin ya da [metin, dil]
function readMultiReply(j, count) {
  if (count === 1 && Array.isArray(j) && typeof j[0] === 'string') j = [j];
  if (!Array.isArray(j) || j.length !== count) return null;
  const out = j.map((x) => (typeof x === 'string' ? x : (Array.isArray(x) && typeof x[0] === 'string' ? x[0] : null)));
  return out.some((x) => x == null) ? null : out;
}

const GTX_MULTI_URL_MAX = 3800;

async function gtxMultiOnce(texts, sl, kinds, termPairs) {
  const clients = [gtxState.client].concat(GTX_CLIENTS.filter((c) => c !== gtxState.client));
  const prepped = texts.map((t) => preprocessForGtx(t, termPairs));
  for (const client of clients) {
    try {
      const url = gtxMultiUrl(client, sl, prepped);
      if (texts.length > 1 && url.length > GTX_MULTI_URL_MAX) return null;
      const raw = readMultiReply(await fetchJson(url), texts.length);
      if (!raw) continue;
      gtxState.client = client;
      gtxState.failStreak = 0;
      return raw.map((x, i) => postprocessTr(x, hasNewline(texts[i]), texts[i], kinds && kinds[i]));
    } catch (e) {}
  }
  return null;
}

function gtxMultiTooLong(texts, sl, termPairs) {
  if (texts.length <= 1) return false;
  const prepped = texts.map((t) => preprocessForGtx(t, termPairs));
  return gtxMultiUrl(gtxState.client || GTX_CLIENTS[0], sl, prepped).length > GTX_MULTI_URL_MAX;
}

async function gtxMultiChunk(texts, sl, kinds, termPairs, depth) {
  if (!gtxMultiTooLong(texts, sl, termPairs)) {
    const whole = await gtxMultiOnce(texts, sl, kinds, termPairs);
    if (whole) return whole;
  }
  const canSplit = texts.length > (gtxMultiTooLong(texts, sl, termPairs) ? 1 : GTX_SPLIT_MIN);
  if (canSplit && depth < 3) {
    const mid = Math.floor(texts.length / 2);
    const [a, b] = await Promise.all([
      gtxMultiChunk(texts.slice(0, mid), sl, kinds && kinds.slice(0, mid), termPairs, depth + 1),
      gtxMultiChunk(texts.slice(mid), sl, kinds && kinds.slice(mid), termPairs, depth + 1)
    ]);
    if (a && b) return a.concat(b);
    if (a || b) return (a || new Array(mid).fill(null)).concat(b || new Array(texts.length - mid).fill(null));
  }
  return null;
}

async function gtxMulti(texts, sl, kinds, termPairs) {
  if (Date.now() < gtxState.cooldownUntil) return null;
  const out = await gtxMultiChunk(texts, sl, kinds, termPairs, 0);
  if (out && !out.some((x) => x == null)) return out;
  if (++gtxState.failStreak >= GTX_FAIL_STREAK) {
    gtxState.cooldownUntil = Date.now() + GTX_COOLDOWN_MS;
    gtxState.failStreak = 0;
  }
  return out;
}

// Çoklu istek olmazsa (veya yarım dönerse) eksik satırlar beşerli gruplarla tek tek.
// Dönen dizinin .method alanı: kullanılan yol
async function translatePlainGoogle(texts, sl, kinds, termPairs) {
  const multi = await gtxMulti(texts, sl, kinds, termPairs);
  let res;
  let todo;
  if (multi) {
    todo = multi.map((x, i) => (x == null ? i : -1)).filter((i) => i >= 0);
    if (!todo.length) { multi.method = 'çoklu (' + gtxState.client + ')'; return multi; }
    res = multi;
    res.method = 'çoklu + tekli';
  } else {
    res = new Array(texts.length).fill(null);
    res.method = 'tekli (single)';
    todo = texts.map((_, i) => i);
  }
  for (let i = 0; i < todo.length; i += GTX_SINGLE_PARALLEL) {
    await Promise.all(todo.slice(i, i + GTX_SINGLE_PARALLEL).map(async (idx) => {
      try { res[idx] = (await gtxSingle(texts[idx], sl, kinds && kinds[idx], termPairs)) || null; } catch (e) {}
    }));
  }
  return res;
}

// Kısa satırlar önceki/sonraki cümleyle gider; hedef satır seçilemezse tek başına yeniden
async function translateWithCtxGoogle(texts, sl, kinds, termPairs, ctx) {
  const cb = buildCtxBatch(texts, kinds, ctx);
  if (!cb.plan.some(Boolean)) return translatePlainGoogle(texts, sl, kinds, termPairs);
  const raw = await translatePlainGoogle(cb.send, sl, cb.kinds, termPairs);
  const miss = [];
  const out = raw.map((tr, i) => {
    const p = cb.plan[i];
    if (!p) return tr;
    const mid = pickCtxLine(tr, p);
    if (mid) return postprocessTr(mid, false, texts[i], (kinds && kinds[i]) || 'line');
    miss.push(i);
    return null;
  });
  out.method = raw.method;
  if (miss.length) {
    const again = await translatePlainGoogle(miss.map((i) => texts[i]), sl, miss.map((i) => kinds && kinds[i]), termPairs);
    miss.forEach((i, k) => { out[i] = again[k]; });
  }
  return out;
}

// Konuşmacı etiketi ("Rin: ...") ve kekeleme ("I-I ...") gönderilmeden ayrılır, sonra geri eklenir
function splitLabelsAndStutter(texts, kinds) {
  const kindOf = (i) => kinds && kinds[i];
  const labels = texts.map((t, i) => (kindOf(i) === 'sign' ? null : splitSpeakerLabel(t)));
  const afterLabel = texts.map((t, i) => (labels[i] ? labels[i].body : t));
  const stutters = afterLabel.map((t, i) => (kindOf(i) === 'sign' || kindOf(i) === 'lyric' ? null : splitStutter(t)));
  const send = afterLabel.map((t, i) => (stutters[i] ? stutters[i].body : t));
  return { labels, stutters, send };
}

function restoreLabel(label, tr) {
  // Google etiketi kendisi de koyduysa ikinci kez ekleme
  const body = String(tr).replace(/^\s*\p{Lu}[\p{L}'’.-]{1,20}:\s*/u, (m) => (m.trim().slice(0, -1) === label ? '' : m));
  return label + ': ' + body;
}

// İki konuşmacılı satırda satır sonu kaybolduysa önce yeniden bölmeyi, olmazsa tek tek çeviriyi dener
async function fixDualLines(send, res, sl, termPairs) {
  const redo = [];
  send.forEach((t, i) => {
    const parts = splitDualLines(t);
    if (!parts || !res[i]) return;
    const fixed = reflowDualLines(res[i], parts);
    if (fixed) res[i] = fixed; else redo.push({ i, parts });
  });
  if (!redo.length) return;
  const flat = redo.flatMap((r) => r.parts.map((p) => p.body));
  const tr = await translateWithCtxGoogle(flat, sl, flat.map(() => 'line'), termPairs, null);
  let at = 0;
  for (const r of redo) {
    const out = r.parts.map((p, k) => {
      const x = shortLineTr(p.body, sl, 'line') || tr[at + k];
      return x ? p.dash + ' ' + String(x).replace(/^\s*[-–—]\s*/, '') : null;
    });
    at += r.parts.length;
    if (out.every(Boolean)) res[r.i] = out.join('\n');
  }
}

// Google motoru: texts → Türkçe (başarısız satır null)
async function translateBatchGoogle(texts, sl, kinds, termPairs, ctx) {
  const { labels, stutters, send } = splitLabelsAndStutter(texts, kinds);
  const res = await translateWithCtxGoogle(send, sl, kinds, termPairs, ctx);
  stutters.forEach((s, i) => { if (s && res[i]) res[i] = addStutterTr(res[i]); });
  labels.forEach((l, i) => { if (l && res[i]) res[i] = restoreLabel(l.label, res[i]); });
  await fixDualLines(send, res, sl, termPairs);
  return res;
}

// ---- isim koruma: Google "Hope" → "Umut" gibi isimleri çevirdiyse yer tutucuyla yeniden ----
function episodeNames(st) {
  if (!st || !Array.isArray(st.uniq)) return null;
  if (!st.gtxNames || st.gtxNamesFor !== st.gen) {
    st.gtxNames = detectEpisodeNames(st.uniq, st.kinds || []);
    st.gtxNamesFor = st.gen;
  }
  return st.gtxNames;
}

function lostNameJobs(texts, res, names) {
  const jobs = [];
  texts.forEach((t, i) => {
    if (!res[i]) return;
    const nm = namesInLine(t, names).slice(0, NAME_PH_HEADS.length);
    if (nm.length && !nm.every((n) => res[i].includes(n))) jobs.push({ i, names: nm });
  });
  return jobs.slice(0, NAME_RESCUE_MAX);
}

async function translateWithNamePlaceholders(text, nm, sl, kind, termPairs) {
  const ph = nm.map((n, k) => NAME_PH_HEADS[k] + n.slice(-2).toLowerCase());
  let src = text;
  nm.forEach((n, k) => { src = src.replace(new RegExp('\\b' + escapeRegExp(n) + '\\b', 'g'), ph[k]); });
  let tr = await gtxSingle(src, sl, kind, termPairs);
  if (!tr) return null;
  for (let k = 0; k < ph.length; k++) {
    const re = new RegExp(escapeRegExp(ph[k]), 'gi');
    if (!re.test(tr)) return null;
    tr = tr.replace(new RegExp(escapeRegExp(ph[k]), 'gi'), nm[k]);
  }
  return tr;
}

async function rescueNamesInBatch(texts, res, sl, kinds, termPairs, names) {
  await Promise.all(lostNameJobs(texts, res, names).map(async (job) => {
    try {
      const tr = await translateWithNamePlaceholders(texts[job.i], job.names, sl, kinds && kinds[job.i], termPairs);
      if (tr) res[job.i] = tr;
    } catch (e) {}
  }));
}
