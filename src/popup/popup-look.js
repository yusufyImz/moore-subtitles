// popup-look.js: ayar anahtarları, senkron ve görünüm düğmeleri.
// Her değişiklik chrome.storage.local 'settings' içine yazılır; içerik betiği oradan okur.
'use strict';

(() => {
  const UI = MooreUI;
  const P = MoorePopup;
  const $ = UI.byId;
  const switches = Array.from(document.querySelectorAll('button.sw[data-key]'));
  const DELAY_STEP = 0.5;
  const FONT_STEP = 0.1;
  const POS_STEP = 3;
  let chain = Promise.resolve();
  let pending = 0; // yazılmayı bekleyen değişiklik varken dışarıdan gelen eski değer ekranı geri almasın

  function render(s) {
    switches.forEach((b) => UI.setSwitch(b, s[b.dataset.key] === true));
    const d = effectiveDelay(s);
    UI.setBtnText($('btnDelayReset'), UI.fmt.delay(d));
    $('btnDelayReset').classList.toggle('on', Math.abs(d) >= 0.05);
    const sync = P.data && P.data.sync;
    $('btnApplySeriesSync').hidden = !(sync && sync.episodeId && sync.seriesKey);
    $('syncScope').textContent = sync && sync.source === 'episode'
      ? 'Bu bölüm için kayıtlı senkron kayması.'
      : sync && sync.source === 'series'
        ? 'Bu serinin senkron kayması uygulanıyor.'
        : 'Senkron kayması bölüme özel hatırlanır.';
    $('valFont').textContent = UI.fmt.pct(s.fontScale || 1);
    $('valPos').textContent = UI.fmt.pos(s.position);
    UI.setBtnText($('btnAnchor'), 'Yer: ' + UI.anchorName(s.anchor));
    UI.setBtnText($('btnBg'), 'Arka plan ' + UI.fmt.pct(s.bgOpacity));
    UI.setBtnText($('btnColor'), 'Renk: ' + UI.colorName(s.color));
    UI.setBtnText($('btnFont'), 'Yazı tipi: ' + UI.fontOf(s.font)[1]);
    renderPreview(s);
  }

  function effectiveDelay(s) {
    const sync = P.data && P.data.sync;
    return sync && Number.isFinite(sync.delay) ? sync.delay : (Number(s.delay) || 0);
  }

  function renderPreview(s) {
    const text = $('lookPreviewText');
    const dual = $('lookPreviewDual');
    if (!text || !dual) return;
    const font = UI.fontOf(s.font)[2];
    text.style.color = s.color;
    text.style.fontFamily = font;
    text.style.fontSize = Math.round(19 * (Number(s.fontScale) || 1)) + 'px';
    text.style.backgroundColor = 'rgba(0,0,0,' + UI.clamp('bgOpacity', s.bgOpacity) + ')';
    dual.style.fontFamily = font;
    dual.style.fontSize = Math.round(15 * (Number(s.fontScale) || 1)) + 'px';
  }

  // Ekrana hemen yansıt, depoya sırayla yaz (art arda dokunuşlar birbirini ezmesin)
  function save(patch) {
    P.settings = Object.assign({}, P.settings, patch);
    render(P.settings);
    pending++;
    chain = chain.then(() => UI.Settings.save(patch)).catch(() => null).then((r) => { pending--; return r; });
    return chain;
  }

  // Yayın değişimi gerektiren ayarlar sekme yenilenince geçerli olur
  function askReload() {
    if (P.tabId == null) return;
    $('btnReloadTab').hidden = false;
    UI.setMsg($('tabMsg'), 'Bu değişiklik sekme yenilenince geçerli olur.', false);
  }

  switches.forEach((b) => b.addEventListener('click', () => {
    save({ [b.dataset.key]: P.settings[b.dataset.key] !== true });
    // Orijinal altyazı gizliyken eklentiyi açıp kapatmak oynatıcıya verilen altyazıyı değiştirir
    if (b.dataset.reload || (b.dataset.key === 'enabled' && P.settings.hideOriginal)) askReload();
  }));

  const step = (key, delta) => save({ [key]: UI.clamp(key, (Number(P.settings[key]) || 0) + delta) });
  async function stepDelay(delta) {
    const sync = P.data && P.data.sync;
    if (!sync || !sync.episodeId || !sync.seriesKey) { save({ delay: UI.clamp('delay', (Number(P.settings.delay) || 0) + delta) }); return; }
    const delay = UI.clamp('delay', effectiveDelay(P.settings) + delta);
    sync.delay = delay;
    render(P.settings);
    const r = await P.ask('setEpisodeSync', { delay, seriesKey: sync.seriesKey, episodeId: sync.episodeId });
    if (!r || !r.ok) {
      UI.setMsg($('tabMsg'), (r && r.error) || 'Bölüm senkronu kaydedilemedi.', true);
      await P.refresh();
      return;
    }
    await P.refresh();
  }
  $('btnDelayMinus').addEventListener('click', () => stepDelay(-DELAY_STEP));
  $('btnDelayPlus').addEventListener('click', () => stepDelay(DELAY_STEP));
  $('btnDelayReset').addEventListener('click', () => stepDelay(-effectiveDelay(P.settings)));
  $('btnApplySeriesSync').addEventListener('click', async () => {
    const r = await P.ask('applySeriesSync');
    UI.setMsg($('tabMsg'), r && r.ok ? 'Senkron bu serinin tüm bölümlerine uygulandı ✓' : ((r && r.error) || 'Seri senkronu uygulanamadı.'), !(r && r.ok));
    await P.refresh();
  });
  $('btnFontMinus').addEventListener('click', () => step('fontScale', -FONT_STEP));
  $('btnFontPlus').addEventListener('click', () => step('fontScale', FONT_STEP));
  $('btnPosDown').addEventListener('click', () => step('position', -POS_STEP));
  $('btnPosUp').addEventListener('click', () => step('position', POS_STEP));
  $('btnAnchor').addEventListener('click', () => save({ anchor: UI.nextOf(UI.ANCHORS.map((a) => a[0]), P.settings.anchor) }));
  $('btnBg').addEventListener('click', () => save({ bgOpacity: UI.nextBg(P.settings.bgOpacity) }));
  $('btnColor').addEventListener('click', () => save({ color: UI.nextOf(CRTR_COLORS.map((c) => c[0]), P.settings.color) }));
  $('btnFont').addEventListener('click', () => save({ font: UI.nextOf(CRTR_FONTS.map((f) => f[0]), P.settings.font) }));

  $('btnReloadTab').addEventListener('click', async () => {
    if (P.tabId == null) return;
    await P.ctl('saveResume'); // yenilemeden sonra aynı saniyeden sürsün
    try { await chrome.tabs.reload(P.tabId); } catch (e) {}
    $('btnReloadTab').hidden = true;
    UI.setMsg($('tabMsg'), 'Sekme yenileniyor…', false);
  });

  UI.Settings.onChange((s) => { if (pending) return; P.settings = s; render(s); });
  render(P.settings);
  UI.Settings.load().then((s) => { if (pending) return; P.settings = s; render(s); });
})();
