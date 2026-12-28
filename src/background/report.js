// report.js: canlı deneme raporu. Bölümün bütün satırları (İngilizce kaynak + Türkçe çıktı) ve her satırın
// durumu tek metin dosyasında toplanır; kullanıcı okumadan tek dokunuşla paylaşır, hatalar satır satır
// incelenir. Anahtar hiç yazılmaz; yalnızca model adları, sayaçlar ve satırlar.
'use strict';

function reportTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const p = (n) => String(n).padStart(2, '0');
  return p(Math.floor(s / 3600)) + ':' + p(Math.floor((s % 3600) / 60)) + ':' + p(s % 60);
}

// Satır işaretleri: Y = Google yedeği (Gemini çevirmedi), D = yazım denetimi düzeltti,
// H = yazım denetimi hâlâ olası hata görüyor (kelimeler yanında), Ç = yabancı yazı karakteri, - = çevrilmedi
function reportFlags(st, u, src, tr, names) {
  const f = [];
  if (!tr) return { f: ['-'], words: [] };
  if (st.weak && st.weak[u]) f.push('Y');
  if (Array.isArray(st.fixedIdx) && st.fixedIdx.includes(u)) f.push('D');
  const typos = hasTrLexicon() ? findTrTypos(tr, src, { names }) : [];
  if (typos.length) f.push('H');
  if (isSuspiciousTranslation(src, tr)) f.push('Ç');
  return { f, words: typos.map((x) => x.word) };
}

function gstatLines(gs) {
  if (!gs || typeof gs !== 'object') return ['Gemini sayaçları: yok'];
  const nums = [], used = [], lists = [];
  for (const [k, v] of Object.entries(gs)) {
    if (Array.isArray(v)) lists.push('  ' + k + ':\n' + v.map((x) => '    ' + x).join('\n'));
    else if (k.startsWith('ok|')) used.push(k.slice(3) + ' = ' + v);
    else nums.push(k + '=' + v);
  }
  return ['Gemini sayaçları: ' + (nums.join(', ') || '-'), 'Başarılı istekler (model|düşünme): ' + (used.join(', ') || '-')].concat(lists);
}

async function buildEpisodeReport(tabId) {
  const st = tabs.get(tabId);
  if (!st || !Array.isArray(st.uniq) || !st.uniq.length) return { ok: false, error: 'Raporlanacak bölüm yok' };
  await ensureTrLexicon();
  await loadGemCaps();
  const g = await getGem();
  const title = (await tabTitle(tabId)) || '';
  let settings = {};
  try { settings = (await chrome.storage.local.get('settings')).settings || {}; } catch (e) {}
  // Yazım denetiminin kullandığı ad listesi; böylece rapordaki H işaretleri denetimle aynı olur
  let names = [];
  try { const nc = await gemNameCtx(st, title); names = (nc && nc.names) || []; } catch (e) {}
  const { startTimes, fullOrder } = buildCueOrder(st);
  const rows = [];
  const count = { Y: 0, D: 0, H: 0, 'Ç': 0, '-': 0 };
  fullOrder.forEach((u, n) => {
    const src = st.uniq[u] || '';
    const tr = st.tr[u] || '';
    const { f, words } = reportFlags(st, u, src, tr, names);
    for (const x of f) if (x in count) count[x]++;
    rows.push('#' + (n + 1) + ' [' + reportTime(startTimes[u]) + ']' + (st.kinds && st.kinds[u] && st.kinds[u] !== 'line' ? ' (' + st.kinds[u] + ')' : '') +
      (f.length ? ' {' + f.join('') + (words.length ? ': ' + words.join(', ') : '') + '}' : ''));
    rows.push('EN: ' + src.replace(/\n/g, ' / '));
    rows.push('TR: ' + (tr ? tr.replace(/\n/g, ' / ') : '(çevrilmedi)'));
  });
  let ver = '?';
  try { ver = chrome.runtime.getManifest().version; } catch (e) {}
  const caps = {};
  for (const k of GEM_CAP_KEYS) if (gemCaps[k].size) caps[k] = Array.from(gemCaps[k]);
  const head = [
    '=== ' + CRTR_PRODUCT + ' DENEME RAPORU v' + ver + ' ===',
    'Zaman: ' + new Date().toISOString(),
    'Bölüm: ' + (title || '?') + ' | dil: ' + (st.subLang || '?') + ' | kaynak: ' + (st.source || '?'),
    'Motor: ' + (gemUsable(g) ? 'Gemini ' + g.model + (g.dailyOut ? ' (' + g.dailyOut + ' kotası dolu)' : '') : (g.paused ? 'Google (Gemini duraklatıldı)' : 'Google')) +
      ' | anahtar: ' + ((g.keys && g.keys.length) || (g.key ? 1 : 0)) + (g.keyLabel ? ' (' + g.keyLabel + ')' : '') +
      ' | öncelik: ' + (g.modelOrder || 'balanced') + (g.quotaSaver ? ' | kota koruması' : '') +
      ' | modeller: ' + ((g.models || []).join(', ') || '-') + ' | düşünme: ' + (g.think === false ? 'kapalı' : 'açık'),
    'Model yetenek notları: ' + (Object.keys(caps).length ? JSON.stringify(caps) : 'yok'),
    'Ayarlar: ' + JSON.stringify(settings),
    'Satırlar: ' + st.uniq.length + ' | çevrilen ' + countDone(st.tr) + ' | Google yedeği (Y) ' + count.Y + ' | yazım düzeltildi (D) ' + count.D +
      ' | olası yazım hatası (H) ' + count.H + ' | bozuk/yabancı karakter (Ç) ' + count['Ç'] + ' | çevrilmedi ' + count['-']
  ].concat(gstatLines(st.gstat), ['--- Günlük'], st.log || [], ['--- Satırlar (ekran sırasıyla)'], rows);
  const filename = sanitizeFilename(title || 'bolum', 'bolum') + '.moore-rapor.txt';
  return { ok: true, text: head.join('\n'), filename, lines: st.uniq.length };
}
