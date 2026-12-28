// prefetch.js: sıradaki bölümü önceden çevirme (ayar "prefetchNext", varsayılan kapalı).
// Ayrı bir durum nesnesiyle çalışır: sekmeye mesaj göndermez, oturuma yazmaz, yalnızca önbelleğe yazar.
// Sekme o bölüme geçince accept() yarım işi devralır.
'use strict';

const PREFETCH_SEEN_MS = 3 * 3600 * 1000;
const PREFETCH_MAX_RUNNING = 2;
const PREFETCH_MIN_LINES = 40;
const NEXT_ID_RE = /^[A-Za-z0-9]{6,24}$/;

const prefetching = new Map();   // önbellek anahtarı → ayrık durum
const prefetchSeen = new Map();  // sekme|bölüm → zaman

async function prefetchEnabled() {
  try {
    const r = await chrome.storage.local.get('settings');
    return !!crtrMergeSettings(r.settings).prefetchNext;
  } catch (e) { return false; }
}

// Aynı sekmede aynı bölüm bir kez denenir
function firstTimeFor(tabId, nextId) {
  const now = Date.now();
  for (const [k, t] of prefetchSeen) if (now - t > PREFETCH_SEEN_MS) prefetchSeen.delete(k);
  const key = tabId + '|' + nextId;
  if (prefetchSeen.has(key)) return false;
  prefetchSeen.set(key, now);
  return true;
}

// Ücretsiz katmanda kalan kota izlenen bölümlere saklanır
async function prefetchBlocker() {
  const g = await getGem();
  if (g.paused) return 'Gemini duraklatıldığı için önceden çevrilmedi';
  if (g.quotaSaver) return 'Kota koruma modu açık olduğu için önceden çevrilmedi';
  if (g.dailyOut) return 'Gemini günlük kotası dolduğu için önceden çevrilmedi';
  if (prefetching.size >= PREFETCH_MAX_RUNNING) return 'başka bir önceden çeviri sürüyor, atlandı';
  return '';
}

// Tercih edilen dildeki adaylardan en çok satırlı (eşitlikte "captions")
async function pickNextSubtitle(tabId, cands) {
  const pool = await prefPool(cands);
  const texts = await Promise.all(pool.map((c) => fetchText(c.url, tabId)));
  let best = null;
  pool.forEach((c, k) => {
    const parsed = texts[k] ? parseSubtitle(texts[k]) : null;
    if (!parsed || parsed.uniq.length > MAX_SUB_UNIQ) return;
    if (!best || parsed.rawCount > best.parsed.rawCount ||
      (parsed.rawCount === best.parsed.rawCount && c.kind === 'captions')) best = { c, parsed };
  });
  return best && best.parsed.rawCount >= PREFETCH_MIN_LINES ? best : null;
}

function prefetchSubLang(best) {
  return inferSubLang({}, best.c.url, 'play API ' + best.c.lang) || (looksEnglish(best.parsed.uniq) ? 'en' : '');
}

function prefetchState(tabId, key, engine, best, tr) {
  const p = best.parsed;
  return {
    prefetch: true,
    tabId,
    gen: nextGen(),
    key,
    engine,
    subLang: prefetchSubLang(best),
    uniq: p.uniq,
    kinds: p.kinds || [],
    speakers: p.speakers || [],
    italics: p.italics || [],
    styleColors: p.styleColors || [],
    cues: p.cues,
    rawCount: p.rawCount,
    tr,
    done: countDone(tr),
    total: p.uniq.length,
    status: 'translating',
    pos: 0,
    prioSet: new Set()
  };
}

async function cachedLines(key, n) {
  const cached = await cacheGet(key);
  return Array.isArray(cached) && cached.length === n
    ? cached.map((x) => (typeof x === 'string' && x ? x : null))
    : new Array(n).fill(null);
}

async function prefetchNext(tabId, m) {
  const st = getTab(tabId);
  const nextId = String(m.nextId || '');
  if (!NEXT_ID_RE.test(nextId)) return;
  if (st.status !== 'ready' || !st.total) return;
  if (!(await prefetchEnabled())) return;
  if (!firstTimeFor(tabId, nextId)) return;
  const skip = (why) => {
    st.next = { id: nextId, status: 'skipped', why, at: Date.now() };
    log(tabId, 'Sıradaki bölüm: ' + why);
  };
  const blocker = await prefetchBlocker();
  if (blocker) { skip(blocker); return; }
  const cands = cleanCands(m.subs);
  if (!cands.length) return;
  const best = await pickNextSubtitle(tabId, cands);
  if (!best) { skip('uygun altyazı bulunamadı, önceden çeviri atlandı'); return; }
  const sl = prefetchSubLang(best);
  const { key, engine, resolved } = await episodeKey(tabId, best.parsed, sl);
  if (resolved === 'offline') { skip('cihaz içi model izlerken yavaşlatabileceği için önceden çevrilmedi'); return; }
  if (prefetching.has(key) || st.key === key) return;
  const tr = await cachedLines(key, best.parsed.uniq.length);
  const have = countDone(tr);
  if (have === tr.length) {
    st.next = { id: nextId, status: 'ready', done: have, total: tr.length, at: Date.now() };
    log(tabId, 'Sıradaki bölüm zaten önbellekte');
    return;
  }
  await runPrefetch(tabId, st, nextId, prefetchState(tabId, key, engine, best, tr), best.c.lang);
}

async function runPrefetch(tabId, st, nextId, pst, lang) {
  st.next = { id: nextId, status: 'translating', done: pst.done, total: pst.total, at: Date.now() };
  pst.info = st.next;
  prefetching.set(pst.key, pst);
  log(tabId, 'Sıradaki bölüm önceden çevriliyor (' + lang + ', ' + pst.total + ' cümle)');
  try {
    await translateAll(tabId, pst, pst.gen);
  } catch (e) {
    pst.info.status = 'error';
    log(tabId, 'Sıradaki bölüm: hata: ' + String((e && e.message) || e).slice(0, 80));
  } finally {
    if (pst.gen === -1 && pst.info.status === 'translating') pst.info.status = 'stopped';
    if (prefetching.get(pst.key) === pst) prefetching.delete(pst.key);
  }
}

function stopPrefetch(tabId) {
  for (const [k, p] of prefetching) {
    if (p.tabId === tabId) { p.gen = -1; prefetching.delete(k); }
  }
}
