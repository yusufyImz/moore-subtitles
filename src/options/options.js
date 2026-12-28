// options.js: Moore Subtitles ayar sayfası. Gemini anahtarı ve bağlantı denemesi, model, kaynak dil,
// davranış anahtarları, görünüm, genel sözlük, internetsiz model ve önbellek.
// Kayıtlı anahtar asla sayfaya geri yazılmaz; yalnızca kayıtlı olup olmadığı gösterilir.
'use strict';

(() => {
  const UI = MooreUI;
  const $ = UI.byId;
  const switches = Array.from(document.querySelectorAll('[data-switches] .sw[data-key]'));
  const ranges = Array.from(document.querySelectorAll('input[type="range"][data-key]'));
  const selects = Array.from(document.querySelectorAll('select[data-key]'));
  let settings = crtrMergeSettings(null);
  let chain = Promise.resolve();
  let pending = 0;
  UI.bindContrastToggle($('btnContrast'));

  // ---------- Gemini ----------
  function renderGemini(data) {
    const g = data.gem || {};
    const s = UI.gemState(g, data.dailyOut);
    $('keyState').textContent = s.text;
    $('keyState').className = 'state' + (s.tone ? ' ' + s.tone : '');
    const ub = $('gemUsage');
    const ut = g.has && !g.bad ? UI.usageText(data.usage) : '';
    ub.textContent = ut;
    ub.hidden = !ut;
    $('gemBadge').textContent = s.badge;
    $('gemBadge').className = 'badge' + (s.tone ? ' ' + s.tone : '');
    $('btnClearKey').hidden = !g.has;
    UI.renderKeyList($('keyList'), g, {
      async onSelect(keyId) {
        const r = await UI.send({ cmd: 'selectKey', keyId });
        UI.setMsg($('keyMsg'), r && r.ok ? 'Etkin anahtar değiştirildi.' : ((r && r.error) || 'Seçilemedi.'), !(r && r.ok));
        await refresh();
      },
      async onTest(keyId, _label, btn) {
        await UI.busy(btn, '…', async () => {
          UI.setMsg($('keyMsg'), '', false);
          const t = UI.gemTestText(await UI.send({ cmd: 'testGemini', keyId }), false);
          UI.setMsg($('keyMsg'), t.text, t.err);
        });
      },
      async onRemove(keyId, label) {
        if (!confirm((label || 'Bu anahtar') + ' silinsin mi?')) return;
        const r = await UI.send({ cmd: 'removeKey', keyId });
        UI.setMsg($('keyMsg'), r && r.ok ? 'Anahtar silindi.' : ((r && r.error) || 'Silinemedi.'), !(r && r.ok));
        await refresh();
      }
    });
    const sel = $('selModel');
    const models = Array.isArray(data.models) ? data.models : [];
    sel.textContent = '';
    if (!models.length) sel.appendChild(new Option('Önce anahtarı kaydedin', ''));
    else if (!g.model) {
      const out = new Option('Kota doldu (model seç)', '', true, true);
      out.disabled = true;
      sel.appendChild(out);
    }
    models.forEach((m) => sel.appendChild(new Option(m, m, false, m === g.model)));
    sel.disabled = !models.length;
    $('selModelOrder').value = g.modelOrder || 'balanced';
    $('selModelOrder').disabled = !g.has;
    UI.setSwitch($('swThink'), g.think !== false);
    UI.setSwitch($('swAutoGlossary'), g.autoGlossary !== false);
    UI.setSwitch($('swQuotaSaver'), !!g.quotaSaver);
    UI.setSwitch($('swGemPause'), !!g.paused);
    $('swThink').disabled = !g.has;
    $('swAutoGlossary').disabled = !g.has;
    $('swQuotaSaver').disabled = !g.has;
    $('swGemPause').disabled = !g.has;
  }

  function fill(el, text) {
    if (typeof text === 'string' && document.activeElement !== el) el.value = text;
  }

  // Arka plandan sekmeye bağlı olmayan veriler (anahtar dışında)
  async function refresh() {
    const data = await UI.send({ cmd: 'getOptionsData' });
    if (!data) { $('keyState').textContent = 'Eklentiye ulaşılamadı. Sayfayı yenilemeyi deneyin.'; return; }
    renderGemini(data);
    const pref = $('selPrefLang');
    pref.value = data.prefLang || 'auto';
    if (!pref.value) pref.value = 'auto';
    fill($('glossaryInput'), data.glossary);
    const c = data.cache || {};
    $('cacheInfo').textContent = (c.count || 0) + ' bölüm önbellekte (' + UI.fmt.kb(c.bytes) + '). ' +
      'Kelime defterinde ' + (data.vocabCount || 0) + ' kelime var.';
  }

  $('btnShowKey').addEventListener('click', () => {
    const input = $('keyInput');
    const hidden = input.classList.contains('secret');
    input.classList.toggle('secret', !hidden);
    UI.setBtnText($('btnShowKey'), hidden ? 'Gizle' : 'Göster');
    $('btnShowKey').setAttribute('aria-pressed', hidden ? 'true' : 'false');
  });

  // Anahtar kutusu her durumda gizli türe döner ve boşaltılır
  function clearKeyBox() {
    $('keyInput').value = '';
    $('keyInput').classList.add('secret');
    if ($('keyLabelInput')) $('keyLabelInput').value = '';
    UI.setBtnText($('btnShowKey'), 'Göster');
    $('btnShowKey').setAttribute('aria-pressed', 'false');
  }

  $('btnSaveKey').addEventListener('click', () => {
    const key = $('keyInput').value.trim();
    const label = $('keyLabelInput') ? $('keyLabelInput').value.trim() : '';
    if (!key) { UI.setMsg($('keyMsg'), 'Önce anahtarı kutuya yapıştırın.', true); return; }
    return UI.busy($('btnSaveKey'), 'Kaydediliyor…', async () => {
      const r = await UI.send({ cmd: 'addKey', key, label });
      if (r && r.ok) {
        clearKeyBox();
        const countTxt = r.added > 1 ? r.added + ' anahtar eklendi (toplam ' + r.keyCount + ')' : 'Kaydedildi (' + (r.keyCount || 1) + ' anahtar)';
        const warnTxt = Array.isArray(r.partialErrors) && r.partialErrors.length ? ' · Uyarı: ' + r.partialErrors[0] : '';
        UI.setMsg($('keyMsg'), countTxt + '. Model: ' + (r.model || '?') + '. Açık bölüm yeniden çevriliyor.' + warnTxt, false);
        UI.toast('Anahtar havuzu güncellendi');
      } else {
        UI.setMsg($('keyMsg'), 'Kaydedilemedi: ' + ((r && r.error) || 'bilinmeyen hata'), true);
      }
      await refresh();
    });
  });

  $('btnTestKey').addEventListener('click', () => UI.busy($('btnTestKey'), 'Deneniyor…', async () => {
    const key = $('keyInput').value.trim();
    UI.setMsg($('keyMsg'), '', false);
    const t = UI.gemTestText(await UI.send({ cmd: 'testGemini', key }), !!key);
    UI.setMsg($('keyMsg'), t.text, t.err);
  }));

  $('btnClearKey').addEventListener('click', async () => {
    if (!confirm('Kayıtlı tüm Gemini anahtarları silinsin mi? Çeviri Google Çeviri ile sürer.')) return;
    const r = await UI.send({ cmd: 'setKey', key: '' });
    UI.setMsg($('keyMsg'), r && r.ok ? 'Tüm anahtarlar silindi.' : 'Silinemedi.', !(r && r.ok));
    await refresh();
  });

  $('selModel').addEventListener('change', async (e) => {
    const r = await UI.send({ cmd: 'setModel', model: e.target.value });
    UI.setMsg($('keyMsg'), r && r.ok ? 'Model: ' + r.model : 'Model değiştirilemedi: ' + ((r && r.error) || ''), !(r && r.ok));
    await refresh();
  });
  $('selModelOrder').addEventListener('change', async (e) => {
    const r = await UI.send({ cmd: 'setModelOrder', order: e.target.value });
    UI.setMsg($('keyMsg'), r && r.ok ? 'Model önceliği güncellendi' + (r.model ? ' → ' + r.model : '') : ((r && r.error) || 'Değiştirilemedi.'), !(r && r.ok));
    await refresh();
  });
  $('swThink').addEventListener('click', async () => { await UI.send({ cmd: 'toggleGemThink' }); await refresh(); });
  $('swAutoGlossary').addEventListener('click', async () => { await UI.send({ cmd: 'toggleAutoGlossary' }); await refresh(); });
  $('swQuotaSaver').addEventListener('click', async () => { await UI.send({ cmd: 'toggleQuotaSaver' }); await refresh(); });
  $('swGemPause').addEventListener('click', async () => { await UI.send({ cmd: 'toggleGemPause' }); await refresh(); });
  $('selPrefLang').addEventListener('change', async (e) => {
    const r = await UI.send({ cmd: 'setPrefLang', lang: e.target.value });
    UI.toast(r && r.ok ? 'Kaydedildi' : 'Dil tercihi kaydedilemedi', !(r && r.ok));
  });

  // ---------- davranış ve görünüm ----------
  CRTR_COLORS.forEach(([v, name]) => $('selColor').appendChild(new Option(name, v)));
  if (typeof CRTR_DUAL_COLORS !== 'undefined' && $('selDualColor')) {
    CRTR_DUAL_COLORS.forEach(([v, name]) => $('selDualColor').appendChild(new Option(name, v)));
  }
  CRTR_FONTS.forEach(([v, name]) => $('selFont').appendChild(new Option(name, v)));
  UI.ANCHORS.forEach(([v, name]) => $('selAnchor').appendChild(new Option(name, v)));

  const fmtOf = (r) => UI.fmt[r.dataset.fmt] || String;

  function renderPreview(s) {
    const p = $('preview');
    const basePx = Math.round(18 * (Number(s.fontScale) || 1));
    p.style.color = s.color;
    p.style.fontFamily = UI.fontOf(s.font)[2];
    p.style.fontSize = basePx + 'px';
    p.style.background = 'rgba(0,0,0,' + s.bgOpacity + ')';
    p.style.backdropFilter = 'blur(' + (Number(s.backdropBlur) || 0) + 'px)';
    p.style.webkitTextStroke = s.outline ? '0.45px rgba(0,0,0,.85)' : '';
    const d = $('previewDual');
    if (d) {
      d.style.fontFamily = UI.fontOf(s.font)[2];
      d.style.fontSize = Math.round(basePx * (Number(s.dualScale) || CRTR_DEFAULTS.dualScale)) + 'px';
      d.style.opacity = String(s.dualOpacity != null ? s.dualOpacity : CRTR_DEFAULTS.dualOpacity);
      d.style.color = s.dualColor || CRTR_DEFAULTS.dualColor;
    }
  }

  function renderSettings(s) {
    switches.forEach((b) => UI.setSwitch(b, s[b.dataset.key] === true));
    ranges.forEach((r) => {
      r.value = String(s[r.dataset.key]);
      $(r.dataset.out).textContent = fmtOf(r)(s[r.dataset.key]);
    });
    selects.forEach((sel) => { sel.value = String(s[sel.dataset.key]); });
    renderPreview(s);
    document.querySelectorAll('[data-style-preset]').forEach((button) => {
      button.classList.toggle('on', button.dataset.stylePreset === (s.stylePreset || 'cinema'));
    });
  }

  // Ekrana hemen yansıt, depoya sırayla yaz
  function save(patch) {
    settings = Object.assign({}, settings, patch);
    renderSettings(settings);
    pending++;
    chain = chain.then(() => UI.Settings.save(patch))
      .then(() => UI.toast('Kaydedildi'))
      .catch((e) => {
        console.warn('[Moore] ayar kaydedilemedi', e);
        UI.toast('Ayar kaydedilemedi. Depolama alanını denetleyin.', true);
      })
      .then(() => { pending--; });
    return chain;
  }

  switches.forEach((b) => b.addEventListener('click', () => save({ [b.dataset.key]: settings[b.dataset.key] !== true })));
  ranges.forEach((r) => {
    r.addEventListener('input', () => { $(r.dataset.out).textContent = fmtOf(r)(Number(r.value)); });
    r.addEventListener('change', () => save({ [r.dataset.key]: UI.clamp(r.dataset.key, r.value) }));
  });
  selects.forEach((sel) => sel.addEventListener('change', () => save({ [sel.dataset.key]: sel.value })));
  $('btnResetLook').addEventListener('click', () => save(UI.Settings.lookDefaults()));
  document.querySelectorAll('[data-style-preset]').forEach((button) => {
    button.addEventListener('click', () => {
      const preset = CRTR_STYLE_PRESETS[button.dataset.stylePreset];
      if (preset) save(Object.assign({}, preset));
    });
  });

  UI.Settings.onChange((s) => { if (pending) return; settings = s; renderSettings(s); });
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && (changes.gem || changes.gemDaily)) refresh();
      if (area === 'local' && changes.off) renderOff();
    });
  } catch (e) {}

  // ---------- sözlük ----------
  async function saveGlossary() {
    const r = await UI.send({ cmd: 'setGlossary', glossary: $('glossaryInput').value });
    UI.setMsg($('glossaryMsg'), r && r.ok ? 'Sözlük kaydedildi ✓' : 'Kaydedilemedi.', !(r && r.ok));
    if (r && r.ok) UI.toast('Sözlük kaydedildi');
    else UI.toast('Sözlük kaydedilemedi', true);
  }
  let glossaryTimer = 0;
  $('glossaryInput').addEventListener('input', () => {
    clearTimeout(glossaryTimer);
    glossaryTimer = setTimeout(() => {
      saveGlossary().catch((e) => {
        console.warn('[Moore] sözlük kaydedilemedi', e);
        UI.toast('Sözlük kaydedilemedi', true);
      });
    }, 500);
  });
  $('btnSaveGlossary').addEventListener('click', () => UI.busy($('btnSaveGlossary'), 'Kaydediliyor…', saveGlossary));

  // ---------- internetsiz ----------
  UI.Off.MODES.forEach(([v, name]) => $('selOffMode').appendChild(new Option(name, v)));

  async function renderOff() {
    const o = await UI.Off.load();
    $('selOffMode').value = o.mode;
    UI.setSwitch($('swOffPower'), o.lowPower !== false);
    const bad = o.mode !== 'off' && !UI.Off.usable(o);
    $('offInfo').textContent = UI.Off.modelLine(o) + '\n' + UI.Off.modeHelp(o.mode);
    $('offInfo').className = 'state' + (bad ? ' warn' : UI.Off.usable(o) ? ' ok' : '');
  }

  $('selOffMode').addEventListener('change', async (e) => {
    try {
      const o = await UI.Off.save({ mode: e.target.value });
      const warn = o.mode !== 'off' && !UI.Off.usable(o);
      UI.setMsg($('offMsg'), warn ? 'Model indirilip sınanana kadar Google Çeviri kullanılır.' : '', warn);
      UI.toast('Kaydedildi');
      await renderOff();
    } catch (e) {
      UI.setMsg($('offMsg'), 'İnternetsiz çeviri ayarı kaydedilemedi.', true);
      UI.toast('Ayar kaydedilemedi', true);
    }
  });
  $('swOffPower').addEventListener('click', async () => {
    try {
      const cur = await UI.Off.load();
      await UI.Off.save({ lowPower: cur.lowPower === false });
      UI.toast('Kaydedildi');
      await renderOff();
    } catch (e) {
      UI.setMsg($('offMsg'), 'Pil tasarrufu ayarı kaydedilemedi.', true);
      UI.toast('Ayar kaydedilemedi', true);
    }
  });
  $('btnOffPage').addEventListener('click', async () => {
    try { await chrome.tabs.create({ url: chrome.runtime.getURL('src/offline/offline.html') }); } catch (e) {
      UI.setMsg($('offMsg'), 'Model sayfası açılamadı.', true);
    }
  });

  // ---------- önbellek ----------
  $('btnClearCache').addEventListener('click', async () => {
    if (!confirm('Kayıtlı bütün çeviriler silinsin mi?')) return;
    const r = await UI.send({ cmd: 'clearCache' });
    UI.setMsg($('cacheMsg'), r && r.ok ? 'Önbellek temizlendi (' + (r.cleared || 0) + ' bölüm silindi).' : 'Temizlenemedi.', !(r && r.ok));
    await refresh();
  });

  function openPopupTool(view) {
    const url = chrome.runtime.getURL('src/popup/popup.html?full=1&view=' + encodeURIComponent(view));
    chrome.tabs.create({ url }).catch((e) => {
      console.warn('[Moore] araç açılamadı', e);
      UI.toast('Araç sayfası açılamadı.', true);
    });
  }
  $('btnOpenVocab').addEventListener('click', () => openPopupTool('vocab'));
  $('btnOpenBackup').addEventListener('click', () => openPopupTool('backup'));
  $('btnOpenGlossary').addEventListener('click', () => openPopupTool('glossary'));

  document.querySelectorAll('.options-nav a').forEach((link) => {
    link.addEventListener('click', () => {
      document.querySelectorAll('.options-nav a').forEach((item) => item.removeAttribute('aria-current'));
      link.setAttribute('aria-current', 'location');
    });
  });

  // Tek tıkla bütün satır anahtarı çevirir
  document.querySelectorAll('.setting').forEach((row) => {
    const sw = row.querySelector('button.sw');
    if (sw) row.addEventListener('click', (e) => { if (!sw.contains(e.target) && !sw.disabled) sw.click(); });
  });

  $('ver').textContent = UI.version();
  renderSettings(settings);
  UI.Settings.load().then((s) => { if (pending) return; settings = s; renderSettings(s); });
  renderOff();
  refresh();
})();
