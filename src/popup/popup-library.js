// popup-library.js: "Sözlük", "Defter" ve "Yedek" sekmeleri.
'use strict';

(() => {
  const UI = MooreUI;
  const P = MoorePopup;
  const $ = UI.byId;
  let seriesKey = '';
  let vocabOpen = false;
  let vocab = { count: 0, list: [] };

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
    if (!vocab.list.length) {
      const empty = document.createElement('div');
      empty.className = 'hint';
      empty.textContent = 'Kelime defteri boş.';
      list.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    vocab.list.forEach((v) => frag.appendChild(vocabRow(v)));
    list.appendChild(frag);
  }

  $('btnToggleVocab').addEventListener('click', () => { vocabOpen = !vocabOpen; renderVocab(); });

  $('btnExportVocab').addEventListener('click', async () => {
    const r = await P.ask('exportVocab');
    if (!r || !r.ok || !r.csv) { UI.setMsg($('vocabMsg'), (r && r.error) || 'İndirilecek kelime yok.', true); return; }
    UI.download(r.csv, r.filename || 'moore-kelime-defteri.csv', 'text/csv;charset=utf-8');
    UI.setMsg($('vocabMsg'), (r.count || 0) + ' kelime Anki CSV olarak indirildi ✓', false);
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
    $('cacheInfo').textContent = (cache.count || 0) + ' bölüm önbellekte (' + UI.fmt.kb(cache.bytes) + ')';
  }

  $('btnExportCache').addEventListener('click', async () => {
    const r = await P.ask('exportCache');
    if (!r || !r.ok || !r.backup) { UI.setMsg($('cacheMsg'), 'Yedek alınamadı.', true); return; }
    const day = new Date().toISOString().slice(0, 10);
    UI.download(JSON.stringify(r.backup, null, 2), 'moore-subtitles-yedek-' + day + '.json', 'application/json');
    UI.setMsg($('cacheMsg'), 'Yedek indirildi ✓ (' + Object.keys(r.backup.entries || {}).length + ' bölüm)', false);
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
    let backup;
    try { backup = JSON.parse(await file.text()); } catch (e) {
      UI.setMsg($('cacheMsg'), 'Geçersiz JSON dosyası.', true);
      return;
    }
    const r = await P.ask('importCache', { backup });
    if (!(r && r.ok)) { UI.setMsg($('cacheMsg'), (r && r.error) || 'Yedek yüklenemedi.', true); return; }
    $('pickBanner').hidden = true;
    await P.refresh();
    UI.setMsg($('cacheMsg'), 'Yedek yüklendi ✓ (' + (r.imported || 0) + ' bölüm eklendi)', false);
  });

  $('btnClearCache').addEventListener('click', async () => {
    if (!confirm('Kayıtlı bütün çeviriler silinsin mi?')) return;
    const r = await P.ask('clearCache');
    await P.refresh();
    UI.setMsg($('cacheMsg'), r ? 'Önbellek temizlendi (' + (r.cleared || 0) + ' bölüm silindi).' : 'Temizlenemedi.', !r);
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
