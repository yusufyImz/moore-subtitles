// episode.js: altyazıyı kabul etme. Önbellek anahtarı, küçük dosya koruması, önbellekten/önceden
// çeviriden/aynı bölümün önceki yayınından devralma ve çevirinin başlatılması.
'use strict';

// Çeviri çıktısını değiştiren her değişiklikte artırılır (istem, son işleme, motor seçimi)
const CACHE_PREFIX = 'v18|';
const REUSE_MAX_AGE_MS = 3 * 3600 * 1000;      // aynı sayfada yeni yayın: önceki satırlar bu süre geçerli
const SAME_EPISODE_MS = 30 * 60 * 1000;
const SMALL_FILE_RATIO = 0.5;                  // aynı bölümde yarıdan küçük dosya (tabela/şarkı) atlanır

// Önbellek anahtarı: motor, düşünme ayarı, hedef dil, sözlük imzası ve satırlar.
// cfgSig satırlar dışındaki her şeydir; aynı cfgSig ile çevrilmiş satır yeniden kullanılabilir.
// Motor resolveEngine ile seçilir (çeviriyi yapan motorla aynı); etiketler eski anahtarlarla uyumludur.
// sl verilmezse satırlardan tahmin edilir (İngilizce ya da 'auto').
const ENGINE_KEY_LABEL = { offline: 'off', google: 'web' };

async function episodeKey(tabId, parsed, sl) {
  const g = await getGem();
  refreshGemInfo(g);
  const glossary = await getEffectiveGlossary(tabId);
  const off = await getOffCfg();
  const src = normalizeSrcLang(sl) || (looksEnglish(parsed.uniq) ? 'en' : 'auto');
  const resolved = resolveEngine(g, off, src);
  const engine = resolved === 'gemini' ? 'G2:' + g.model : ENGINE_KEY_LABEL[resolved];
  // Hitap ayarı her motorda anahtara girer: Google/cihaz içi yolda sözlük imzası onu görmez
  const dropHonor = !(await honorificsKept(await seriesKeyOf(tabId)));
  const cfgSig = CACHE_PREFIX + engine + thinkSig(engine, g) + '|' + TL + '|' + glossarySig(engine, glossary) + (dropHonor ? '|H0' : '');
  const key = hashStr(cfgSig + '\n' + parsed.uniq.join('\n'));
  const altKeys = altEpisodeKeys(parsed.uniq, g, off, glossary, dropHonor, resolved, key);
  return { key, engine, cfgSig, resolved, dropHonor, altKeys };
}

// Gemini günlük kotası bölüm ortasında biterse Google/cihaz içi yedeği kendi anahtarıyla saklanır
function localEpisodeKey(uniq, glossary, dropHonor, localEngine) {
  const engine = ENGINE_KEY_LABEL[localEngine] || ENGINE_KEY_LABEL.google;
  const cfgSig = CACHE_PREFIX + engine + '|' + TL + '|' + glossarySig(engine, glossary) + (dropHonor ? '|H0' : '');
  return hashStr(cfgSig + '\n' + uniq.join('\n'));
}

// Başka Gemini modellerinden veya Google/cihaz içi yedekten yeniden kullanılabilecek önbellek anahtarları
function altEpisodeKeys(uniq, g, off, glossary, dropHonor, resolved, primaryKey) {
  const out = [];
  const seen = new Set(primaryKey ? [primaryKey] : []);
  const textTail = '\n' + uniq.join('\n');
  for (const m of (Array.isArray(g && g.models) ? g.models : [])) {
    if (!m) continue;
    const eng = 'G2:' + m;
    const sig = CACHE_PREFIX + eng + thinkSig(eng, g) + '|' + TL + '|' + glossarySig(eng, glossary) + (dropHonor ? '|H0' : '');
    const k = hashStr(sig + textTail);
    if (!seen.has(k)) { seen.add(k); out.push({ key: k, weak: false }); }
  }
  for (const le of ['google', off && off.model ? 'offline' : ''].filter(Boolean)) {
    const k = localEpisodeKey(uniq, glossary, dropHonor, le);
    if (k && !seen.has(k)) { seen.add(k); out.push({ key: k, weak: resolved === 'gemini' }); }
  }
  return out;
}

function thinkSig(engine, g) {
  if (engine === 'web' || engine === 'off') return '';
  return g.think === false ? '|T0' : '|T1';
}

// Google/cihaz içi motor yalnızca terim çiftlerini kullanır; Gemini tüm sözlüğü
function glossarySig(engine, glossary) {
  if (engine !== 'web' && engine !== 'off') return glossary ? hashStr(glossary) : '';
  const pairs = glossary ? parseGlossaryTermPairs(glossary) : [];
  return pairs.length ? hashStr(pairs.map((p) => p.src + '=' + p.dst).join('\n')) : '';
}

function srcKindOf(st, url) {
  const hit = (st.cands || []).find((c) => c.url === url);
  return hit ? String(hit.kind || '') : '';
}

// Aynı sayfada, aynı ayarlarla zaten çevrilmiş satırlar: İngilizce → Türkçe
function reusableLines(st, cfgSig, pageUrl) {
  if (!cfgSig || st.cfgSig !== cfgSig || !Array.isArray(st.uniq) || !Array.isArray(st.tr)) return null;
  if (!pageUrl || !st.srcPage || st.srcPage !== pageUrl) return null;
  if (!st.acceptedAt || Date.now() - st.acceptedAt > REUSE_MAX_AGE_MS) return null;
  const m = new Map();
  st.uniq.forEach((u, i) => {
    const t = st.tr[i];
    // Zayıf (Google yedeği/acele) satır zayıf olarak taşınır; asıl motorla yeniden çevrilir
    if (typeof t === 'string' && t) m.set(u, { t, weak: !!(st.weak && st.weak[i]) });
  });
  return m.size ? m : null;
}

function parseForAccept(tabId, text, url) {
  if (typeof text !== 'string' || text.length > MAX_SUB_TEXT) { log(tabId, 'Çok büyük altyazı atlandı'); return null; }
  const parsed = parseSubtitle(text);
  if (!parsed) { log(tabId, 'Ayrıştırılamadı (ASS/SRT/VTT değil veya boş): ' + shortUrl(url || '')); return null; }
  if (parsed.uniq.length > MAX_SUB_UNIQ) {
    log(tabId, 'Çok fazla satır (' + parsed.uniq.length + '), dosya atlandı: ' + shortUrl(url || ''));
    return null;
  }
  return parsed;
}

// Aynı bölümde çok daha az satırlı dosya (ör. yalnızca tabela) asıl altyazının yerini almasın
function isSmallerCopy(st, parsed, pageUrl) {
  const samePage = !pageUrl || !st.pageUrl || st.pageUrl === pageUrl;
  const sameEpisode = samePage && st.acceptedAt && st.acceptedAt >= (st.epAt || 0) && Date.now() - st.acceptedAt < SAME_EPISODE_MS;
  return !!(sameEpisode && st.rawCount && parsed.rawCount < st.rawCount * SMALL_FILE_RATIO);
}

function startEpisode(st, a) {
  const { parsed } = a;
  const sync = a.sync || { source: 'settings', delay: null, seriesKey: '', episodeId: '' };
  Object.assign(st, {
    gen: a.gen,
    key: a.key,
    cfgSig: a.cfgSig,
    url: a.url,
    pageUrl: a.pageUrl || st.pageUrl || '',
    srcPage: a.pageUrl || st.pageUrl || '',
    srcKind: srcKindOf(st, a.url),
    text: a.text,
    source: a.source,
    manualSource: /^elle:/.test(String(a.source || '')),
    engine: a.engine,
    subLang: inferSubLang(st, a.url, a.source) || (looksEnglish(parsed.uniq) ? 'en' : ''),
    acceptedAt: Date.now(),
    uniq: parsed.uniq,
    kinds: parsed.kinds || [],
    styles: Array.isArray(parsed.styles) ? parsed.styles : [],
    speakers: parsed.speakers || [],
    italics: parsed.italics || [],
    styleColors: parsed.styleColors || [],
    cues: parsed.cues,
    rawCount: parsed.rawCount,
    tr: new Array(parsed.uniq.length).fill(null),
    weak: [],
    fixedIdx: [],
    dropHonor: !!a.dropHonor,
    done: 0,
    total: parsed.uniq.length,
    status: 'translating',
    syncDelay: sync.source === 'settings' ? null : sync.delay,
    syncSeriesKey: sync.seriesKey,
    syncEpisodeId: sync.episodeId,
    prioSet: new Set(),
    next: null
  });
}

function markIfComplete(st) {
  st.done = countDone(st.tr);
  if (st.done !== st.total) return false;
  // Gemini bölümünde zayıf (Google yedeği/acele) satır varsa iş başlar ve onları asıl çeviriyle değiştirir
  if (/^G/.test(String(st.engine || '')) && Array.isArray(st.weak) && st.weak.some(Boolean)) {
    cacheSet(st.key, cacheableTr(st));
    return false;
  }
  st.status = 'ready';
  cacheSet(st.key, cacheableTr(st));
  return true;
}

// Bu bölüm önceden çevriliyorsa yarım işi devral
function takeOverPrefetch(tabId, st) {
  const pf = prefetching.get(st.key);
  if (!pf) return;
  pf.gen = -1;
  prefetching.delete(st.key);
  if (!Array.isArray(pf.tr) || pf.tr.length !== st.total) return;
  st.tr = pf.tr.slice();
  st.weak = Array.isArray(pf.weak) ? pf.weak.slice() : [];
  st.done = countDone(st.tr);
  log(tabId, 'Önceden çeviri devralındı (' + st.done + '/' + st.total + ')');
  markIfComplete(st);
}

// Önbellek (tam ya da kısmi + alternatif Gemini/Google yedekleri). Bölüm değiştiyse false
async function loadFromCache(tabId, st, gen, altKeys) {
  const cached = await cacheGet(st.key);
  if (st.gen !== gen) return false;
  let strongLoaded = 0;
  if (Array.isArray(cached) && cached.length === st.total) {
    cached.forEach((x, i) => {
      if (typeof x === 'string' && x && (!st.tr[i] || (st.weak && st.weak[i]))) {
        setLine(st, i, x, false);
        strongLoaded++;
      }
    });
  }
  let crossGem = 0;
  let fallbackLoaded = 0;
  if (countDone(st.tr) < st.total && Array.isArray(altKeys)) {
    for (const alt of altKeys) {
      if (!alt || !alt.key || alt.key === st.key) continue;
      const hit = await cacheGet(alt.key);
      if (st.gen !== gen) return false;
      if (!Array.isArray(hit) || hit.length !== st.total) continue;
      for (let i = 0; i < st.total; i++) {
        if (!st.tr[i] && typeof hit[i] === 'string' && hit[i]) {
          setLine(st, i, hit[i], !!alt.weak);
          if (alt.weak) fallbackLoaded++;
          else crossGem++;
        }
      }
      if (countDone(st.tr) === st.total) break;
    }
  }
  st.done = countDone(st.tr);
  if (st.done > 0) {
    const hasWeak = Array.isArray(st.weak) && st.weak.some(Boolean);
    if (st.done === st.total && !hasWeak) {
      st.status = 'ready';
      log(tabId, crossGem ? 'Önbellekten yüklendi (' + crossGem + ' satır başka Gemini modelinden)' : 'Önbellekten yüklendi');
    } else if (fallbackLoaded && !strongLoaded && !crossGem) {
      log(tabId, 'Önceki yedek çeviriden yüklendi (' + fallbackLoaded + '/' + st.total + '), Gemini ile yenilenecek');
    } else {
      log(tabId, 'Önbellekten yüklendi (' + st.done + '/' + st.total + '), eksikler tamamlanıyor');
    }
  }
  return true;
}

// Aynı bölümün yeni yayını: önceki çeviriden aynı satırları al
function applyReuse(tabId, st, reuse) {
  let reused = 0;
  st.uniq.forEach((u, i) => {
    if (st.tr[i]) return;
    const r = reuse.get(u);
    if (r && r.t) { setLine(st, i, r.t, r.weak); reused++; }
  });
  if (!reused) return;
  st.done = countDone(st.tr);
  log(tabId, 'Aynı bölümün yeni yayını: ' + reused + ' satır önceki çeviriden alındı, ' + (st.total - st.done) + ' satır çevrilecek');
  markIfComplete(st);
}

// Aynı sekmenin kabulleri sırayla işlenir: üst üste gelen iki dosyada küçük dosya koruması
// (tabela dosyası diyalog dosyasının yerine geçmesin) bir öncekinin sonucunu görür
const acceptChains = new Map();
function accept(tabId, ...rest) {
  const prev = acceptChains.get(tabId) || Promise.resolve();
  const run = prev.catch(() => {}).then(() => acceptNow(tabId, ...rest));
  acceptChains.set(tabId, run);
  const clear = () => { if (acceptChains.get(tabId) === run) acceptChains.delete(tabId); };
  run.then(clear, clear);
  return run;
}

// force: önbellek ve yeniden kullanım yok; override: küçük dosya koruması yok
async function acceptNow(tabId, text, url, source, force, override, pageUrl) {
  const st = getTab(tabId);
  const parsed = parseForAccept(tabId, text, url);
  if (!parsed) return false;
  const { key, engine, cfgSig, dropHonor, altKeys } = await episodeKey(tabId, parsed, inferSubLang(st, url, source));
  if (tabs.get(tabId) !== st) return false; // sekme bu arada kapandı
  if (!force && st.key === key) {
    if (url) st.url = url;
    // Aynı altyazı başka izleme sayfasında (altyazılı/dublajlı sürüm): sayfa güncellenir, yoksa
    // içerik betiği bölümü eski sayfaya ait sanıp hiçbir satırı göstermez
    if (pageUrl && pageUrl !== st.srcPage) {
      const sync = await effectiveEpisodeSync(tabId, pageUrl);
      if (tabs.get(tabId) !== st) return false;
      st.pageUrl = pageUrl;
      st.srcPage = pageUrl;
      st.syncDelay = sync.source === 'settings' ? null : sync.delay;
      st.syncSeriesKey = sync.seriesKey;
      st.syncEpisodeId = sync.episodeId;
      sendReset(tabId, st);
      scheduleSaveTab(tabId, true);
    }
    return true;
  }
  if (!override && isSmallerCopy(st, parsed, pageUrl)) {
    log(tabId, 'Küçük dosya atlandı (' + parsed.rawCount + ' < ' + st.rawCount + '): ' + shortUrl(url || ''));
    return false;
  }
  const reuse = force ? null : reusableLines(st, cfgSig, pageUrl);
  const sync = await effectiveEpisodeSync(tabId, pageUrl || st.pageUrl);
  if (tabs.get(tabId) !== st) return false;
  // Yarım kalan bölümün çevrilmiş satırları kaybolmasın: döndüğünde yalnızca eksikler çevrilir
  if (st.key && st.key !== key && st.status === 'translating' && Array.isArray(st.tr) && countDone(st.tr) > 0) cacheMerge(st.key, cacheableTr(st));
  const gen = nextGen();
  startEpisode(st, { gen, key, cfgSig, url, pageUrl, text, source, engine, parsed, dropHonor, sync });
  log(tabId, 'Kullanılıyor: ' + source + ' — ' + parsed.rawCount + ' satır → ' + parsed.uniq.length + ' cümle');
  takeOverPrefetch(tabId, st);
  if (!force && st.status !== 'ready' && !(await loadFromCache(tabId, st, gen, altKeys))) return true;
  if (reuse && st.status !== 'ready') applyReuse(tabId, st, reuse);
  sendReset(tabId, st);
  scheduleSaveTab(tabId, true);
  if (st.status !== 'ready') startJob(tabId, st, gen);
  return true;
}
