// popup-engine.js: "Motor" sekmesi. Gemini anahtarı, bağlantı denemesi, model, kalite modu,
// otomatik sözlük, kota bilgisi ve internetsiz (cihaz içi) model ayarı.
// Anahtar yalnızca setKey/testGemini mesajıyla arka plana gider; sayfaya ve depoya yazılmaz.
'use strict';

(() => {
  const UI = MooreUI;
  const P = MoorePopup;
  const $ = UI.byId;
  const gemMsg = $('gemMsg');
  const offMsg = $('offMsg');
  let gem = {};
  let dailyOut = '';
  let usage = null;
  let offBad = false;
  let cooldownTimer = 0;

  function usageLine(points, selector, values) {
    if (!points.length) return;
    const max = Math.max(1, ...values);
    const coords = values.map((value, i) => {
      const x = points.length === 1 ? 90 : 4 + (172 * i) / (points.length - 1);
      const y = 36 - (28 * value) / max;
      return x.toFixed(1) + ',' + y.toFixed(1);
    }).join(' ');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
    line.setAttribute('class', selector);
    line.setAttribute('points', coords);
    $('gemUsageChart').appendChild(line);
  }

  function renderHealth() {
    const box = $('gemHealth');
    if (!gem.has || !usage) { box.hidden = true; return; }
    box.hidden = false;
    const tokens = (usage.inTok || 0) + (usage.outTok || 0) + (usage.thinkTok || 0);
    const errors = Array.isArray(usage.keyStats) ? usage.keyStats : [];
    const rate429 = errors.reduce((sum, item) => sum + (Number(item.rate429) || 0), 0);
    $('gemHealthSummary').textContent = 'Bugün: ' + (usage.n || 0) + ' istek · ' + UI.fmt.tok(tokens) +
      ' token · ' + rate429 + ' adet 429. Grafik: istek / token.';
    const chart = $('gemUsageChart');
    chart.textContent = '';
    const history = Array.isArray(usage.history) ? usage.history.slice(-14) : [];
    if (history.length) {
      usageLine(history, 'requests', history.map((x) => Number(x.n) || 0));
      usageLine(history, 'tokens', history.map((x) => (Number(x.inTok) || 0) + (Number(x.outTok) || 0) + (Number(x.thinkTok) || 0)));
    }

    const byId = new Map(errors.map((x) => [x.keyId, x]));
    const keyRows = (Array.isArray(gem.keys) ? gem.keys : []).map((key) => {
      const stat = byId.get(key.id);
      const when = stat && stat.last429At ? ' · son ' + new Date(stat.last429At).toLocaleTimeString() : '';
      return (key.label || key.mask || 'Anahtar') + ': ' + (stat ? stat.rate429 + ' × 429' + when : '429 yok');
    });
    $('gemKeyHealth').textContent = keyRows.join(' · ') || 'Anahtar bazlı 429 kaydı yok.';
    clearInterval(cooldownTimer);
    if (!$('keyList').querySelector('.key-sub[data-cooldown-until]')) return;
    cooldownTimer = setInterval(() => {
      let active = false;
      document.querySelectorAll('#keyList .key-sub[data-cooldown-until]').forEach((el) => {
        const remaining = Math.max(0, Math.ceil((Number(el.dataset.cooldownUntil) - Date.now()) / 1000));
        el.textContent = remaining ? el.dataset.baseText + ' · Soğuma ' + remaining + 's' : el.dataset.baseText;
        if (remaining) active = true;
        else delete el.dataset.cooldownUntil;
      });
      if (!active) { clearInterval(cooldownTimer); cooldownTimer = 0; }
    }, 1000);
  }

  // ---------- Gemini ----------
  function renderGem(models) {
    const s = UI.gemState(gem, dailyOut);
    const box = $('gemState');
    box.textContent = s.text;
    box.className = 'state' + (s.tone ? ' ' + s.tone : '');
    const ub = $('gemUsage');
    const ut = gem.has && !gem.bad ? UI.usageText(usage) : '';
    ub.textContent = ut;
    ub.hidden = !ut;
    $('btnClearKey').hidden = !gem.has;
    UI.renderKeyList($('keyList'), gem, {
      async onSelect(keyId) {
        const r = await P.ask('selectKey', { keyId });
        UI.setMsg(gemMsg, r && r.ok ? 'Etkin anahtar değiştirildi.' : ((r && r.error) || 'Seçilemedi.'), !(r && r.ok));
        await P.refresh();
      },
      async onTest(keyId, _label, btn) {
        await UI.busy(btn, '…', async () => {
          UI.setMsg(gemMsg, '', false);
          const t = UI.gemTestText(await UI.send({ cmd: 'testGemini', keyId }), false);
          UI.setMsg(gemMsg, t.text, t.err);
        });
      },
      async onRemove(keyId, label) {
        if (!confirm((label || 'Bu anahtar') + ' silinsin mi?')) return;
        const r = await P.ask('removeKey', { keyId });
        UI.setMsg(gemMsg, r && r.ok ? 'Anahtar silindi.' : ((r && r.error) || 'Silinemedi.'), !(r && r.ok));
        await P.refresh();
      }
    });
    renderHealth();
    const sel = $('selModel');
    if (models) {
      sel.textContent = '';
      if (!models.length) sel.appendChild(new Option('Önce anahtarı kaydedin', ''));
      else if (!gem.model) {
        const out = new Option('Kota doldu (model seç)', '', true, true);
        out.disabled = true;
        sel.appendChild(out);
      }
      models.forEach((m) => sel.appendChild(new Option(m, m, false, m === gem.model)));
      sel.disabled = !models.length;
      $('btnCycleModel').disabled = models.length < 2;
    } else if (sel && document.activeElement !== sel && gem.model && Array.from(sel.options).some((o) => o.value === gem.model)) {
      sel.value = gem.model;
    }
    $('selModelOrder').value = gem.modelOrder || 'balanced';
    $('selModelOrder').disabled = !gem.has;
    UI.setSwitch($('swThink'), gem.think !== false);
    UI.setSwitch($('swAutoGlossary'), gem.autoGlossary !== false);
    UI.setSwitch($('swQuotaSaver'), !!gem.quotaSaver);
    UI.setSwitch($('swGemPause'), !!gem.paused);
    const quickPause = $('btnQuickPause');
    UI.setBtnText(quickPause, gem.paused ? 'Devam Et' : 'Duraklat');
    quickPause.setAttribute('aria-pressed', gem.paused ? 'true' : 'false');
    quickPause.setAttribute('aria-label', gem.paused ? 'Gemini çevirisini sürdür' : "Gemini'yi duraklat");
    quickPause.title = gem.paused ? 'Gemini çevirisini sürdür' : "Gemini'yi duraklat";
    quickPause.disabled = !gem.has;
    $('swThink').disabled = !gem.has;
    $('swAutoGlossary').disabled = !gem.has;
    $('swQuotaSaver').disabled = !gem.has;
    $('swGemPause').disabled = !gem.has;
    markTab();
  }

  function markTab() { $('tabEngine').classList.toggle('alert', !!(gem.bad || gem.paused || offBad)); }

  function clearKeyBox() {
    const input = $('keyInput');
    const lblInput = $('keyLabelInput');
    input.value = '';
    input.classList.add('secret');
    if (lblInput) lblInput.value = '';
    const sb = $('btnShowKey');
    if (sb) {
      UI.setBtnText(sb, 'Göster');
      sb.setAttribute('aria-pressed', 'false');
    }
  }

  if ($('btnShowKey')) {
    $('btnShowKey').addEventListener('click', () => {
      const input = $('keyInput');
      const hidden = input.classList.contains('secret');
      input.classList.toggle('secret', !hidden);
      UI.setBtnText($('btnShowKey'), hidden ? 'Gizle' : 'Göster');
      $('btnShowKey').setAttribute('aria-pressed', hidden ? 'true' : 'false');
    });
  }

  $('btnSaveKey').addEventListener('click', () => {
    const input = $('keyInput');
    const lblInput = $('keyLabelInput');
    const key = input.value.trim();
    const label = lblInput ? lblInput.value.trim() : '';
    if (!key) { UI.setMsg(gemMsg, 'Önce anahtarı kutuya yapıştırın.', true); return; }
    return UI.busy($('btnSaveKey'), 'Doğrulanıyor…', async () => {
      UI.setMsg(gemMsg, 'Anahtar doğrulanıyor…', false);
      const r = await P.ask('addKey', { key, label });
      if (r && r.ok) {
        clearKeyBox();
        const countTxt = r.added > 1 ? r.added + ' anahtar eklendi (toplam ' + r.keyCount + ')' : 'Kaydedildi (' + (r.keyCount || 1) + ' anahtar)';
        const warnTxt = Array.isArray(r.partialErrors) && r.partialErrors.length ? ' · Uyarı: ' + r.partialErrors[0] : '';
        UI.setMsg(gemMsg, countTxt + '. Model: ' + (r.model || '?') + warnTxt, false);
      } else {
        UI.setMsg(gemMsg, 'Kaydedilemedi: ' + ((r && r.error) || 'anahtar doğrulanamadı'), true);
      }
      await P.refresh();
    });
  });

  // Kutuda anahtar varsa onu, yoksa etkin kayıtlı anahtarı dener; hiçbir şey kaydetmez
  $('btnTestKey').addEventListener('click', () => UI.busy($('btnTestKey'), 'Deneniyor…', async () => {
    const key = $('keyInput').value.trim();
    UI.setMsg(gemMsg, '', false);
    const t = UI.gemTestText(await UI.send({ cmd: 'testGemini', key }), !!key);
    UI.setMsg(gemMsg, t.text, t.err);
  }));

  $('btnClearKey').addEventListener('click', async () => {
    if (!confirm('Kayıtlı tüm Gemini anahtarları silinsin mi? Çeviri Google Çeviri ile sürer.')) return;
    const r = await P.ask('setKey', { key: '' });
    UI.setMsg(gemMsg, r && r.ok ? 'Tüm anahtarlar silindi.' : 'Silinemedi.', !(r && r.ok));
    await P.refresh();
  });

  async function modelReply(r) {
    if (r && r.ok) UI.setMsg(gemMsg, 'Model: ' + r.model, false);
    else UI.setMsg(gemMsg, (r && r.error) || 'Model değiştirilemedi.', true);
    await P.refresh();
  }
  $('selModel').addEventListener('change', async (e) => modelReply(await P.ask('setModel', { model: e.target.value })));
  $('btnCycleModel').addEventListener('click', async () => modelReply(await P.ask('cycleModel')));
  $('selModelOrder').addEventListener('change', async (e) => {
    const r = await P.ask('setModelOrder', { order: e.target.value });
    if (r && r.ok) UI.setMsg(gemMsg, 'Model önceliği güncellendi' + (r.model ? ' → ' + r.model : ''), false);
    else UI.setMsg(gemMsg, (r && r.error) || 'Değiştirilemedi.', true);
    await P.refresh();
  });

  $('swThink').addEventListener('click', async () => { UI.setSwitch($('swThink'), gem.think === false); await P.ask('toggleGemThink'); await P.refresh(); });
  $('swAutoGlossary').addEventListener('click', async () => { UI.setSwitch($('swAutoGlossary'), gem.autoGlossary === false); await P.ask('toggleAutoGlossary'); await P.refresh(); });
  $('swQuotaSaver').addEventListener('click', async () => { UI.setSwitch($('swQuotaSaver'), !gem.quotaSaver); await P.ask('toggleQuotaSaver'); await P.refresh(); });
  $('swGemPause').addEventListener('click', async () => { UI.setSwitch($('swGemPause'), !gem.paused); await P.ask('toggleGemPause'); await P.refresh(); });
  $('btnQuickPause').addEventListener('click', () => UI.busy($('btnQuickPause'), '…', async () => {
    const r = await P.ask('toggleGemPause');
    if (!(r && r.ok)) UI.setMsg(gemMsg, (r && r.error) || 'Motor durumu değiştirilemedi.', true);
    await P.refresh();
  }));

  // ---------- internetsiz ----------
  async function renderOff() {
    const o = await UI.Off.load();
    offBad = o.mode !== 'off' && !UI.Off.usable(o);
    UI.setBtnText($('btnOffMode'), 'İnternetsiz: ' + UI.Off.modeName(o.mode));
    $('btnOffMode').classList.toggle('on', o.mode !== 'off');
    UI.setSwitch($('swOffPower'), o.lowPower !== false);
    const box = $('offInfo');
    box.textContent = UI.Off.modelLine(o) + '\n' + UI.Off.modeHelp(o.mode);
    box.className = 'state' + (offBad ? ' warn' : UI.Off.usable(o) ? ' ok' : '');
    markTab();
  }

  $('btnOffMode').addEventListener('click', async () => {
    try {
      const cur = await UI.Off.load();
      const o = await UI.Off.save({ mode: UI.nextOf(UI.Off.MODES.map((m) => m[0]), cur.mode) });
      if (o.mode !== 'off' && !UI.Off.usable(o)) UI.setMsg(offMsg, 'Önce "Modeli indir / sına" ile modeli indirin; o zamana kadar Google Çeviri kullanılır.', true);
      else if (o.mode === 'main') UI.setMsg(offMsg, 'Yeni bölümlerde geçerli. Açık bölüm için "Yeniden çevir"e basın.', false);
      else UI.setMsg(offMsg, '', false);
      await renderOff();
    } catch (e) {
      UI.setMsg(offMsg, 'İnternetsiz çeviri ayarı kaydedilemedi.', true);
    }
  });

  $('swOffPower').addEventListener('click', async () => {
    try {
      const cur = await UI.Off.load();
      const o = await UI.Off.save({ lowPower: cur.lowPower === false });
      UI.setMsg(offMsg, o.lowPower
        ? 'Pil tasarrufu açık: tek çekirdek, model iş bitince 1 dakikada bellekten çıkar.'
        : 'Pil tasarrufu kapalı: destekleyen tarayıcıda birden çok çekirdek (daha hızlı, daha çok pil); model 3 dakika bellekte kalır.', false);
      await renderOff();
    } catch (e) {
      UI.setMsg(offMsg, 'Pil tasarrufu ayarı kaydedilemedi.', true);
    }
  });

  $('btnOffPage').addEventListener('click', async () => {
    try { await chrome.tabs.create({ url: chrome.runtime.getURL('src/offline/offline.html') }); } catch (e) {
      UI.setMsg(offMsg, 'Model sayfası açılamadı.', true);
    }
  });

  $('btnOpenOptions').addEventListener('click', () => P.openOptions());

  let offLoaded = false;
  P.register({
    render(data) {
      gem = data.gem || {};
      if (typeof data.dailyOut === 'string') dailyOut = data.dailyOut;
      if (data.usage && typeof data.usage === 'object') usage = data.usage;
      renderGem(Array.isArray(data.models) ? data.models : []);
      if (!offLoaded) { offLoaded = true; renderOff(); }
    },
    progress(data) {
      if (data && data.gem) {
        gem = data.gem;
        dailyOut = typeof data.dailyOut === 'string' ? data.dailyOut : (data.gem.dailyOut || '');
        renderGem(null);
      }
    }
  });
})();
