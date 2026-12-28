// gemini-series.js: seri bilgisi. Karakter isimleri (bölümden bölüme tutarlılık) ve
// Gemini ile seri sözlüğü çıkarma.
'use strict';

const SERIES_NAMES_MAX = 40;
const SERIES_NAMES_SERIES_MAX = 60;
const NAME_OK_RE = /^[A-Z][A-Za-z'’-]{1,23}$/;
const GLOSSARY_SAMPLE_LINES = 70;
const GLOSSARY_RULES_MAX = 12;
const GLOSSARY_RULE_RE = /^[^=]{1,60}=[^=]{1,80}$/;

// Bölümde en az iki kez geçen, isim biçimindeki adlar (sık geçen önce)
function strongEpisodeNames(st) {
  const s = episodeNames(st);
  if (!s || !s.size) return [];
  const c = s.counts || new Map();
  return [...s].filter((n) => NAME_OK_RE.test(n) && (c.get(n) || 0) >= 2)
    .sort((a, b) => (c.get(b) || 0) - (c.get(a) || 0));
}

// Seri başına isim listesini günceller; en eski seriler atılır
async function rememberSeriesNames(series, epNames) {
  let names = [];
  try {
    await updateLocal('seriesNames', (cur) => {
      const map = Object.assign({}, isObj(cur) ? cur : {});
      const old = Array.isArray(map[series]) ? map[series].filter((n) => NAME_OK_RE.test(n)) : [];
      names = [...new Set(epNames.concat(old))].slice(0, SERIES_NAMES_MAX);
      if (names.join('|') === old.join('|') || !epNames.length) return undefined;
      delete map[series]; // en sona taşı
      map[series] = names;
      const keys = Object.keys(map);
      for (const k of keys.slice(0, Math.max(0, keys.length - SERIES_NAMES_SERIES_MAX))) delete map[k];
      return map;
    });
  } catch (e) {}
  return names;
}

// Anahtar küçük harfli; Gemini'ye sayfa başlığındaki yazım gider
function seriesDisplayName(title, series) {
  const at = series ? String(title || '').toLowerCase().indexOf(series) : -1;
  return at >= 0 ? String(title).slice(at, at + series.length) : series;
}

// Gemini isteğindeki series_title ve character_names (bölüm başına bir kez hesaplanır)
async function gemNameCtx(st, title) {
  if (!st) return null;
  const memo = st.gemNameCtx;
  if (memo && memo.gen === st.gen && memo.title === title) return memo.val;
  const series = extractSeriesKey(title) || '';
  const ep = strongEpisodeNames(st);
  const names = series ? await rememberSeriesNames(series, ep) : ep.slice(0, SERIES_NAMES_MAX);
  const val = { series: seriesDisplayName(title, series), names };
  st.gemNameCtx = { gen: st.gen, title, val };
  return val;
}

// Model çıktısı sistem talimatına girer: yalnızca kısa "Terim = karşılık" satırları kabul edilir
function filterGlossaryRules(arr) {
  return arr.map((x) => String(x || '').replace(/[\r\n]+/g, ' ').trim())
    .filter((x) => x && x.length <= GLOSSARY_LINE_MAX && GLOSSARY_RULE_RE.test(x))
    .slice(0, GLOSSARY_RULES_MAX)
    .join('\n');
}

const GLOSSARY_SCHEMA = { type: 'ARRAY', items: { type: 'STRING' } };

// Bölüm çevirisiyle aynı hata kuralları: geçersiz anahtar işaretlenir, günlük kota modeli değiştirir
async function requestGlossaryRules(g, title, sample, tabId) {
  const user = JSON.stringify({ series_title: title, sample_lines: sample });
  const arr = await gemCallWithPolicy(g, tabId, user,
    { system: GEM_GLOSSARY_SYSTEM, temp: 0.1, fast: false, schema: GLOSSARY_SCHEMA }, mustBeArray);
  if (!arr) throw new Error('Gemini seri sözlüğünü çıkaramadı');
  return filterGlossaryRules(arr);
}

// Kullanıcının elle yazdığı satırlar korunur; yalnızca yeni terimler eklenir
async function saveSeriesGlossaryRules(tabId, seriesKey, fresh) {
  let glossary = '';
  await updateLocal('seriesGlossaries', (cur) => {
    const map = Object.assign({}, isObj(cur) ? cur : {});
    glossary = mergeGlossaryText(isStr(map[seriesKey]) ? map[seriesKey] : '', fresh).slice(0, GLOSSARY_MAX_CHARS);
    map[seriesKey] = glossary;
    return map;
  });
  log(tabId, 'Seri sözlüğü çıkarıldı (' + seriesKey + ')');
  return glossary;
}

async function analyzeSeriesGlossary(tabId) {
  const g = await getGem();
  if (!gemUsable(g)) return { ok: false, error: 'Önce geçerli bir Gemini anahtarı kaydedin' };
  const st = tabId != null ? tabs.get(tabId) : null;
  if (!st || !Array.isArray(st.uniq) || !st.uniq.length) return { ok: false, error: 'Analiz edilecek aktif bölüm altyazısı yok' };
  const title = await seriesTitle(tabId);
  const seriesKey = extractSeriesKey(title);
  // Dizi adı okunamadıysa sözlük genel bir adla kaydedilmez (başka dizilere karışırdı)
  if (!seriesKey) return { ok: false, error: 'Dizi adı henüz okunamadı; bölüm açıldıktan sonra yeniden deneyin' };
  try {
    const fresh = await requestGlossaryRules(g, title, st.uniq.slice(0, GLOSSARY_SAMPLE_LINES), tabId);
    const glossary = fresh ? await saveSeriesGlossaryRules(tabId, seriesKey, fresh) : fresh;
    return { ok: true, seriesKey, glossary };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
