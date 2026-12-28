// popup-episode.js: "Bölüm" sekmesi. Durum, ilerleme, sıradaki bölüm, ekrandaki satır,
// kaynak dil, yeniden çevirme, SRT indirme, günlük ve tanı raporu.
'use strict';

(() => {
  const UI = MooreUI;
  const P = MoorePopup;
  const $ = UI.byId;
  const tabMsg = $('tabMsg');
  const actMsg = $('actMsg');
  const playerMsg = $('playerMsg');

  // ---------- durum ----------
  function percent(st) {
    if (!P.hasEpisode(st)) return -1;
    if (st.status === 'ready') return 100;
    if (st.status !== 'translating' || !st.total) return -1;
    return Math.floor(((st.done || 0) / st.total) * 100);
  }

  function badgeOf(st) {
    if (!P.hasEpisode(st)) return ['Bekliyor', ''];
    if (st.status === 'ready') return ['Hazır ✓', 'ok'];
    if (st.status === 'translating') return [Math.max(0, percent(st)) + '%', 'warn'];
    return ['Hata', 'bad'];
  }

  // Sıradaki bölümün önceden çevirisi (yalnızca bu oturumda bilinir)
  function nextText(nx) {
    if (!nx || !nx.status) return '';
    const count = ' (' + (nx.done || 0) + ' / ' + (nx.total || 0) + ')';
    switch (nx.status) {
      case 'ready': return 'hazır ✓';
      case 'translating': return 'çevriliyor' + count;
      case 'partial': return 'kısmen hazır' + count;
      case 'skipped': return String(nx.why || 'atlandı').slice(0, 90);
      case 'error': return 'çevrilemedi';
      default: return '';
    }
  }

  function factsOf(data) {
    const st = data.state;
    if (!P.hasEpisode(st)) {
      const why = P.tabId == null
        ? 'Açık bir Crunchyroll bölümü bulunamadı. Ayarlar kaydedilir, bölüm açılınca uygulanır.'
        : 'Bu sekmede çevrilecek altyazı yok. Crunchyroll bölüm sayfasını açıp videoyu başlatın.';
      return [['Sekme', data.title], ['Durum', why]];
    }
    const gem = data.gem || st.gem || {};
    const gstat = st.gstat || {};
    const engRaw = String(st.engine || '');
    let engTxt = engRaw === 'web' ? 'Google Çeviri' : engRaw === 'off' ? 'İnternetsiz' : engRaw.replace(/^G\d+:/, 'Gemini ');
    if (gem.paused && /^G/.test(engRaw)) engTxt += ' (duraklatıldı · Google)';
    else if (gem.coolingSec > 0 && /^G/.test(engRaw)) engTxt += ' (Soğuma ' + gem.coolingSec + 's · Google yedeği)';
    if (gstat.fallbackLines > 0) engTxt += ' · ' + gstat.fallbackLines + ' yedek satır';
    return [
      ['Bölüm', data.title],
      ['Kaynak', st.source || '?'],
      ['Motor', engTxt],
      ['İlerleme', (st.done || 0) + ' / ' + (st.total || 0) + ' cümle'],
      ['Adaylar', Array.isArray(st.cands) ? st.cands.join(', ') : ''],
      ['Sıradaki bölüm', nextText(data.next)]
    ];
  }

  function renderFacts(data) {
    const dl = $('epFacts');
    dl.textContent = '';
    for (const [k, v] of factsOf(data)) {
      if (!v) continue;
      const row = document.createElement('div');
      const dt = document.createElement('dt');
      const dd = document.createElement('dd');
      dt.textContent = k;
      dd.textContent = v;
      row.append(dt, dd);
      dl.appendChild(row);
    }
  }

  function renderEngineBar(data) {
    const bar = $('epEngineBar');
    if (!bar) return;
    const st = data && data.state;
    const gem = (data && data.gem) || (st && st.gem) || {};
    const s = UI.episodeSummary(gem, (data && data.dailyOut) || gem.dailyOut || '', st);
    const pct = percent(st);
    bar.className = 'ep-summary' + (s.tone ? ' ' + s.tone : '');
    bar.setAttribute('aria-label', s.ariaLabel + (pct >= 0 ? ', çeviri ' + pct + '%' : ''));
    const titleEl = $('epSumTitle');
    if (titleEl) titleEl.textContent = s.title;
    const metaEl = $('epSumMeta');
    if (metaEl) metaEl.textContent = s.meta + (pct >= 0 ? ' · ' + pct + '%' : '');
    const b = $('epSumBadge');
    if (b) {
      b.textContent = s.badge;
      b.className = 'badge' + (s.tone ? ' ' + s.tone : '');
    }
  }

  function renderStatus(data) {
    renderEngineBar(data);
    const st = data.state;
    const [text, tone] = badgeOf(st);
    const badge = $('statusBadge');
    badge.textContent = text;
    badge.className = 'badge' + (tone ? ' ' + tone : '');
    const pct = percent(st);
    const prog = $('uiProgress');
    prog.classList.toggle('idle', pct < 0);
    prog.classList.toggle('done', pct >= 100);
    prog.firstElementChild.style.width = Math.max(0, Math.min(100, pct)) + '%';
    $('tabEpisode').classList.toggle('alert', tone === 'warn' || tone === 'bad');
    renderFacts(data);

    const log = (st && st.log) || [];
    $('logBox').textContent = log.length ? log.join('\n') : '(günlük boş)';
    const idle = P.hasEpisode(st) && st.status !== 'translating';
    const missing = Number(data.missing) || 0;
    $('btnRetryMissing').hidden = !(idle && missing > 0);
    UI.setBtnText($('btnRetryMissing'), 'Eksikleri tamamla (' + missing + ')');
    const gem = data.gem || {};
    $('btnPolish').hidden = !(idle && st.done > 0 && gem.has && !gem.bad && !gem.paused && !!gem.model);
    $('btnExportSrt').classList.toggle('dim', !P.hasEpisode(st));
    $('btnExportDual').classList.toggle('dim', !P.hasEpisode(st));
    $('btnExportAss').classList.toggle('dim', !P.hasEpisode(st));
  }

  // ---------- kaynak dil ----------
  function renderPrefLang(data) {
    const sel = $('selPrefLang');
    sel.querySelectorAll('option[data-dyn]').forEach((o) => o.remove());
    const known = (v) => Array.from(sel.options).some((o) => o.value.toLowerCase() === String(v).toLowerCase());
    for (const lang of data.availLangs || []) {
      if (known(lang)) continue;
      const opt = new Option('Algılanan: ' + lang, lang);
      opt.dataset.dyn = '1';
      sel.appendChild(opt);
    }
    const pref = data.prefLang || 'auto';
    sel.value = known(pref) ? pref : 'auto';
  }

  $('selPrefLang').addEventListener('change', async (e) => {
    const r = await P.ask('setPrefLang', { lang: e.target.value });
    if (r && r.ok) UI.setMsg(tabMsg, 'Kaynak dil tercihi güncellendi ✓', false);
    await P.refresh();
  });

  // ---------- ekrandaki satır ----------
  const noVideo = () => UI.setMsg(playerMsg, P.tabId == null
    ? 'Açık bir Crunchyroll bölümü bulunamadı.'
    : 'Sekmede oynatılan video bulunamadı.', true);

  // Ekrandaki satırı ister; yoksa iletiyi yazar ve null döner
  async function activeCue() {
    const a = await P.ctl('activeCue');
    if (!a) { noVideo(); return null; }
    if (!a.ok) { UI.setMsg(playerMsg, 'Ekranda şu an altyazı satırı yok.', true); return null; }
    return a;
  }

  $('btnReCue').addEventListener('click', () => UI.busy($('btnReCue'), 'Çevriliyor…', async () => {
    const a = await activeCue();
    if (!a) return;
    UI.setMsg(playerMsg, 'Çevriliyor: ' + String(a.en || '').slice(0, 60), false);
    const r = await P.ask('retranslateCue', { uIdx: a.uIdx, gen: a.gen });
    if (r && r.ok) UI.setMsg(playerMsg, 'Yenilendi ✓' + (r.tr ? ' → ' + String(r.tr).slice(0, 70) : ''), false);
    else UI.setMsg(playerMsg, (r && r.error) || 'Satır yeniden çevrilemedi.', true);
  }));

  // ---------- bölüm işlemleri ----------
  $('btnRetryMissing').addEventListener('click', async () => {
    const r = await P.ask('retryMissing');
    if (r && r.ok) UI.setMsg(tabMsg, 'Eksik satırlar tamamlanıyor…', false);
    else UI.setMsg(tabMsg, (r && r.error) || 'İşlem başlatılamadı.', true);
    await P.refresh();
  });

  $('btnPolish').addEventListener('click', () => UI.busy($('btnPolish'), 'Cilalanıyor…', async () => {
    UI.setMsg(tabMsg, 'Gemini bölümün Türkçesini iyileştiriyor…', false);
    const r = await P.ask('polishEpisode');
    if (r && r.ok) UI.setMsg(tabMsg, 'Cilalama bitti ✓ (' + (r.polished || 0) + ' / ' + (r.total || 0) + ' satır iyileşti)', false);
    else UI.setMsg(tabMsg, (r && r.error) || 'Cilalama yapılamadı.', true);
    await P.refresh();
  }));

  $('btnRetranslate').addEventListener('click', async () => {
    await P.ask('retranslate');
    UI.setMsg(actMsg, 'Bölüm baştan çevriliyor…', false);
    await P.refresh();
  });

  $('btnCycleSource').addEventListener('click', async () => {
    await P.ask('cycleSource');
    UI.setMsg(actMsg, 'Sıradaki altyazı kaynağına geçildi.', false);
    await P.refresh();
  });

  async function exportSrt(dual) {
    const r = await P.ask('exportSrt', { delay: effectiveDelay(), dual });
    if (!r || !r.ok || !r.srt) {
      UI.setMsg(actMsg, (r && r.error) || 'İndirilecek altyazı bulunamadı.', true);
      return;
    }
    const name = r.filename || (dual ? 'altyazi.tr-en.srt' : 'altyazi.tr.srt');
    UI.download(r.srt, name, 'application/x-subrip;charset=utf-8');
    UI.setMsg(actMsg, name + ' indirildi ✓ (' + (r.done || 0) + ' / ' + (r.total || 0) + ' çevrildi)', false);
  }
  async function exportAss(dual) {
    const r = await P.ask('exportAss', { delay: effectiveDelay(), dual });
    if (!r || !r.ok || !r.ass) {
      UI.setMsg(actMsg, (r && r.error) || 'İndirilecek altyazı bulunamadı.', true);
      return;
    }
    const name = r.filename || (dual ? 'altyazi.tr-en.ass' : 'altyazi.tr.ass');
    UI.download(r.ass, name, 'text/plain;charset=utf-8');
    UI.setMsg(actMsg, name + ' indirildi ✓ (' + (r.done || 0) + ' / ' + (r.total || 0) + ' çevrildi)', false);
  }
  $('btnExportSrt').addEventListener('click', () => exportSrt(false));
  $('btnExportDual').addEventListener('click', () => exportSrt(true));
  $('btnExportAss').addEventListener('click', () => exportAss(!!P.settings.dual));

  function effectiveDelay() {
    const sync = P.data && P.data.sync;
    return sync && Number.isFinite(sync.delay) ? sync.delay : (Number(P.settings.delay) || 0);
  }

  $('btnToggleLog').addEventListener('click', () => {
    const box = $('logBox');
    box.hidden = !box.hidden;
    $('btnToggleLog').setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
  });

  $('btnDiag').addEventListener('click', () => UI.busy($('btnDiag'), 'Toplanıyor…', async () => {
    const r = await P.ctl('diag');
    if (!r || !r.ok || !r.text) { UI.setMsg(actMsg, 'Tanı raporu alınamadı: sekmede video bulunamadı.', true); return; }
    const box = $('diagBox');
    box.value = r.text;
    box.hidden = false;
    const copied = await UI.copyText(r.text, box);
    UI.setMsg(actMsg, copied ? 'Tanı raporu panoya kopyalandı ✓' : 'Rapor aşağıda; elle kopyalayın.', !copied);
  }));

  // Deneme raporu: bölümün bütün satırları (kaynak + Türkçe), satır işaretleri, sayaçlar ve tanı raporu tek
  // dosyada. Kullanıcı okumak zorunda değil: telefonda paylaşım menüsü açılır, olmazsa dosya indirilir.
  async function shareFile(text, filename) {
    try {
      const file = new File([text], filename, { type: 'text/plain' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: filename });
        return 'shared';
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return 'cancelled';
    }
    UI.download(text, filename, 'text/plain;charset=utf-8');
    return 'downloaded';
  }

  // Paylaşım menüsü yalnızca dokunuştan hemen sonra açılabilir (Chromium ~5 sn). Rapor hazırlamak
  // (sözlük yükleme, sayfa tanısı) bundan uzun sürebildiği için iki adım: önce hazırla, sonra paylaş.
  const REPORT_LABEL = UI.getBtnText($('btnReport'));
  let readyReport = null;
  function resetReport() {
    readyReport = null;
    UI.setBtnText($('btnReport'), REPORT_LABEL);
  }
  async function sendReport(rep) {
    const how = await shareFile(rep.text, rep.filename);
    if (how === 'cancelled') { UI.setMsg(actMsg, 'Paylaşım iptal edildi. Tekrar dokunarak paylaşabilirsin.', false); return; }
    resetReport();
    UI.setMsg(actMsg, (how === 'shared' ? 'Rapor paylaşıldı ✓ ' : 'Rapor indirildi ✓ ') + '(' + rep.lines + ' satır). İçini okuman gerekmiyor, olduğu gibi gönder.', false);
  }
  const canShareFiles = () => {
    try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'x.txt', { type: 'text/plain' })] })); } catch (e) { return false; }
  };

  $('btnReport').addEventListener('click', () => {
    // İkinci dokunuş: hazır rapor hemen paylaşılır (araya bekleme girmeden)
    if (readyReport && Date.now() - readyReport.at < 10 * 60 * 1000) { sendReport(readyReport); return; }
    resetReport();
    UI.busy($('btnReport'), 'Hazırlanıyor…', async () => {
      const r = await P.ask('exportReport');
      if (!r || !r.ok || !r.text) { UI.setMsg(actMsg, (r && r.error) || 'Rapor hazırlanamadı: açık bölüm yok.', true); return; }
      const d = await P.ctl('diag');
      const text = r.text + '\n\n' + (d && d.ok && d.text ? d.text : '--- Sayfa tanı raporu alınamadı (video bulunamadı)');
      const rep = { text, filename: r.filename || 'moore-rapor.txt', lines: r.lines, at: Date.now(), gen: P.data && P.data.state && P.data.state.gen };
      // Paylaşım menüsü olmayan tarayıcıda ikinci dokunuşa gerek yok: dosya hemen iner
      if (!canShareFiles()) { await sendReport(rep); return; }
      readyReport = rep;
      UI.setMsg(actMsg, 'Rapor hazır (' + r.lines + ' satır). Göndermek için düğmeye bir kez daha dokun.', false);
    }).then(() => { if (readyReport) UI.setBtnText($('btnReport'), 'Hazır: dokun ve paylaş'); });
  });

  if ($('epEngineBar')) {
    $('epEngineBar').addEventListener('click', () => {
      if (P.showTab) P.showTab('engine', true);
      else if ($('tabEngine')) $('tabEngine').click();
    });
  }

  P.register({
    render(data) {
      // Başka bölüme geçildiyse hazır rapor eskidir
      if (readyReport && (!data.state || data.state.gen !== readyReport.gen)) resetReport();
      renderStatus(data); renderPrefLang(data);
    },
    progress(data) { renderStatus(data); }
  });
})();
