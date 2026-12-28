// popup-library.js: "Sözlük", "Defter" ve "Yedek" sekmeleri.
'use strict';

(() => {
  const UI = MooreUI;
  const P = MoorePopup;
  const $ = UI.byId;
  let seriesKey = '';
  let vocabOpen = false;
  let vocab = { count: 0, list: [] };
  let seriesOptionsKey = '';

  function displayTime(value) {
    if (value == null || value === '') return '';
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return '';
    const s = Math.floor(n);
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((x) => String(x).padStart(2, '0')).join(':');
  }

  // Kullanıcı yazarken kutunun içeriğini ezme
  function fill(el, text) {
    if (typeof text === 'string' && document.activeElement !== el) el.value = text;
  }

  // ---------- sözlük ----------
  function showSeries(key, text) {
    seriesKey = key || '';
    $('seriesWrap').hidden = !seriesKey;
    if (!seriesKey) return;
    $('seriesLbl').textContent = 'Bu serinin sözlüğü (' + seriesKey + ')';
    fill($('seriesGlossaryInput'), text);
  }

  $('btnSaveGlossary').addEventListener('click', () => UI.busy($('btnSaveGlossary'), 'Kaydediliyor…', async () => {
    const r = await P.ask('setGlossary', {
      glossary: $('glossaryInput').value,
      seriesKey,
      seriesGlossary: seriesKey ? $('seriesGlossaryInput').value : undefined
    });
    if (!(r && r.ok)) { UI.setMsg($('glossaryMsg'), (r && r.error) || 'Sözlük kaydedilemedi.', true); return; }
    UI.setMsg($('glossaryMsg'), 'Sözlük kaydedildi ✓', false);
    await P.refresh();
  }));

  $('swHonor').addEventListener('click', () => UI.busy($('swHonor'), null, async () => {
    if (!seriesKey) return;
    const keep = $('swHonor').getAttribute('aria-checked') !== 'true';
    const r = await P.ask('setSeriesHonorifics', { seriesKey, keep });
    if (!(r && r.ok)) { UI.setMsg($('glossaryMsg'), (r && r.error) || 'Ayar kaydedilemedi.', true); return; }
    UI.setSwitch($('swHonor'), r.keep);
    UI.setMsg($('glossaryMsg'), (r.keep ? 'Hitap ekleri korunacak' : 'Hitap ekleri yazılmayacak') + '; bölüm yeniden çevriliyor.', false);
    await P.refresh();
  }));

  $('btnAnalyzeGlossary').addEventListener('click', () => UI.busy($('btnAnalyzeGlossary'), 'Çıkarılıyor…', async () => {
    UI.setMsg($('glossaryMsg'), 'Gemini bölümdeki isim ve terimleri çıkarıyor…', false);
    const r = await P.ask('analyzeGlossary');
    if (!(r && r.ok)) { UI.setMsg($('glossaryMsg'), (r && r.error) || 'Sözlük çıkarılamadı.', true); return; }
    if (r.seriesKey) { showSeries(r.seriesKey, ''); $('seriesGlossaryInput').value = r.glossary || ''; }
    UI.setMsg($('glossaryMsg'), r.glossary ? 'Seri sözlüğü çıkarıldı ✓ Gözden geçirip kaydedin.' : 'Belirgin özel terim bulunamadı.', false);
  }));

  // ---------- defter ----------
  function vocabRow(v) {
    const row = document.createElement('div');
    row.className = 'vocab-item';
    const main = document.createElement('div');
    main.className = 'vocab-main';
    const head = document.createElement('div');
    head.textContent = v.word + ' → ' + v.tr;
    main.appendChild(head);
    if (v.en) {
      const sub = document.createElement('div');
      sub.className = 'vocab-sub';
      sub.textContent = v.en + (v.ctxTr ? ' — ' + v.ctxTr : '');
      main.appendChild(sub);
    }
    const context = [v.series, displayTime(v.time)].filter(Boolean).join(' · ');
    if (context) {
      const meta = document.createElement('div');
      meta.className = 'vocab-sub';
      meta.textContent = context;
      main.appendChild(meta);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'small danger';
    del.title = 'Sil';
    del.setAttribute('aria-label', v.word + ' kelimesini sil');
    del.appendChild(UI.svgIcon('trash', 13));
    del.addEventListener('click', async () => { await P.ask('removeVocab', { word: v.word }); await P.refresh(); });
    row.append(main, del);
    return row;
  }

  function renderVocab() {
    $('vocabInfo').textContent = vocab.count
      ? vocab.count + ' kelime kayıtlı (çift altyazıda dokunduğunuz kelimeler eklenir).'
      : 'Henüz kelime yok. Çift altyazıda bir kelimeye dokunun.';
    UI.setBtnText($('btnToggleVocab'), vocabOpen ? 'Listeyi gizle' : 'Listeyi göster');
    $('btnToggleVocab').setAttribute('aria-expanded', vocabOpen ? 'true' : 'false');
    const list = $('vocabList');
    list.hidden = !vocabOpen;
    if (!vocabOpen) return;
    list.textContent = '';
    const q = $('vocabSearch').value.trim().toLowerCase();
    const series = $('vocabSeriesFilter').value;
    const filtered = vocab.list.filter((v) => {
      if (series && v.series !== series) return false;
      const hay = [v.word, v.tr, v.en, v.ctxTr, v.series, Array.isArray(v.defs) ? v.defs.join(' ') : ''].join(' ').toLowerCase();
      return !q || hay.includes(q);
    });
    const uniqueSeries = Array.from(new Set(vocab.list.map((v) => v.series).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const optionKey = uniqueSeries.join('\n');
    if (optionKey !== seriesOptionsKey) {
      const current = $('vocabSeriesFilter').value;
      $('vocabSeriesFilter').textContent = '';
      $('vocabSeriesFilter').appendChild(new Option('Tüm seriler', ''));
      uniqueSeries.forEach((s) => $('vocabSeriesFilter').appendChild(new Option(s, s)));
      $('vocabSeriesFilter').value = uniqueSeries.includes(current) ? current : '';
      seriesOptionsKey = optionKey;
    }
    if (!filtered.length) {
      const empty = document.createElement('div');
      empty.className = 'hint';
      empty.textContent = vocab.list.length ? 'Aramaya uyan kelime yok.' : 'Kelime defteri boş.';
      list.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    filtered.forEach((v) => frag.appendChild(vocabRow(v)));
    list.appendChild(frag);
  }

  $('btnToggleVocab').addEventListener('click', async () => {
    vocabOpen = !vocabOpen;
    if (vocabOpen) {
      const result = await P.ask('getVocab');
      if (result && result.ok && Array.isArray(result.vocab)) vocab = { count: result.vocab.length, list: result.vocab };
      else UI.setMsg($('vocabMsg'), (result && result.error) || 'Kelime defteri yüklenemedi.', true);
    }
    renderVocab();
  });
  $('vocabSearch').addEventListener('input', renderVocab);
  $('vocabSeriesFilter').addEventListener('change', renderVocab);

  $('btnExportVocab').addEventListener('click', async () => {
    const format = $('vocabExportFormat').value === 'tsv' ? 'tsv' : 'csv';
    const r = await P.ask('exportVocab', { format });
    if (!r || !r.ok || !r.csv) { UI.setMsg($('vocabMsg'), (r && r.error) || 'İndirilecek kelime yok.', true); return; }
    UI.download(r.csv, r.filename || ('moore-kelime-defteri.' + format), format === 'tsv' ? 'text/tab-separated-values;charset=utf-8' : 'text/csv;charset=utf-8');
    UI.setMsg($('vocabMsg'), (r.count || 0) + ' kelime Anki ' + format.toUpperCase() + ' olarak indirildi ✓', false);
  });

  $('btnClearVocab').addEventListener('click', async () => {
    if (!confirm('Kelime defterindeki bütün kelimeler silinsin mi?')) return;
    await P.ask('clearVocab');
    UI.setMsg($('vocabMsg'), 'Kelime defteri temizlendi.', false);
    await P.refresh();
  });

  // ---------- önbellek ve yedek ----------
  function renderCache(c) {
    const cache = c || { count: 0, bytes: 0 };
    const rate = Number.isFinite(cache.hitRate) ? ' · Önbellek isabeti ' + Math.round(cache.hitRate * 100) + '% (oturum)' : '';
    $('cacheInfo').textContent = (cache.count || 0) + ' bölüm önbellekte (' + UI.fmt.kb(cache.bytes) + ')' + rate;
  }

  $('btnExportCache').addEventListener('click', async () => {
    const includeCache = $('backupIncludeCache').checked;
    const r = await P.ask('exportCache', { includeCache });
    if (!r || !r.ok || !r.backup) { UI.setMsg($('cacheMsg'), (r && r.error) || 'Yedek alınamadı.', true); return; }
    const day = new Date().toISOString().slice(0, 10);
    UI.download(JSON.stringify(r.backup, null, 2), 'moore-subtitles-yedek-' + day + '.json', 'application/json');
    const cacheCount = Object.keys(r.backup.entries || {}).length;
    UI.setMsg($('cacheMsg'), 'Profil yedeği indirildi ✓' + (includeCache ? ' (' + cacheCount + ' bölüm önbelleği)' : ' (önbellek eklenmedi)'), false);
  });

  // Küçük menüde dosya seçici açılınca menü kapanır: önce tam sayfaya geç
  $('btnImportCache').addEventListener('click', () => {
    if (!P.isFull) { P.openFull('backup'); return; }
    $('backupInput').click();
  });

  $('backupInput').addEventListener('change', async () => {
    const input = $('backupInput');
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) {
      UI.setMsg($('cacheMsg'), 'Yedek dosyası 30 MB sınırını aşıyor.', true);
      return;
    }
    let backup;
    try { backup = JSON.parse(await file.text()); } catch (e) {
      UI.setMsg($('cacheMsg'), 'Geçersiz JSON dosyası.', true);
      return;
    }
    const r = await P.ask('importCache', { backup });
    if (!(r && r.ok)) { UI.setMsg($('cacheMsg'), (r && r.error) || 'Yedek yüklenemedi.', true); return; }
    $('pickBanner').hidden = true;
    await P.refresh();
    UI.setMsg($('cacheMsg'), 'Profil yedeği yüklendi ✓ (' + (r.imported || 0) + ' bölüm önbelleği eklendi)', false);
  });

  $('btnClearCache').addEventListener('click', async () => {
    if (!confirm('Kayıtlı bütün çeviriler silinsin mi?')) return;
    const r = await P.ask('clearCache');
    await P.refresh();
    UI.setMsg($('cacheMsg'), r ? 'Önbellek temizlendi (' + (r.cleared || 0) + ' bölüm silindi).' : 'Temizlenemedi.', !r);
  });

  $('btnClearProfile').addEventListener('click', async () => {
    if (!confirm('Ayarlar, sözlükler, kelime defteri ve önbellek silinsin mi? Gemini API anahtarları korunur.')) return;
    const r = await P.ask('clearProfile');
    if (!(r && r.ok)) { UI.setMsg($('cacheMsg'), (r && r.error) || 'Profil temizlenemedi.', true); return; }
    await P.refresh();
    UI.setMsg($('cacheMsg'), 'Profil verileri temizlendi. Gemini API anahtarları korundu.', false);
  });

  P.register({
    render(data) {
      fill($('glossaryInput'), data.glossary);
      showSeries(data.seriesKey, data.seriesGlossary);
      UI.setSwitch($('swHonor'), data.seriesHonorifics !== false);
      vocab = { count: Number(data.vocabCount) || 0, list: Array.isArray(data.vocab) ? data.vocab : [] };
      renderVocab();
      renderCache(data.cache);
    }
  });
})();
