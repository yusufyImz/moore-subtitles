// capture.js: sayfadan gelen yakalamalar (ağdan altyazı, adres, play API listeleri),
// aday seçimi, tercih edilen kaynak dil ve kaynak değiştirme.
'use strict';

const RECENT_URL_MS = 20000;
const JSON_FALLBACK_DELAY = 3500;   // doğrudan yakalama gelmezse play API adayına geçmeden önce
const POOL_MAX = 4;
const ALT_POOL_MAX = 2;
const FULL_SUB_MIN = 80;             // bundan az satırlı seçim yalnızca tabela/şarkı sayılır
const KEEP_LANG_RATIO = 0.8;

// ---- dil ----
function normalizeSrcLang(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'auto') return '';
  const base = s.split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(base) ? base : '';
}

const LANG_IN_TEXT_RE = /\b(en-US|en-GB|en|ja-JP|ja|es-LA|es-ES|es|pt-BR|pt-PT|pt|fr-FR|fr|de-DE|de|it-IT|ar-ME|ru-RU)\b/i;

function inferSubLang(st, url, source) {
  const hit = (st.cands || []).find((c) => c.url === url);
  if (hit && hit.lang) return hit.lang;
  const m = LANG_IN_TEXT_RE.exec(String(source || '') + ' ' + String(url || ''));
  return m ? m[1] : '';
}

async function setPrefLang(tabId, lang) {
  const clean = String(lang || 'auto').trim().slice(0, PREF_LANG_MAX) || 'auto';
  try { await updateLocal('prefLang', () => clean); } catch (e) { return { ok: false, error: errText(e) }; }
  if (tabId != null) {
    log(tabId, 'Tercih edilen kaynak dil: ' + (clean === 'auto' ? 'Otomatik (İngilizce önce)' : clean));
    const st = tabs.get(tabId);
    if (st && Array.isArray(st.cands) && st.cands.length) await pickBestCandidate(tabId, true);
  }
  return { ok: true, prefLang: clean };
}

// ---- son görülen adresler (aynı adres 20 sn içinde iki kez indirilmez) ----
function seenRecently(st, url) {
  const now = Date.now();
  for (const [u, t] of st.recentUrls) if (now - t > RECENT_URL_MS) st.recentUrls.delete(u);
  return st.recentUrls.has(url);
}
function markUrl(st, url) { if (url) st.recentUrls.set(url, Date.now()); }

function candKeyOf(x) { return (x.kind || '') + ':' + x.lang + ':' + candPath(x.url); }
function candSig(list) { return list.map(candKeyOf).sort().join('|'); }

function toCand(x, alt) {
  const c = { label: (alt ? 'orijinal ' : '') + (x.kind || 'sub') + ' ' + x.lang, url: x.url, lang: x.lang, kind: x.kind, count: null };
  if (alt) c.alt = true;
  return c;
}

// ---- yakalama ----
const CAPTURE_HANDLERS = {
  ass: captureText,
  url: captureUrl,
  altjson: captureAltJson,
  nextjson: (tabId, st, m) => {
    prefetchNext(tabId, m).catch((e) => log(tabId, 'Sıradaki bölüm: hata: ' + e.message));
  },
  json: captureJson,
  meta: (tabId, st, m) => { noteSeriesMeta(tabId, m.id, m.series); }
};

const CAPTURE_VALID = {
  ass: (m) => typeof m.text === 'string',
  url: (m) => !!m.url,
  altjson: (m) => Array.isArray(m.subs),
  nextjson: (m) => Array.isArray(m.subs),
  json: (m) => Array.isArray(m.subs),
  meta: (m) => typeof m.id === 'string' && /^[A-Z0-9]{5,24}$/.test(m.id) && typeof m.series === 'string' && !!m.series.trim()
};

async function handleCapture(tabId, m, pageUrl) {
  const st = getTab(tabId);
  if (pageUrl && st.pageUrl && st.pageUrl !== pageUrl) {
    clearPending(tabId);
    st.pageUrl = pageUrl;
    st.pos = 0;
    st.lastDirectAt = 0;
    st.manualSource = false;
    st.candSig = '';
    st.cands = [];
    st.epAt = Date.now();
  }
  const type = m && Object.prototype.hasOwnProperty.call(CAPTURE_HANDLERS, m.type) ? m.type : null;
  if (!type || !CAPTURE_VALID[type](m)) return;
  await CAPTURE_HANDLERS[type](tabId, st, m, pageUrl);
}

async function acceptDirect(tabId, st, text, url, pageUrl) {
  if (await accept(tabId, text, url, 'doğrudan', false, false, pageUrl)) st.lastDirectAt = Date.now();
}

// Sayfanın ağdan okuduğu altyazı metni
async function captureText(tabId, st, m, pageUrl) {
  if (m.url && !safeSubUrl(m.url)) return;
  if (m.text.length > MAX_SUB_TEXT) { log(tabId, 'Çok büyük altyazı atlandı'); return; }
  markUrl(st, m.url);
  log(tabId, 'Ağdan altyazı yakalandı: ' + shortUrl(m.url || 'worker'));
  await acceptDirect(tabId, st, m.text, m.url, pageUrl);
}

// Sayfanın istediği altyazı adresi: arka plan kendisi indirir
async function captureUrl(tabId, st, m, pageUrl) {
  if (!safeSubUrl(m.url) || seenRecently(st, m.url)) return;
  markUrl(st, m.url);
  log(tabId, 'Altyazı URL\'si görüldü (' + (m.from || '?') + '): ' + shortUrl(m.url));
  const text = await fetchText(m.url, tabId);
  if (!text) { log(tabId, 'İndirilemedi: ' + shortUrl(m.url)); return; }
  await acceptDirect(tabId, st, text, m.url, pageUrl);
}

// Dublajlı bölüm: dublajın kendi adayları + orijinal sürümün altyazıları
async function captureAltJson(tabId, st, m, pageUrl) {
  const dub = cleanCands(m.dubSubs);
  const alt = cleanCands(m.subs);
  if (!alt.length) return;
  const dubSig = candSig(dub);
  const altKeys = alt.map(candKeyOf);
  const haveAlt = (st.cands || []).filter((c) => c.alt);
  if (st.candSig === dubSig && haveAlt.length === altKeys.length && haveAlt.every((c) => altKeys.includes(candKeyOf(c)))) return;
  st.candSig = dubSig;
  st.cands = dub.map((x) => toCand(x, false)).concat(alt.map((x) => toCand(x, true)));
  st.dubAudio = String(m.audio || '').slice(0, 12);
  if (!dub.length || !st.epAt) { st.epAt = Date.now(); st.pos = 0; }
  if (pageUrl) st.pageUrl = pageUrl;
  log(tabId, 'Dublaj (' + (st.dubAudio || '?') + '): orijinal sürümden (' + (m.origAudio || '?') + ') ' + alt.length + ' altyazı adayı eklendi');
  clearPending(tabId);
  pickBestCandidate(tabId).catch((e) => log(tabId, 'Hata: ' + e.message));
  scheduleSaveTab(tabId, false);
}

// Aynı aday listesi yeni imzalı adreslerle geldiyse yalnızca adresleri tazele
function refreshCandUrls(tabId, st, fresh) {
  if (!Array.isArray(st.cands)) return;
  const byKey = new Map(fresh.map((x) => [candKeyOf(x), x.url]));
  for (const c of st.cands) {
    const nextUrl = byKey.get(candKeyOf(c));
    if (!nextUrl || nextUrl === c.url) continue;
    if (st.url === c.url) st.url = nextUrl;
    c.url = nextUrl;
  }
  scheduleSaveTab(tabId, false);
}

// Play API aday listesi: doğrudan yakalama kısa sürede gelmezse en iyi aday seçilir
async function captureJson(tabId, st, m, pageUrl) {
  const fresh = cleanCands(m.subs);
  if (!fresh.length) return;
  const sig = candSig(fresh);
  if (st.candSig === sig) { refreshCandUrls(tabId, st, fresh); return; }
  const prevPage = st.pageUrl;
  st.candSig = sig;
  st.cands = fresh.map((x) => toCand(x, false));
  st.epAt = Date.now();
  st.pos = 0;
  if (pageUrl) st.pageUrl = pageUrl;
  log(tabId, 'Play API: ' + st.cands.length + ' aday altyazı (' + st.cands.map((c) => c.label).join(', ') + ')');
  // Kullanıcı kaynağı elle seçtiyse aynı sayfada değiştirme
  if (st.manualSource && prevPage && pageUrl && prevPage === pageUrl) { scheduleSaveTab(tabId, false); return; }
  clearPending(tabId);
  tabTimers.pending.set(tabId, setTimeout(() => {
    tabTimers.pending.delete(tabId);
    pickBestCandidate(tabId).catch((e) => log(tabId, 'Hata: ' + e.message));
  }, JSON_FALLBACK_DELAY));
  scheduleSaveTab(tabId, false);
}

// ---- aday seçimi ----
function langPool(cands, pref) {
  if (!pref || pref === 'auto') return [];
  const p = pref.toLowerCase();
  const exact = cands.filter((c) => String(c.lang || '').toLowerCase() === p);
  if (exact.length) return exact;
  const base = normalizeSrcLang(p);
  return base ? cands.filter((c) => normalizeSrcLang(c.lang) === base) : [];
}

// Tercih edilen dil, yoksa en-US, yoksa İngilizce, yoksa ilk üç aday (en fazla 4)
async function prefPool(cands) {
  let pool = langPool(cands, await getPrefLang());
  if (!pool.length) pool = cands.filter((c) => /^en-US$/i.test(c.lang));
  if (!pool.length) pool = cands.filter((c) => /^en/i.test(c.lang));
  if (!pool.length) pool = cands.slice(0, 3);
  return pool.slice(0, POOL_MAX);
}

// Adayları aynı anda indirir, satır sayısını (count) ve metni adaya yazar
async function measureCands(list, tabId) {
  const texts = await Promise.all(list.map((c) => (c.text ? Promise.resolve(c.text) : fetchText(c.url, tabId))));
  list.forEach((c, k) => {
    const parsed = texts[k] ? parseSubtitle(texts[k]) : null;
    c.count = parsed ? parsed.rawCount : 0;
    c.text = parsed ? texts[k] : null;
  });
}

// En çok satırlı; eşitlikte "captions"
function bestOf(list, preferCaptions) {
  let best = null;
  for (const c of list) {
    if (!c.text) continue;
    if (!best || c.count > best.count || (preferCaptions && c.count === best.count && c.kind === 'captions')) best = c;
  }
  return best;
}

// Seçilen dilde yalnızca tabela/şarkı altyazısı varsa (dublaj) orijinal sürümün tam altyazısına bak
async function considerAltCands(tabId, cands, pool, best) {
  const altRest = cands.filter((c) => c.alt && !pool.includes(c));
  if (!altRest.length || (best && best.count >= FULL_SUB_MIN)) return best;
  const usFirst = altRest.filter((c) => /^en-US$/i.test(c.lang))
    .concat(altRest.filter((c) => /^en/i.test(c.lang) && !/^en-US$/i.test(c.lang))).slice(0, ALT_POOL_MAX);
  const list = usFirst.length ? usFirst : altRest.slice(0, ALT_POOL_MAX);
  await measureCands(list, tabId);
  pool.push(...list);
  const altBest = bestOf(list, false);
  return altBest && (!best || altBest.count > best.count) ? altBest : best;
}

// Aynı bölümde yayın değişince kaynak dili koru (iki çeşit arasında gidip gelmesin)
function keepSameLang(tabId, st, pool, best) {
  if (!st.subLang || !st.srcPage || st.srcPage !== st.pageUrl) return best;
  const cur = String(st.subLang).toLowerCase();
  const same = pool.filter((c) => c.count && String(c.lang || '').toLowerCase() === cur && (!st.srcKind || c.kind === st.srcKind))
    .sort((a, b) => b.count - a.count)[0];
  if (!same || same === best || same.count < best.count * KEEP_LANG_RATIO) return best;
  log(tabId, 'Aynı bölüm: kaynak ' + same.label + ' olarak korunuyor');
  return same;
}

// Her beklemeden sonra aday listesi değişmiş mi (yeni bölüm/yayın geldi) diye bakılır
async function pickBestCandidate(tabId, force) {
  const st = getTab(tabId);
  const sig = st.candSig;
  const moved = () => st.candSig !== sig;
  const cands = st.cands || [];
  const pool = await prefPool(cands);
  if (moved()) return;
  await measureCands(pool, tabId);
  if (moved()) return;
  let best = await considerAltCands(tabId, cands, pool, bestOf(pool, true));
  if (moved()) return;
  log(tabId, 'Aday satır sayıları: ' + pool.map((c) => c.label + '=' + c.count).join(', '));
  if (!best) { log(tabId, 'Hiçbir aday ayrıştırılamadı'); return; }
  if (!force) best = keepSameLang(tabId, st, pool, best);
  if (!force && st.lastDirectAt > st.epAt && (st.rawCount || 0) > best.count) {
    log(tabId, 'Doğrudan yakalanan dosya daha büyük, o kullanılıyor');
    return;
  }
  markUrl(st, best.url);
  await accept(tabId, best.text, best.url, 'play API ' + best.label, false, true, st.pageUrl);
}

// Şu anki kaynağın listedeki yeri: adres, yol, sonra kaynak adı
function currentCandIndex(st, list) {
  let i = list.findIndex((c) => c.url === st.url);
  if (i < 0 && st.url) {
    const curPath = candPath(st.url);
    if (curPath) i = list.findIndex((c) => candPath(c.url) === curPath);
  }
  if (i < 0 && st.source) i = list.findIndex((c) => st.source === 'play API ' + c.label || st.source === 'elle: ' + c.label);
  return i;
}

async function cycleSource(tabId) {
  clearPending(tabId);
  const st = getTab(tabId);
  const list = (st.cands || []).filter((c) => c.url);
  if (!list.length) { log(tabId, 'Değiştirilecek aday yok (play API yakalanmadı)'); return; }
  const c = list[(currentCandIndex(st, list) + 1) % list.length];
  const sig = st.candSig;
  const text = c.text || await fetchText(c.url, tabId);
  if (st.candSig !== sig) return; // bu arada yeni aday listesi geldi
  if (!text) { log(tabId, 'İndirilemedi: ' + c.label); return; }
  const parsed = parseSubtitle(text);
  c.count = parsed ? parsed.rawCount : 0;
  log(tabId, 'Kaynak değiştirildi → ' + c.label + ' (' + c.count + ' satır)');
  await accept(tabId, text, c.url, 'elle: ' + c.label, false, true, st.pageUrl);
}
