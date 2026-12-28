// gemini-spell.js: Gemini çevirisinden sonra yazım denetimi.
// Gemini zaman zaman var olmayan bir kelime yazar ("Tavandan" yerine "Tatandan"). Her paket
// çevrildikten sonra satırlar src/core/tr-spell.js ile denetlenir; olası hatası olan satırlar
// işaretli kelimelerle birlikte modele bir kez daha sorulur. Düzeltme yalnızca işaretli kelimeler
// gerçekten düzeldiyse ve satırın geri kalanı korunduysa kabul edilir; yoksa ilk çeviri kalır.
'use strict';

const SPELL_DICT_PATH = 'src/data/tr-words.txt';
let trLexiconLoad = null;

// Sözlük ilk gerekince bir kez yüklenir; yüklenemezse denetim sessizce atlanır
function ensureTrLexicon() {
  if (hasTrLexicon()) return Promise.resolve(true);
  if (!trLexiconLoad) {
    trLexiconLoad = Promise.resolve()
      .then(() => fetch(chrome.runtime.getURL(SPELL_DICT_PATH)))
      .then((r) => (r && r.ok ? r.text() : ''))
      .then((t) => setTrLexicon(t) > 0)
      .catch(() => false);
  }
  return trLexiconLoad;
}

function spellSrcText(item, srcKey) {
  return item ? String(item[srcKey] || item.text || '') : '';
}

// Düzeltilen satır kabul edilir mi. Model yalnızca işaretli kelimeleri düzeltebilir: kelime sayısı ve
// noktalama aynı kalmalı, değişen her kelime işaretli olmalı ve harf farkı küçük olmalı (2, uzun
// kelimede dörtte biri). Yeni hata çıkmamalı ve işaretlilerden en az biri düzelmiş olmalı.
// Böylece "yazımı düzelt" isteği satırın anlamını değiştiremez.
function spellFixAcceptable(orig, fixed, flagged, srcText, names) {
  if (!fixed || fixed === orig || isSuspiciousTranslation(srcText, fixed)) return false;
  if (trSkeleton(orig) !== trSkeleton(fixed)) return false;
  const a = trWordTokens(orig), b = trWordTokens(fixed);
  if (a.length !== b.length) return false;
  const was = new Set(flagged.map((x) => trLower(x.word)));
  for (let k = 0; k < a.length; k++) {
    if (a[k] === b[k]) continue;
    const lo = trLower(a[k]);
    if (!was.has(lo)) return false;
    if (editDistance(lo, trLower(b[k])) > Math.max(2, Math.floor(lo.length / 4))) return false;
  }
  const left = findTrTypos(fixed, srcText, { names });
  return left.length < flagged.length && left.every((x) => was.has(trLower(x.word)));
}

// Denetimin işaretlediği satırlar: [{ i, en, tr, check, flagged, kind }]
function spellFlagLines(items, map, srcKey, names) {
  const byIdx = new Map(items.map((it) => [it.i, it]));
  const out = [];
  for (const [i, tr] of map) {
    const item = byIdx.get(i);
    const src = spellSrcText(item, srcKey);
    const typos = findTrTypos(tr, src, { names });
    if (typos.length) out.push({ i, en: src, tr, check: typos.map((x) => x.word), flagged: typos, kind: item && item.kind });
  }
  return out;
}

// İşaretli satırları modele tek istekte sorar. Dönüş: Map(i → kabul edilen düzeltme)
async function gemSpellAsk(g, tabId, lines, names, opts) {
  const out = new Map();
  if (!lines.length || !g || !g.model) return out;
  gstat(tabId, 'spellFlagged', lines.length);
  for (const l of lines) gsample(tabId, 'spellWords', l.check.join(', '));
  const req = lines.map((l) => ({ i: l.i, en: l.en, tr: l.tr, check: l.check }));
  const arr = await gemCallWithPolicy(g, tabId, JSON.stringify({ lines: req }),
    { system: GEM_SPELL_SYSTEM, temp: 0.1, fast: false, attempts: (opts && opts.attempts) || undefined }, mustBeArray);
  if (!Array.isArray(arr)) {
    // İstek başarısız oldu (yoğunluk, ağ, kota): sessizce "0 düzeltildi" demek yerine raporda görünür kıl.
    gstat(tabId, 'spellFailed', lines.length);
    log(tabId, 'Yazım denetimi isteği başarısız; ' + lines.length + ' satırda ilk çeviri kaldı');
    return out;
  }
  const byI = new Map(lines.map((l) => [l.i, l]));
  for (const o of arr) {
    const l = o && byI.get(o.i);
    if (!l || typeof o.t !== 'string') continue;
    const cleaned = postprocessTr(o.t, l.en.includes('\n'), l.en, l.kind, { gemini: true });
    if (spellFixAcceptable(l.tr, cleaned, l.flagged, l.en, names)) out.set(o.i, cleaned);
    else if (cleaned && cleaned !== l.tr) {
      gstat(tabId, 'spellRejected');
      gsample(tabId, 'spellRejectedLines', l.tr.slice(0, 70) + ' ⇢ ' + cleaned.slice(0, 70));
    }
  }
  gstat(tabId, 'spellFixed', out.size);
  log(tabId, 'Yazım denetimi: ' + lines.length + ' satırda olası hata, ' + out.size + ' düzeltildi');
  return out;
}

// map: i → Türkçe (translateBatchGemini sonucu). Yerinde düzeltir ve döner.
// Tek satır işlemleri bunu kullanır; bölüm çevirisi işaretli satırları biriktirip toplu sorar (pipeline.js).
async function gemSpellPass(g, tabId, items, map, srcKey, nameCtx, opts) {
  if (!map || !map.size || !g || !g.model) return map;
  if (!(await ensureTrLexicon())) return map;
  const names = (nameCtx && nameCtx.names) || [];
  const lines = spellFlagLines(items, map, srcKey, names);
  if (!lines.length) return map;
  for (const [i, t] of await gemSpellAsk(g, tabId, lines, names, opts)) map.set(i, t);
  return map;
}
