// cues.js: tek satır işlemleri (yeniden çevir, düzenle, öne al) ve Gemini ile bölüm cilalama.
'use strict';

const PRIO_MAX_BUSY = 4;      // aynı anda öne alınan en fazla satır
const PRIO_TARGETS = 5;       // istenen satır + sıradaki en fazla 4 boş satır
const PRIO_LOOKAHEAD = 7;
const POLISH_MAX_LINES = 35;
const POLISH_MAX_CHARS = 3600;
const POLISH_WORKERS = 2;
const MANUAL_CUE_MAX = 500;

function cueState(tabId) {
  return tabId != null ? tabs.get(tabId) || null : null;
}

function validCue(st, uIdx) {
  return !!st && Array.isArray(st.uniq) && Array.isArray(st.tr) &&
    Number.isInteger(uIdx) && uIdx >= 0 && uIdx < st.uniq.length && uIdx < st.tr.length;
}

// Menü satırı hangi bölümde seçtiyse (gen) o bölüme uygulanır; gen yoksa denetlenmez
const EPISODE_CHANGED = 'Bölüm değişti';
function staleCueGen(st, gen) {
  return typeof gen === 'number' && !!st && gen !== st.gen;
}

// Değişen satırları sekmeye gönderir ve kaydeder; bölüm tamsa önbelleğe yazar
function commitCues(tabId, st, gen, updates, opts) {
  st.done = countDone(st.tr);
  sendTrItems(tabId, st, gen, updates);
  scheduleSaveTab(tabId, !!opts.now);
  if (opts.cache && st.key && st.done === st.total) cacheSet(st.key, cacheableTr(st));
}

// Gemini ayarı ve sözlük (tek satır işlemlerinin ortak hazırlığı)
// (başlık yalnızca Gemini kullanılacaksa sonradan okunur)
async function cueEngine(tabId) {
  const g = await getGem();
  refreshGemInfo(g);
  const glossary = await getEffectiveGlossary(tabId);
  return { g, useGem: gemUsable(g), glossary, termPairs: parseGlossaryTermPairs(glossary), title: '' };
}

const googleOpts = (st, sl, tabId, ctx) => ({ names: sl === 'en' ? episodeNames(st) : null, tabId, ctx });

async function retranslateWithGemini(tabId, st, uIdx, eng, order) {
  const pos = order.fullOrder.indexOf(uIdx);
  const before = ctxBefore(st, order.fullOrder, order.startTimes, pos, 3, { scenes: true });
  const after = ctxAfter(st, order.fullOrder, pos, 2);
  const item = gemItem(st, uIdx, 0);
  if (st.tr && st.tr[uIdx]) item.previous_tr = st.tr[uIdx];
  const nameCtx = await gemNameCtx(st, eng.title);
  const gm = await translateBatchGemini(eng.g, tabId, [item], before, after, eng.title, eng.glossary, { temp: 0.35, nameCtx, sl: srcLangOf(st) });
  return (gm && gm.get(0)) || '';
}

async function retranslateWithGoogle(tabId, st, uIdx, eng, order) {
  const sl = srcLangOf(st);
  const kind = (st.kinds && st.kinds[uIdx]) || 'line';
  const ctx = [lineCtx(st, order.fullOrder, order.posOf, order.startTimes, uIdx)];
  const r = await translateBatch([st.uniq[uIdx]], sl, [kind], eng.termPairs, googleOpts(st, sl, tabId, ctx));
  return (r && r[0]) || '';
}

async function retranslateCue(tabId, uIdx, wantGen) {
  const st = cueState(tabId);
  if (staleCueGen(st, wantGen)) return { ok: false, error: EPISODE_CHANGED };
  if (!validCue(st, uIdx)) return { ok: false, error: 'Yeniden çevrilecek satır bulunamadı' };
  const gen = st.gen;
  const changed = { ok: false, error: EPISODE_CHANGED };
  const eng = await cueEngine(tabId);
  if (eng.useGem) eng.title = await seriesTitle(tabId);
  const order = buildCueOrder(st);
  let newTr = '';
  if (eng.useGem) {
    newTr = await retranslateWithGemini(tabId, st, uIdx, eng, order);
    if (st.gen !== gen) return changed;
  }
  let googleTr = '';
  if (!newTr) {
    newTr = googleTr = await retranslateWithGoogle(tabId, st, uIdx, eng, order);
    if (st.gen !== gen) return changed;
  }
  if (!newTr) return { ok: false, error: 'Satır yeniden çevrilemedi' };
  // Gemini başarısız olup Google'la çevrildiyse satır zayıftır (önbelleğe Gemini çıktısı diye girmez)
  newTr = setLine(st, uIdx, newTr, eng.useGem && newTr === googleTr);
  commitCues(tabId, st, gen, [[uIdx, newTr]], { now: true, cache: true });
  log(tabId, 'Satır #' + (uIdx + 1) + ' yeniden çevrildi → "' + newTr.slice(0, 50) + '"');
  return { ok: true, uIdx, tr: newTr };
}

async function editCue(tabId, uIdx, rawText, wantGen) {
  const st = cueState(tabId);
  if (typeof wantGen !== 'number') return { ok: false, error: 'Bölüm bilgisi güncel değil' };
  if (staleCueGen(st, wantGen)) return { ok: false, error: EPISODE_CHANGED };
  if (!validCue(st, uIdx)) return { ok: false, error: 'Düzenlenecek satır bulunamadı' };
  if (typeof rawText !== 'string') return { ok: false, error: 'Çeviri metni geçersiz' };
  const text = rawText.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').trim();
  if (!text) return { ok: false, error: 'Çeviri boş olamaz' };
  if (text.length > MANUAL_CUE_MAX) return { ok: false, error: 'Çeviri 500 karakterden kısa olmalı' };

  const gen = st.gen;
  const previous = st.tr[uIdx];
  const wasWeak = isWeak(st, uIdx);
  const hadFixed = Array.isArray(st.fixedIdx) && st.fixedIdx.includes(uIdx);
  st.tr[uIdx] = text;
  if (!Array.isArray(st.weak)) st.weak = [];
  st.weak[uIdx] = 0;
  if (!Array.isArray(st.fixedIdx)) st.fixedIdx = [];
  if (!st.fixedIdx.includes(uIdx)) st.fixedIdx.push(uIdx);
  if (st.key && !(await cacheMerge(st.key, cacheableTr(st)))) {
    st.tr[uIdx] = previous;
    st.weak[uIdx] = wasWeak ? 1 : 0;
    if (!hadFixed) st.fixedIdx = st.fixedIdx.filter((i) => i !== uIdx);
    return { ok: false, error: 'Önbelleğe kaydedilemedi; satır değişikliği uygulanmadı' };
  }
  commitCues(tabId, st, gen, [[uIdx, text]], { now: true, cache: false });
  log(tabId, 'Satır #' + (uIdx + 1) + ' elle düzeltildi');
  return { ok: true, uIdx, tr: text };
}

// ---- öne alma: ekranda görünmesi gereken ama henüz çevrilmemiş satır ----
function prioTargets(st, uIdx, fullOrder) {
  const targets = [uIdx];
  const p0 = fullOrder.indexOf(uIdx);
  if (p0 < 0) return targets;
  for (let k = p0 + 1; k < Math.min(fullOrder.length, p0 + PRIO_LOOKAHEAD) && targets.length < PRIO_TARGETS; k++) {
    const u = fullOrder[k];
    if (!st.tr[u] && !st.prioSet.has(u)) targets.push(u);
  }
  return targets;
}

async function prioWithGemini(tabId, st, targets, eng, fullOrder) {
  const p0 = fullOrder.indexOf(targets[0]);
  const before = ctxBefore(st, fullOrder, null, p0, 2);
  const after = p0 >= 0 ? ctxAfter(st, fullOrder, p0 + targets.length - 1, 2) : [];
  const items = targets.map((u, k) => gemItem(st, u, k));
  const nameCtx = await gemNameCtx(st, eng.title);
  const gm = await translateBatchGemini(eng.g, tabId, items, before, after, eng.title, eng.glossary, { fast: true, nameCtx, sl: srcLangOf(st) });
  return gm && gm.size ? gm : null;
}

async function prioWithGoogle(tabId, st, targets, eng) {
  const sl = srcLangOf(st);
  const kinds = st.kinds || [];
  const res = await translateBatch(targets.map((u) => st.uniq[u]), sl, targets.map((u) => kinds[u] || 'line'), eng.termPairs,
    googleOpts(st, sl, tabId, undefined));
  return new Map(targets.map((_, k) => [k, res[k]]).filter(([, v]) => !!v));
}

async function prioritizeCue(tabId, uIdx, pos) {
  const st = cueState(tabId);
  if (!st || !Array.isArray(st.uniq) || !Array.isArray(st.tr)) return { ok: false };
  if (typeof pos === 'number' && Number.isFinite(pos)) st.pos = pos;
  if (!validCue(st, uIdx)) return { ok: false };
  if (st.tr[uIdx]) return { ok: true, already: true };
  if (!st.prioSet) st.prioSet = new Set();
  if (st.prioSet.has(uIdx) || st.prioSet.size >= PRIO_MAX_BUSY) return { ok: true, busy: true };
  const gen = st.gen;
  const { fullOrder } = buildCueOrder(st);
  const targets = prioTargets(st, uIdx, fullOrder);
  targets.forEach((t) => st.prioSet.add(t));
  try {
    const eng = await cueEngine(tabId);
    let mapped = null;
    // Acele satırlar zayıftır: Gemini bölümünde asıl paket gelince üzerine yazılır
    const weak = eng.useGem;
    // Gemini yalnızca yoğun değilken; tek satır için beklemek yerine Google
    if (eng.useGem && gemRateCalm(eng.g.model, eng.g.keyId)) {
      eng.title = await seriesTitle(tabId);
      mapped = await prioWithGemini(tabId, st, targets, eng, fullOrder);
      if (st.gen !== gen) return { ok: false };
    }
    if (!mapped) {
      mapped = await prioWithGoogle(tabId, st, targets, eng);
      if (st.gen !== gen) return { ok: false };
    }
    const updates = [];
    targets.forEach((u, k) => {
      const tr = mapped.get(k);
      if (tr && !st.tr[u]) updates.push([u, setLine(st, u, tr, weak)]);
    });
    if (updates.length) commitCues(tabId, st, gen, updates, { now: false, cache: false });
    return { ok: true, updated: updates.length };
  } finally {
    if (st.prioSet) targets.forEach((t) => st.prioSet.delete(t));
  }
}

// ---- cilalama: çevrilmiş satırları Gemini editörüne düzelttir ----
function polishBatches(st, targets) {
  const batches = [];
  let cur = [], chars = 0;
  for (const u of targets) {
    const add = st.uniq[u].length + st.tr[u].length + 24;
    if (cur.length && (cur.length >= POLISH_MAX_LINES || chars + add > POLISH_MAX_CHARS)) {
      batches.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(u);
    chars += add;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

function polishItems(st, idxs, startTimes) {
  return idxs.map((u, k) => {
    const it = { i: k, en: st.uniq[u], tr: st.tr[u] };
    const g = gemItem(st, u, k);
    if (g.kind) it.kind = g.kind;
    if (g.speaker) it.speaker = g.speaker;
    if (g.italic) it.italic = true;
    if (k > 0 && isSceneBreak(startTimes, idxs[k - 1], u)) it.break = true;
    return it;
  });
}

async function polishOne(job, idxs) {
  const { st, order } = job;
  const before = ctxBefore(st, order.fullOrder, order.startTimes, order.fullOrder.indexOf(idxs[0]), 2, { pairs: true });
  const after = ctxAfter(st, order.fullOrder, order.fullOrder.indexOf(idxs[idxs.length - 1]), 2, true);
  const m = await translateBatchGemini(job.g, job.tabId, polishItems(st, idxs, order.startTimes), before, after, job.title, job.glossary, {
    system: GEM_POLISH_SYSTEM, nameCtx: await gemNameCtx(st, job.title), srcField: 'en', temp: 0.15, sl: srcLangOf(st)
  });
  if (st.gen !== job.gen || !m || !m.size) return;
  const updates = [];
  idxs.forEach((u, k) => {
    const next = m.get(k);
    if (next && next !== st.tr[u]) updates.push([u, setLine(st, u, next, false)]);
  });
  if (!updates.length) return;
  job.polished += updates.length;
  sendTrItems(job.tabId, st, job.gen, updates);
  scheduleSaveTab(job.tabId, false);
}

async function polishEpisode(tabId) {
  const g = await getGem();
  refreshGemInfo(g);
  if (!gemUsable(g)) return { ok: false, error: 'Bölüm cilalamak için önce geçerli bir Gemini anahtarı kaydedin' };
  const st = cueState(tabId);
  if (!st || !Array.isArray(st.uniq) || !Array.isArray(st.tr)) return { ok: false, error: 'Cilalanacak aktif bölüm altyazısı yok' };
  if (st.polishing) return { ok: false, error: 'Bölüm cilalama zaten devam ediyor' };
  const order = buildCueOrder(st);
  const targets = order.fullOrder.filter((u) => typeof st.tr[u] === 'string' && st.tr[u].trim());
  if (!targets.length) return { ok: false, error: 'Cilalanacak çevrilmiş satır bulunamadı' };

  const job = { tabId, st, g, gen: st.gen, order, polished: 0, title: await seriesTitle(tabId), glossary: await getEffectiveGlossary(tabId) };
  const batches = polishBatches(st, targets);
  let cursor = 0;
  st.polishing = true;
  log(tabId, 'Gemini bölüm cilalama başladı (' + targets.length + ' satır, ' + batches.length + ' paket)…');
  const worker = async () => {
    while (st.gen === job.gen && !g.bad && g.model && cursor < batches.length) await polishOne(job, batches[cursor++]);
  };
  try {
    await Promise.all(Array.from({ length: POLISH_WORKERS }, worker));
  } finally {
    if (tabs.get(tabId) === st) st.polishing = false;
  }
  if (st.gen !== job.gen) return { ok: false, error: EPISODE_CHANGED };
  scheduleSaveTab(tabId, true);
  if (st.key && st.done === st.total) cacheSet(st.key, cacheableTr(st));
  log(tabId, 'Bölüm cilalandı: ' + job.polished + '/' + targets.length + ' satır iyileştirildi');
  return { ok: true, polished: job.polished, total: targets.length };
}
