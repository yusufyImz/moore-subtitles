// pipeline.js: motor seçimi (translateBatch), satır sırası ve bağlam, bölüm çevirisi (translateAll).
'use strict';

const SCENE_GAP_S = 6;
const SCENE_SILENCE_S = 5;  // önceki satır bittikten sonra bu kadar sessizlik: olası sahne değişimi
const SCENE_MARK = '--- [YENİ SAHNE] ---';
const AUTO_GLOSSARY_MIN_LINES = 25;
// Motor başına paket boyu ve eşzamanlı işçi sayısı
const ENGINE_PLAN = {
  gemini: { lines: 40, chars: 4000, workers: 2 },
  offline: { lines: 8, chars: 600, workers: 1 },
  google: { lines: 25, chars: 1800, workers: 4 }
};
const GEM_URGENT_LINES = 12;
const GEM_URGENT_CHARS = 1200;

const missingIdx = (arr) => arr.map((x, i) => (x ? -1 : i)).filter((i) => i >= 0);
const pickAt = (arr, idx) => arr && idx.map((i) => arr[i]);
const countDone = (tr) => tr.filter(Boolean).length;

// Zayıf satır: Gemini bölümünde Google yedeğinden ya da acele (düşünmesiz, denetimsiz) istekten gelen çeviri.
// Ekranda gösterilir ama asıl paket gelince üzerine yazılır ve önbelleğe asıl çeviri gibi yazılmaz.
const isWeak = (st, i) => !!(st.weak && st.weak[i]);
// Satırı yazar ve yazılan metni döndürür. Seride hitap ekleri kapalıysa (st.dropHonor) her yolda
// (paket, öne alma, yeniden çeviri, hafıza) ekler atılır; Google yolu sözlük kuralını bilmez.
function setLine(st, i, t, weak) {
  if (st.dropHonor) t = stripHonorifics(t);
  st.tr[i] = t;
  if (!Array.isArray(st.weak)) st.weak = [];
  st.weak[i] = weak ? 1 : 0;
  return t;
}
// Boş satır her zaman, zayıf satır yalnızca asıl çeviriyle doldurulur
const canFill = (st, i, weak) => !st.tr[i] || (!weak && isWeak(st, i));
// Önbelleğe gidecek satırlar: zayıflar null (bölüm yeniden açılınca asıl motorla çevrilir)
// Seride hitap ekleri kapalıysa çıktıda kalan ekler de atılır (Google yolu sözlük kuralını bilmez).
// Ardından Türkçe ek gelen biçim ("Tanaka-san'a") ünlü uyumu bozulmasın diye olduğu gibi bırakılır.
const HONORIFIC_RE = /(\p{L})-(?:san|kun|chan|sama|senpai|sensei|dono)(?![\p{L}'’-])/giu;
function stripHonorifics(t) { return typeof t === 'string' ? t.replace(HONORIFIC_RE, '$1') : t; }

async function songsHiddenSetting() {
  try { return !!crtrMergeSettings((await chrome.storage.local.get('settings')).settings).hideSongs; } catch (e) { return false; }
}
const isHiddenSong = (st, u) => !!st.songsHidden && !!st.kinds && st.kinds[u] === 'lyric';
// Tamamlanacak satırlar: boşlar ve zayıflar; gizlenen şarkı satırları sayılmaz
function missingLines(st) {
  return Array.isArray(st.tr) ? st.tr.filter((x, i) => (!x || isWeak(st, i)) && !isHiddenSong(st, i)).length : 0;
}

function cacheableTr(st) {
  return st.tr.map((t, i) => (t && !isWeak(st, i) ? t : null));
}

function srcLangOf(st) {
  return normalizeSrcLang(st.subLang) || (looksEnglish(st.uniq) ? 'en' : 'auto');
}

// ---------------- motor seçimi ----------------
// Tek karar noktası: 'gemini' | 'offline' | 'google'. Önbellek anahtarı (episodeKey), bölüm işi
// (prepareJob) ve tek satır işlemleri aynı sonucu kullanır. g null ise Gemini hesaba katılmaz.
function resolveEngine(g, off, sl) {
  if (g && gemUsable(g)) return 'gemini';
  return off && off.mode === 'main' && offUsable(off, sl) ? 'offline' : 'google';
}

// Gemini dışındaki motor ve cihaz içi yedek (Google'ın boş bıraktıklarını doldurur)
function localEngineOpts(off, sl) {
  return {
    engine: resolveEngine(null, off, sl),
    offBackup: !!(off && off.mode === 'backup' && offUsable(off, sl))
  };
}

// opts: { names: Set (episodeNames), tabId, ctx: [{prev, next}], engine, offBackup }
// engine verilmezse (tek satır işlemleri, testler) ayar burada okunur; bölüm işi kendi seçimini verir
async function translateBatch(texts, sl, kinds, termPairs, opts) {
  let o = opts || {};
  // "Right!", "¿Por qué?" gibi kısa satırlar hazır tablodan; kalanlar motora
  const pre = texts.map((t, i) => shortLineTr(t, sl, kinds && kinds[i]));
  if (pre.some(Boolean)) return translateRest(pre, texts, sl, kinds, termPairs, o);
  if (!o.engine) o = Object.assign({}, o, localEngineOpts(await getOffCfg(), sl));
  if (o.engine === 'offline') {
    const res = await translateBatchOffline(texts, kinds, termPairs, o.tabId);
    if (res) {
      const out = await fillWithGoogle(res, texts, sl, kinds, termPairs, o.ctx);
      out.method = 'internetsiz (cihaz içi)';
      return out;
    }
  }
  const res = await translateGoogleProtected(texts, sl, kinds, termPairs, o);
  if (o.names && o.names.size) await rescueNamesInBatch(texts, res, sl, kinds, termPairs, o.names);
  if (o.offBackup) await fillWithOffline(res, texts, kinds, termPairs, o.tabId);
  return res;
}

async function translateRest(pre, texts, sl, kinds, termPairs, o) {
  const rest = missingIdx(pre);
  if (!rest.length) { pre.method = 'hazır tablo'; return pre; }
  const sub = await translateBatch(pickAt(texts, rest), sl, rest.map((i) => kinds && kinds[i]), termPairs,
    Object.assign({}, o, { ctx: pickAt(o.ctx, rest) }));
  rest.forEach((i, k) => { pre[i] = sub ? sub[k] : null; });
  pre.method = (sub && sub.method) || 'hazır tablo';
  return pre;
}

async function fillWithGoogle(res, texts, sl, kinds, termPairs, ctx) {
  const miss = missingIdx(res);
  if (!miss.length) return res;
  const g = await translateBatchGoogle(pickAt(texts, miss), sl, miss.map((i) => kinds && kinds[i]), termPairs, pickAt(ctx, miss));
  miss.forEach((i, k) => { res[i] = g[k]; });
  return res;
}

async function fillWithOffline(res, texts, kinds, termPairs, tabId) {
  const miss = missingIdx(res);
  if (!miss.length) return;
  const o = await translateBatchOffline(pickAt(texts, miss), miss.map((i) => kinds && kinds[i]), termPairs, tabId);
  if (!o) return;
  miss.forEach((i, k) => { if (o[k]) res[i] = o[k]; });
  res.method = (res.method || 'Google') + ' + internetsiz yedek';
}

// Çok kelimeli özel adlar yer tutucuyla gider, İngilizce geri konur; yer tutucu kaybolursa eski yol
async function translateGoogleProtected(texts, sl, kinds, termPairs, o) {
  const phrases = sl === 'en' && o.names && o.names.phrases && o.names.phrases.length ? o.names.phrases : null;
  const prot = phrases ? texts.map((t, i) => protectPhrases(t, kinds && kinds[i], phrases)) : null;
  if (!prot || !prot.some(Boolean)) return translateBatchGoogle(texts, sl, kinds, termPairs, o.ctx);
  const res = await translateBatchGoogle(texts.map((t, i) => (prot[i] ? prot[i].text : t)), sl, kinds, termPairs, o.ctx);
  const back = [];
  prot.forEach((x, i) => {
    if (!x || !res[i]) return;
    const r = restorePhrases(res[i], x.map);
    if (r) res[i] = r; else back.push(i);
  });
  if (back.length) {
    const g = await translateBatchGoogle(pickAt(texts, back), sl, back.map((i) => kinds && kinds[i]), termPairs, pickAt(o.ctx, back));
    back.forEach((i, k) => { res[i] = g[k]; });
  }
  return res;
}

// ---------------- satır sırası ve bağlam ----------------
// uniq dizisi tekil cümlelerdir; ekrandaki sıra her cümlenin ilk görünüş zamanıdır
function buildCueOrder(st) {
  const startTimes = new Array(st.uniq.length).fill(0);
  const ends = new Array(st.uniq.length).fill(0);
  const seen = new Set();
  for (const [s, e, u] of st.cues) {
    if (!seen.has(u)) { seen.add(u); startTimes[u] = s; ends[u] = e; }
    else if (s === startTimes[u] && e > ends[u]) ends[u] = e;
  }
  // isSceneBreak sessizliği önceki satırın ilk görünüşünün bitişinden ölçer (aynı cümle bölümün
  // sonunda yeniden geçerse o geç bitiş araya giren satırları sahne ayracı sanmasın)
  startTimes.ends = ends;
  const fullOrder = st.uniq.map((_, i) => i).sort((a, b) => startTimes[a] - startTimes[b]);
  const posOf = new Map(fullOrder.map((u, p) => [u, p]));
  return { startTimes, fullOrder, posOf };
}

// Sahne ayracı: önceki satır bittikten sonra uzun sessizlik (bitiş bilinmiyorsa başlangıç farkı)
function isSceneBreak(startTimes, prevU, u) {
  const ends = startTimes && startTimes.ends;
  if (ends && ends[prevU] > 0) return startTimes[u] - ends[prevU] >= SCENE_SILENCE_S;
  return startTimes[u] - startTimes[prevU] >= SCENE_GAP_S;
}

// Bağlam öğesi: çevrilmişse {en, tr}, değilse yalın metin (konuşan adı istenirse eklenir)
function ctxItem(st, u, o) {
  if (o.pairs) return { en: st.uniq[u], tr: st.tr[u] || '' };
  const sp = o.speakers && st.speakers ? st.speakers[u] : '';
  if (st.tr[u]) return sp ? { en: st.uniq[u], tr: st.tr[u], speaker: sp } : { en: st.uniq[u], tr: st.tr[u] };
  return sp ? { speaker: sp, en: st.uniq[u] } : st.uniq[u];
}

// Gemini'ye giden önceki satırlar. opt.scenes: sahne ayracı; opt.speakers: konuşan; opt.pairs: {en, tr}
function ctxBefore(st, fullOrder, startTimes, pos, n, opt) {
  const o = opt || {};
  const out = [];
  const from = Math.max(0, pos - n);
  for (let p = from; p < pos; p++) {
    if (o.scenes && p > from && isSceneBreak(startTimes, fullOrder[p - 1], fullOrder[p])) out.push(SCENE_MARK);
    out.push(ctxItem(st, fullOrder[p], o));
  }
  return out;
}

function ctxAfter(st, fullOrder, pos, n, pairs) {
  if (pos < 0) return [];
  return fullOrder.slice(pos + 1, pos + 1 + n).map((u) => (pairs ? { en: st.uniq[u], tr: st.tr[u] || '' } : st.uniq[u]));
}

// Google için kısa satırın önceki/sonraki cümlesi (aynı sahnede, tabela/şarkı değil)
function lineCtx(st, fullOrder, fullPosOf, startTimes, uIdx) {
  const p = fullPosOf.get(uIdx);
  if (p == null) return null;
  const near = (q) => {
    if (q < 0 || q >= fullOrder.length) return '';
    const u = fullOrder[q];
    if (st.kinds && (st.kinds[u] === 'sign' || st.kinds[u] === 'lyric')) return '';
    const gap = Math.abs((startTimes[u] || 0) - (startTimes[uIdx] || 0));
    return gap < SCENE_GAP_S ? String(st.uniq[u] || '') : '';
  };
  return { prev: near(p - 1), next: near(p + 1) };
}

// Gemini satır öğesi
function gemItem(st, uIdx, i) {
  const it = { i, text: st.uniq[uIdx] };
  const kind = st.kinds && st.kinds[uIdx];
  if (kind && kind !== 'line') it.kind = kind;
  if (st.speakers && st.speakers[uIdx]) it.speaker = st.speakers[uIdx];
  if (st.italics && st.italics[uIdx]) it.italic = true;
  return it;
}

// ---------------- paketler ----------------
// pending: ekran sırasında çevrilecek uIdx listesi → [{idx: [uIdx], t0, t1, taken}]
function planBatches(pending, st, startTimes, plan) {
  const batches = makeBatches(pending.map((u) => st.uniq[u]), pending.map((u) => startTimes[u]), plan.lines, plan.chars);
  for (const b of batches) b.idx = b.idx.map((k) => pending[k]);
  return batches;
}

// ---------------- dizi hafızası (şarkı ve tabela) ----------------
const isMemKind = (k) => k === 'lyric' || k === 'sign';
function glossarySigOf(text) {
  let h = 0;
  for (const c of String(text || '')) h = (h * 31 + c.charCodeAt(0)) | 0;
  return (h >>> 0).toString(36);
}
async function fillFromSeriesMem(st, sk, sig) {
  const mem = await getSeriesMem(sk, sig);
  if (!mem) return [];
  const out = [];
  st.uniq.forEach((en, u) => {
    if (st.tr[u] || !isMemKind(st.kinds && st.kinds[u])) return;
    const tr = Object.prototype.hasOwnProperty.call(mem, en) ? mem[en] : null;
    if (typeof tr === 'string' && tr) out.push([u, setLine(st, u, tr, false)]);
  });
  return out;
}
function saveJobSeriesMem(job) {
  const { st } = job;
  if (!job.useGem || !job.seriesKey) return;
  // Bölüm ortasında model değiştiyse (kota) satırlar başka modelin imzasıyla saklanmaz
  if (job.memSig !== 'G:' + job.g.model + '|' + glossarySigOf(job.glossary)) return;
  const pairs = [];
  st.uniq.forEach((en, u) => {
    if (isMemKind(st.kinds && st.kinds[u]) && st.tr[u] && !isWeak(st, u)) pairs.push([en, st.tr[u]]);
  });
  return saveSeriesMem(job.seriesKey, job.memSig, pairs);
}

// ---------------- bölüm çevirisi ----------------
async function prepareJob(tabId, st, gen) {
  const g = await getGem();
  refreshGemInfo(g);
  const useGem = gemUsable(g);
  const glossary = await getEffectiveGlossary(tabId);
  const sl = srcLangOf(st);
  const off = await getOffCfg();
  const engine = resolveEngine(g, off, sl);
  const gemCoolingAll = useGem && !gemHasHealthyModel(g);
  const workerPlan = gemCoolingAll ? 'google' : engine;
  const order = buildCueOrder(st);
  const sTitle = await seriesTitle(tabId);
  const seriesKey = useGem ? extractSeriesKey(sTitle) : '';
  const memSig = useGem ? 'G:' + g.model + '|' + glossarySigOf(glossary) : '';
  st.dropHonor = !(await honorificsKept(extractSeriesKey(sTitle)));
  const memFilled = useGem ? await fillFromSeriesMem(st, seriesKey, memSig) : [];
  // "Şarkı sözlerini gizle" açıkken şarkı satırları çevrilmez (istek azalır); ayar kapanınca tamamlanır
  st.songsHidden = await songsHiddenSetting();
  const pending = order.fullOrder.filter((u) => (!st.tr[u] || (useGem && isWeak(st, u))) && !isHiddenSong(st, u));
  const plan = ENGINE_PLAN[workerPlan] || ENGINE_PLAN[engine];
  return {
    tabId, st, gen, g, useGem, engine, workerPlan, sl, order, glossary,
    // Google/cihaz içi yol iş boyunca aynı kalır (her pakette ayar yeniden okunmaz)
    local: localEngineOpts(off, sl),
    pf: !!st.prefetch,
    title: useGem ? sTitle : '',
    dropHonor: st.dropHonor,
    termPairs: parseGlossaryTermPairs(glossary),
    pending,
    seriesKey, memSig, memFilled,
    batches: planBatches(pending, st, order.startTimes, plan),
    stats: { failed: 0, gemOk: 0, fallback: 0, logged: false },
    calls0: (st.gstat && st.gstat.calls) || 0,
    spells: []
  };
}

const jobStale = (job) => job.st.gen !== job.gen;

function jobLog(job, msg) {
  log(job.tabId, (job.pf ? 'Sıradaki bölüm: ' : '') + msg);
}

function engineLabel(job) {
  if (job.engine === 'gemini') return 'Gemini ' + job.g.model;
  return job.engine === 'offline' ? 'İnternetsiz (cihaz içi)' : 'Google Çeviri';
}

// Gemini girdi: normalde önceki 5 / sonraki 3 satır; yoğunluk/kota korumada 2 / 1 satıra daraltılır
function gemBatchInput(job, b) {
  const { st } = job;
  const { startTimes, fullOrder, posOf } = job.order;
  const items = b.idx.map((uIdx, k) => {
    const p = posOf.get(uIdx);
    const prevIdx = k > 0 ? b.idx[k - 1] : (p > 0 ? fullOrder[p - 1] : null);
    const it = gemItem(st, uIdx, k);
    if (prevIdx != null && isSceneBreak(startTimes, prevIdx, uIdx)) it.break = true;
    return it;
  });
  const firstPos = posOf.get(b.idx[0]) || 0;
  const lastPos = posOf.get(b.idx[b.idx.length - 1]) || 0;
  const compact = !!(job.g.quotaSaver || job.g.busyFallback || !gemHasHealthyModel(job.g));
  const beforeN = compact ? 2 : 5;
  const afterN = compact ? 1 : 3;
  return {
    items,
    before: ctxBefore(st, fullOrder, startTimes, firstPos, beforeN, { scenes: true, speakers: !compact }),
    after: ctxAfter(st, fullOrder, lastPos, afterN)
  };
}

async function gemTranslate(job, items, input, fail) {
  const nameCtx = await gemNameCtx(job.st, job.title);
  return translateBatchGemini(job.g, job.tabId, items, input.before, input.after, job.title, job.glossary, { nameCtx, sl: job.sl, spell: false, fail });
}

// Tüm paket başarısız olduysa (içerik engeli, bozuk/kesik JSON) iki yarı ayrı ayrı sorulur;
// böylece tek sorunlu satır 40 satırı Google'a göndermez. Hız sınırı, kota, zaman aşımı ya da
// anahtar reddinde yapılmaz (bölmek yalnızca istek sayısını ve beklemeyi artırır).
async function gemTranslateSplit(job, input) {
  const items = input.items;
  if (items.length < 4 || job.g.bad || !job.g.model || !gemHasHealthyModel(job.g)) return null;
  gstat(job.tabId, 'splits');
  const half = Math.ceil(items.length / 2);
  const out = new Map();
  for (const part of [items.slice(0, half), items.slice(half)]) {
    const m = await gemTranslate(job, part, input);
    if (jobStale(job)) return null;
    if (m) for (const [k, v] of m) out.set(k, v);
  }
  return out.size ? out : null;
}

// Yazım denetimi arka planda ve toplu: her paketin işaretli satırları birikir, SPELL_FLUSH satıra
// ulaşınca ya da bölüm bitince tek istekte sorulur. Paket başına ayrı istek ücretsiz kotayı hızla
// bitiriyordu. İzlenen konumdaki ilk paket beklemez (ekrandaki satırlar hemen düzelsin).
// Satır bu arada değiştiyse (yeniden çeviri, elle istek) düzeltme atılır.
const SPELL_FLUSH = 25;
const SPELL_MAX = 60; // bir istekte en çok satır

function spellLater(job, b, input, gem, urgent) {
  if (!job.g || job.g.bad || !job.g.model || job.g.quotaSaver || !gemHasHealthyModel(job.g)) return;
  const p = (async () => {
    if (!(await ensureTrLexicon()) || jobStale(job)) return;
    const nameCtx = await gemNameCtx(job.st, job.title);
    const names = nameCtx.names || [];
    // Paket içi numara (k) yerine bölümdeki satır numarası: farklı paketler aynı istekte sorulabilsin
    const lines = spellFlagLines(input.items, gem, 'text', names)
      .map((l) => Object.assign(l, { i: b.idx[l.i], names }))
      .filter((l) => l.i != null);
    if (!Array.isArray(job.spellQ)) job.spellQ = [];
    job.spellQ.push(...lines);
    if (urgent || job.spellQ.length >= SPELL_FLUSH) await flushSpells(job, urgent ? 'once' : '');
  })().catch(() => {});
  if (!Array.isArray(job.spells)) job.spells = [];
  job.spells.push(p);
}

// Kuyruk tek elden boşaltılır: bir istek sürerken gelen satırlar beklemeye alınır, kuyruk SPELL_FLUSH'a
// ulaşınca gönderilir. force 'once': ilk paket (eldeki satırlar hemen, tek istek); 'all': bölüm sonu (hepsi).
// Eskiden aynı anda iki boşaltıcı çalışıp küçük küçük istek atıyordu.
async function flushSpells(job, force) {
  while (job.spellBusy) {
    await job.spellBusy;
    if (!force) return;
  }
  const run = drainSpells(job, force || '');
  job.spellBusy = run;
  try { await run; } finally { if (job.spellBusy === run) job.spellBusy = null; }
}

async function drainSpells(job, force) {
  let first = force === 'once';
  while (Array.isArray(job.spellQ) && job.spellQ.length && !jobStale(job) && !job.g.bad && job.g.model && gemHasHealthyModel(job.g) && (force === 'all' || first || job.spellQ.length >= SPELL_FLUSH)) {
    first = false;
    const lines = job.spellQ.splice(0, SPELL_MAX);
    const names = [...new Set(lines.flatMap((l) => l.names || []))];
    const fixed = await gemSpellAsk(job.g, job.tabId, lines, names, { attempts: 2 });
    if (jobStale(job)) return;
    const { st } = job;
    const items = [];
    const norm = (t) => (job.dropHonor ? stripHonorifics(t) : t);
    const byI = new Map(lines.map((l) => [l.i, l]));
    for (const [idx, t0] of fixed) {
      const l = byI.get(idx);
      if (!l || st.tr[idx] !== norm(l.tr)) continue;
      const t = setLine(st, idx, norm(t0), false);
      if (!Array.isArray(st.fixedIdx)) st.fixedIdx = [];
      if (!st.fixedIdx.includes(idx)) st.fixedIdx.push(idx);
      items.push([idx, t]);
    }
    if (items.length && !job.pf) {
      sendTrItems(job.tabId, st, job.gen, items);
      scheduleSaveTab(job.tabId, false);
    }
  }
}

// Paket içindeki, Gemini'den gelmeyen (ve Google yolunda henüz çevrilmemiş) satırlar
function neededInBatch(job, b, gem) {
  return b.idx.map((_, k) => k).filter((k) => !(gem && gem.get(k)) && (job.useGem || !job.st.tr[b.idx[k]]));
}

function gemMisaligned(input, gem) {
  const items = input.items;
  return alignSuspect(items.map((x) => x.text), items.map((_, k) => (gem.has(k) ? gem.get(k) : null))) >= ALIGN_SUSPECT;
}

// Gemini: bir kez sor; atlanan satırlar (kaç tane olursa olsun) Gemini'ye bir kez daha sorulur,
// ancak ondan sonra kalanlar Google yedeğine gider
async function runGeminiPart(job, b) {
  const input = gemBatchInput(job, b);
  const fail = {};
  let gem = await gemTranslate(job, input.items, input, fail);
  if (jobStale(job)) return { stale: true };
  if (fail.truncated || fail.kind === 'reply') job.shrinkBatch = true;
  if (!gem && fail.kind === 'reply') {
    gem = await gemTranslateSplit(job, input);
    if (jobStale(job)) return { stale: true };
  }
  // Kaymış paket (çeviriler bir satır kaymış, numaralar doğru): yarım yarım bir kez daha sorulur;
  // yine kaymışsa paket Google yedeğine gider. Yanlış satıra yazılmış çeviri, Google çevirisinden kötü.
  if (gem && gemMisaligned(input, gem)) {
    gstat(job.tabId, 'misaligned');
    job.shrinkBatch = true;
    jobLog(job, 'Gemini paketi kaymış görünüyor (çeviriler yanlış satırlarda); ikiye bölünüp yeniden soruluyor');
    gem = await gemTranslateSplit(job, input);
    if (jobStale(job)) return { stale: true };
    if (gem && gemMisaligned(input, gem)) gem = null;
  }
  const need = neededInBatch(job, b, gem);
  if (!gem || !need.length || !job.g.model || job.g.bad || !gemHasHealthyModel(job.g)) return { gem, input };
  gstat(job.tabId, 'missingAsked', need.length);
  const again = await gemTranslate(job, need.map((k) => input.items[k]), input);
  if (jobStale(job)) return { stale: true };
  if (again) for (const [k, v] of again) gem.set(k, v);
  return { gem, input };
}

async function runFallbackChunk(job, chunkIdx) {
  const { st, sl } = job;
  const { startTimes, fullOrder, posOf } = job.order;
  const kinds = st.kinds || [];
  return translateBatch(
    chunkIdx.map((k) => st.uniq[k]),
    sl,
    chunkIdx.map((k) => kinds[k] || 'line'),
    job.termPairs,
    Object.assign({ names: sl === 'en' ? episodeNames(st) : null, tabId: job.tabId, ctx: chunkIdx.map((k) => lineCtx(st, fullOrder, posOf, startTimes, k)) }, job.local)
  );
}

// Gemini paketleri (40 satır / 4000 karakter) Google/cihaz içi yedeğe düşerken motorun kendi
// paket boyutuna bölünür; Google için aynı işçi içinde iki parça paralel gider.
async function runFallbackPart(job, b, need) {
  const { st } = job;
  const { startTimes } = job.order;
  const localEngine = (job.local && job.local.engine) || 'google';
  const plan = ENGINE_PLAN[localEngine] || ENGINE_PLAN.google;
  const texts = need.map((k) => st.uniq[b.idx[k]]);
  const times = need.map((k) => startTimes[b.idx[k]] || 0);
  const chunks = makeBatches(texts, times, plan.lines, plan.chars);
  const out = new Map();
  const conc = localEngine === 'google' && !job.pf ? 2 : 1;
  let cursor = 0;
  const worker = async () => {
    while (cursor < chunks.length && !jobStale(job)) {
      const ch = chunks[cursor++];
      const uIdxs = ch.idx.map((m) => b.idx[need[m]]);
      const res = await runFallbackChunk(job, uIdxs);
      if (!out.method && res && res.method) out.method = res.method;
      ch.idx.forEach((m, n) => out.set(need[m], res[n]));
    }
  };
  await Promise.all(Array.from({ length: Math.min(conc, chunks.length) }, worker));
  return out;
}

function logFirstBatch(job, b, gem, google) {
  if (job.stats.logged) return;
  job.stats.logged = true;
  const t0 = (gem && gem.get(0)) || (google && google.get(0)) || null;
  const method = gem && gem.size ? 'Gemini' : (job.useGem ? 'Google (yedek)' : (google && google.method) || '?');
  jobLog(job, 'Yöntem: ' + method + (t0
    ? ' | Örnek: "' + job.st.uniq[b.idx[0]].slice(0, 45) + '" → "' + t0.slice(0, 55) + '"'
    : ' | İLK PAKET BAŞARISIZ'));
}

// Sonuçları duruma yazar; izlenen bölümde sekmeye gönderir, önceden çeviride yalnızca ilerleme
function applyBatch(job, b, pickTr) {
  const { st } = job;
  const items = [];
  b.idx.forEach((idx, k) => {
    const r = pickTr(k);
    if (r && r.t && job.dropHonor) r.t = stripHonorifics(r.t);
    // Bu arada dolan satır (yeniden çeviri, asıl paket) korunur; zayıf satırın üzerine asıl çeviri yazılır
    if (!canFill(st, idx, r && r.weak)) return;
    if (r && r.t) items.push([idx, setLine(st, idx, r.t, r.weak)]); else if (!st.tr[idx]) job.stats.failed++;
  });
  st.done = countDone(st.tr);
  if (job.pf) {
    if (st.info) st.info.done = st.done;
    return;
  }
  sendTrItems(job.tabId, st, job.gen, items);
  scheduleSaveTab(job.tabId, false);
}

// Bir paketi çevirir; iş eskidiyse false
async function runBatch(job, b, urgent) {
  let gem = null, input = null;
  if (job.useGem && !job.g.bad && job.g.model && gemHasHealthyModel(job.g)) {
    const r = await runGeminiPart(job, b);
    if (r.stale) return false;
    gem = r.gem;
    input = r.input;
  }
  const need = neededInBatch(job, b, gem);
  let google = null;
  if (need.length) {
    google = await runFallbackPart(job, b, need);
    if (jobStale(job)) return false;
  }
  const usedFallback = job.useGem && need.length > 0;
  logFirstBatch(job, b, gem, google);
  applyBatch(job, b, (k) => {
    const a = gem && gem.get(k);
    if (a) { job.stats.gemOk++; return { t: a, weak: false }; }
    const gg = google && google.get(k);
    if (gg && usedFallback) job.stats.fallback++;
    return gg ? { t: gg, weak: usedFallback } : null;
  });
  if (usedFallback) gstat(job.tabId, 'fallbackLines', need.length);
  if (gem && gem.size && input) spellLater(job, b, input, gem, !!urgent);
  return true;
}

// Paket alınırken bu arada çevrilmiş satırlar çıkarılır; boş kalan paket gönderilmez
function openLines(job, b) {
  const idx = b.idx.filter((u) => !job.st.tr[u] || (job.useGem && isWeak(job.st, u)));
  return idx.length === b.idx.length ? b : Object.assign({}, b, { idx });
}

function splitBatchAt(job, taken, b, cut) {
  const restIdx = b.idx.slice(cut);
  const { startTimes } = job.order;
  const ti = job.batches.indexOf(taken);
  job.batches.splice(ti >= 0 ? ti + 1 : job.batches.length, 0, {
    idx: restIdx,
    t0: startTimes[restIdx[0]] || 0,
    t1: startTimes[restIdx[restIdx.length - 1]] || 0,
    taken: false
  });
  return Object.assign({}, b, { idx: b.idx.slice(0, cut) });
}

async function runWorker(job, once) {
  while (!jobStale(job)) {
    const taken = nextBatch(job.batches, job.st.pos || 0);
    if (!taken) return;
    let b = openLines(job, taken);
    if (once && job.engine === 'gemini' && gemHasHealthyModel(job.g) && b.idx.length > GEM_URGENT_LINES) {
      let chars = 0, cut = 0;
      while (cut < b.idx.length && cut < GEM_URGENT_LINES) {
        const len = String(job.st.uniq[b.idx[cut]] || '').length;
        if (cut > 0 && chars + len > GEM_URGENT_CHARS) break;
        chars += len;
        cut++;
      }
      if (cut > 0 && cut < b.idx.length) b = splitBatchAt(job, taken, b, cut);
    } else if (!once && job.shrinkBatch && job.engine === 'gemini' && b.idx.length > 22) {
      b = splitBatchAt(job, taken, b, Math.ceil(b.idx.length / 2));
    }
    if (b.idx.length && !(await runBatch(job, b, once))) return;
    if (once && b.idx.length) return;
  }
}

// Bölüm çevirisini başlatır (beklenmez); iş hata verirse ve bölüm değişmediyse durum "error" olur
function startJob(tabId, st, gen) {
  return translateAll(tabId, st, gen).catch((e) => {
    if (st.gen !== gen) return;
    st.status = 'error';
    log(tabId, 'Çeviri hatası: ' + redactGemKeys((e && e.message) || e).slice(0, 120));
    if (st.prefetch) return;
    sendTab(tabId, { cmd: 'status', gen, status: 'error' });
    scheduleSaveTab(tabId, true);
  });
}

async function translateAll(tabId, st, gen) {
  const job = await prepareJob(tabId, st, gen);
  st.done = countDone(st.tr);
  jobLog(job, 'Çeviri başladı [' + engineLabel(job) + ']' + (job.workerPlan === 'google' ? ' (yedek plan)' : '') + ': ' + job.pending.length + '/' + st.total + ' cümle, ' + job.batches.length + ' paket');
  if (job.memFilled.length) {
    gstat(tabId, 'seriesMemLines', job.memFilled.length);
    jobLog(job, 'Dizi hafızası: ' + job.memFilled.length + ' şarkı/tabela satırı önceki bölümlerden alındı');
    if (!job.pf) sendTrItems(tabId, st, gen, job.memFilled);
  }
  // İlk paket (izlenen konum) tek başına: ilk altyazıyı hızlandırır, sonrakilere Türkçe bağlam olur
  await runWorker(job, true);
  if (jobStale(job)) return;
  // Önceden çeviri izlenen bölümle yarışmasın diye tek işçi
  const planKey = job.workerPlan || job.engine;
  const workers = job.pf ? 1 : (ENGINE_PLAN[planKey] || ENGINE_PLAN[job.engine]).workers;
  await Promise.all(Array.from({ length: workers }, () => runWorker(job, false)));
  if (jobStale(job)) return;
  // Arka plandaki yazım düzeltmeleri bitmeden önbelleğe yazılmaz; kalan işaretli satırlar şimdi sorulur
  await Promise.all(job.spells);
  if (jobStale(job)) return;
  await flushSpells(job, 'all');
  if (jobStale(job)) return;
  await finishJob(job);
}

async function saveJobCache(job) {
  const { st, stats } = job;
  await cacheSet(st.key, cacheableTr(st));
  // Günlük kota bölüm ortasında bittiyse Google/cihaz içi yedeği kendi anahtarıyla da sakla;
  // kota yenilenene kadar bölüm yeniden açıldığında baştan çevrilmesin (Gemini önbelleğine karışmaz).
  if (job.useGem && !job.g.model && !job.g.bad && stats.fallback > 0) {
    const localEngine = (job.local && job.local.engine) || 'google';
    const localKey = localEpisodeKey(st.uniq, job.glossary, job.dropHonor, localEngine);
    if (localKey && localKey !== st.key) {
      await cacheMerge(localKey, st.tr.map((t) => (typeof t === 'string' && t ? t : null)));
    }
  }
}

async function finishJob(job) {
  const { st, tabId, gen, stats } = job;
  const okCount = countDone(st.tr);
  st.done = okCount;
  st.status = okCount === 0 && st.total > 0 ? 'error' : 'ready';
  await saveJobSeriesMem(job);
  // Kota göstergesi: neredeyse baştan Gemini'yle çevrilen bölümün istek sayısı ortalamaya girer
  if (job.useGem && st.total >= 50 && job.pending.length >= st.total * 0.8) usageEpisode(((st.gstat && st.gstat.calls) || 0) - job.calls0);
  if (job.pf) {
    if (st.info) Object.assign(st.info, { status: okCount === st.total ? 'ready' : (okCount ? 'partial' : 'error'), done: okCount });
    jobLog(job, 'Çeviri bitti: ' + okCount + '/' + st.total + (okCount ? ', önbelleğe kaydedildi' : ''));
    if (okCount > 0) await saveJobCache(job);
    return;
  }
  log(tabId, 'Çeviri bitti: ' + okCount + '/' + st.total + (job.useGem ? ' (Gemini ' + stats.gemOk + ', Google yedek ' + stats.fallback + ')' : ''));
  sendTab(tabId, { cmd: 'status', gen, status: st.status, failed: stats.failed });
  scheduleSaveTab(tabId, true);
  // Eksik satır olsa da çevrilenler saklanır; bölüm yeniden açılınca yalnızca eksikler çevrilir
  if (okCount > 0) saveJobCache(job);
  await maybeAutoGlossary(job);
  if (st.refillSongs && st.gen === gen) { st.refillSongs = false; retryMissing(tabId); return; }
  if (job.useGem && stats.fallback > 0 && !job.g.bad && job.g.model) scheduleAutoRefill(tabId, st, gen);
}

// Gemini geçici olarak yanıt vermediği için Google yedeğiyle doldurulan satırlar, bir süre sonra
// kendiliğinden Gemini'ye yeniden sorulur (en çok iki kez). Bu arada bölüm değişirse ya da kullanıcı
// başka bir çeviri başlatırsa yapılmaz.
let AUTO_REFILL_MS = [20000, 60000];
const REFILL_ALARM_PREFIX = 'crtr-refill:';
const REFILL_SESS_PREFIX = 'refill:';
const refillTimers = new Map();

function clearRefillTimer(tabId) {
  const t = refillTimers.get(tabId);
  if (t) { clearTimeout(t); refillTimers.delete(tabId); }
}

function saveRefillState(tabId, rec) {
  if (!hasSessionStorage()) return;
  try {
    const k = REFILL_SESS_PREFIX + tabId;
    if (rec) chrome.storage.session.set({ [k]: rec }).catch(() => {});
    else chrome.storage.session.remove(k).catch(() => {});
  } catch (e) {}
}

function scheduleAutoRefill(tabId, st, gen) {
  // Sayaç bölüme bağlı: başka bölüm açılınca baştan sayılır
  if (st.autoRefillKey !== st.key) { st.autoRefillKey = st.key; st.autoRefills = 0; }
  const n = st.autoRefills || 0;
  if (n >= AUTO_REFILL_MS.length) { saveRefillState(tabId, null); clearRefillTimer(tabId); return; }
  const attempt = n + 1;
  st.autoRefills = attempt;
  const delayMs = AUTO_REFILL_MS[n];
  saveRefillState(tabId, { tabId, gen, attempt, key: st.key, dueAt: Date.now() + delayMs });
  clearRefillTimer(tabId);
  refillTimers.set(tabId, setTimeout(() => { refillTimers.delete(tabId); runAutoRefill(tabId, gen, attempt).catch(() => {}); }, delayMs));
  if (typeof chrome !== 'undefined' && chrome.alarms && typeof chrome.alarms.create === 'function') {
    try { chrome.alarms.create(REFILL_ALARM_PREFIX + tabId, { when: Date.now() + delayMs + 500 }); } catch (e) {}
  }
}

async function runAutoRefill(tabId, gen, expectedAttempt) {
  clearRefillTimer(tabId);
  const st = tabs.get(tabId);
  if (!st || st.gen !== gen || st.status !== 'ready' || st.prefetch) {
    saveRefillState(tabId, null);
    return;
  }
  const attempt = expectedAttempt || st.autoRefills || 1;
  if (st.refillFiredKey === st.key && st.refillFiredGen === gen && (st.refillFiredAttempt || 0) >= attempt) return;
  st.refillFiredKey = st.key;
  st.refillFiredGen = gen;
  st.refillFiredAttempt = attempt;
  saveRefillState(tabId, null);
  if (typeof chrome !== 'undefined' && chrome.alarms && typeof chrome.alarms.clear === 'function') {
    try { chrome.alarms.clear(REFILL_ALARM_PREFIX + tabId); } catch (e) {}
  }
  st.songsHidden = await songsHiddenSetting();
  const missing = missingLines(st);
  if (!missing) return;
  const g = await getGem();
  if (!gemUsable(g)) return;
  // Model hâlâ soğumadaysa erken istek atma; kalan deneme hakkı varsa sonraki zamanı bekle
  if (!gemHasHealthyModel(g)) { scheduleAutoRefill(tabId, st, gen); return; }
  log(tabId, 'Google yedeğiyle çevrilen ' + missing + ' satır Gemini ile yeniden deneniyor');
  gstat(tabId, 'autoRefill');
  await retryMissing(tabId);
}

// Şarkı gizleme kapanınca çevrilmemiş şarkı satırları tamamlanır (çeviri sürüyorsa iş bitince)
function onSongsShown() {
  for (const [tabId, st] of tabs) {
    if (!st || !st.songsHidden || !Array.isArray(st.tr) || st.prefetch) continue;
    st.songsHidden = false;
    const holes = st.tr.some((x, i) => !x && st.kinds && st.kinds[i] === 'lyric');
    if (!holes) continue;
    if (st.status === 'translating') st.refillSongs = true;
    else retryMissing(tabId);
  }
}

// Gemini ile ilk kez izlenen serinin sözlüğü bir kez çıkarılır
async function maybeAutoGlossary(job) {
  const { st, title } = job;
  if (!job.useGem || job.g.bad || !job.g.model || job.g.quotaSaver || !gemHasHealthyModel(job.g) || job.g.autoGlossary === false || !title) return;
  if (!Array.isArray(st.uniq) || st.uniq.length < AUTO_GLOSSARY_MIN_LINES) return;
  const sk = extractSeriesKey(title);
  if (!sk || sk in await getSeriesGlossaries()) return;
  const r = await analyzeSeriesGlossary(job.tabId);
  if (r && r.ok && r.glossary) await rekeyAfterGlossary(job);
}

// Yeni seri sözlüğü önbellek anahtarını değiştirir: biten bölüm yeni anahtarla da saklanır,
// böylece bölüm yeniden açılınca baştan çevrilmez
async function rekeyAfterGlossary(job) {
  const { st, tabId, gen } = job;
  if (st.gen !== gen) return;
  const k = await episodeKey(tabId, { uniq: st.uniq }, srcLangOf(st));
  if (st.gen !== gen || k.key === st.key) return;
  st.key = k.key;
  st.cfgSig = k.cfgSig;
  if (countDone(st.tr) > 0) await cacheSet(k.key, cacheableTr(st));
  scheduleSaveTab(tabId, false);
}

// ---------------- bölüm düzeyinde komutlar ----------------
async function retryMissing(tabId) {
  const st = tabId != null ? tabs.get(tabId) : null;
  if (!st || !Array.isArray(st.tr) || !Array.isArray(st.uniq)) return { ok: false, error: 'Tamamlanacak altyazı yok' };
  // Eksik satırlar ve Gemini bölümünde Google yedeğiyle doldurulmuş satırlar
  st.songsHidden = await songsHiddenSetting();
  const missing = missingLines(st);
  if (!missing) return { ok: true, missing: 0 };
  const gen = nextGen();
  st.gen = gen;
  st.status = 'translating';
  log(tabId, 'Eksik ' + missing + ' satır tamamlanıyor…');
  sendReset(tabId, st);
  startJob(tabId, st, gen);
  return { ok: true, missing };
}

// Ayar değişince bölümü yeniden kabul et (force: önbellek ve yeniden kullanım yok)
async function reTranslate(tabId, force) {
  const st = tabId != null ? tabs.get(tabId) : null;
  if (st && !st.text && st.url) {
    const fetched = await fetchText(st.url, tabId);
    if (fetched) st.text = fetched;
  }
  if (st && st.text) {
    await accept(tabId, st.text, st.url, st.source, !!force, true, st.pageUrl);
  } else if (tabId != null) {
    sendTabVideo(tabId, dbgMessage(getTab(tabId)));
  }
}

if (chrome.storage && chrome.storage.onChanged) {
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'local' || !ch.settings) return;
    const was = !!(ch.settings.oldValue && ch.settings.oldValue.hideSongs);
    const now = !!(ch.settings.newValue && ch.settings.newValue.hideSongs);
    if (was && !now) onSongsShown();
  });
}

if (typeof chrome !== 'undefined' && chrome.alarms && chrome.alarms.onAlarm) {
  chrome.alarms.onAlarm.addListener((alarm) => {
    const name = alarm && String(alarm.name || '');
    if (!name.startsWith(REFILL_ALARM_PREFIX)) return;
    const tabId = Number(name.slice(REFILL_ALARM_PREFIX.length));
    if (!Number.isInteger(tabId)) return;
    ensureReady().then(async () => {
      if (!hasSessionStorage()) return;
      let rec = null;
      try {
        const res = await chrome.storage.session.get(REFILL_SESS_PREFIX + tabId);
        rec = res && res[REFILL_SESS_PREFIX + tabId];
      } catch (e) {}
      if (!rec) return;
      const st = tabs.get(tabId);
      if (st && st.gen === rec.gen) {
        st.autoRefillKey = rec.key || st.key;
        st.autoRefills = Number(rec.attempt) || 1;
      }
      await runAutoRefill(tabId, rec.gen, rec.attempt);
    }).catch(() => {});
  });
}
