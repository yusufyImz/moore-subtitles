// diag.js — tanı raporu ve eklenti menüsünden/arka plandan gelen "ctl" kumandaları.
'use strict';

const Diag = (() => {
  const PAGE_WAIT_MS = 800;
  const SUB_FETCH_MAX = 8 * 1024 * 1024;
  const SUB_FETCH_TIMEOUT_MS = 15000;

  // ---------------- sayfa betiğinin kaydı ----------------
  let pageWaiter = null;
  Env.onPage('diagResult', (d) => {
    if (!pageWaiter) return;
    const done = pageWaiter;
    pageWaiter = null;
    done(d.data && typeof d.data === 'object' ? d.data : null);
  });
  function askPage() {
    return new Promise((resolve) => {
      pageWaiter = resolve;
      Env.toPage('diag');
      setTimeout(() => { if (pageWaiter === resolve) { pageWaiter = null; resolve(null); } }, PAGE_WAIT_MS);
    });
  }

  // ---------------- rapor satırları ----------------
  const avg = (ms, n) => (n ? (ms / n).toFixed(2) : '0');
  function perfLine(v) {
    const p = Env.perf;
    const sec = Math.max(1, (performance.now() - p.since) / 1000);
    let frames = '';
    try {
      const q = v && v.getVideoPlaybackQuality && v.getVideoPlaybackQuality();
      if (q && q.totalVideoFrames) frames = ' | Video kare kaybı: ' + q.droppedVideoFrames + '/' + q.totalVideoFrames;
    } catch (e) {}
    return 'Performans (' + Math.round(sec) + ' sn): döngü ' + (p.ticks / sec).toFixed(1) + '/sn, ort ' + avg(p.tickMs, p.ticks) +
      ' ms (en çok ' + p.tickMax.toFixed(1) + ') | yerleşim ' + p.layouts + ' kez, ort ' + avg(p.layoutMs, p.layouts) +
      ' ms | çizim ' + p.renders + ' | gizleme taraması ' + p.sweeps + ' kez, ort ' + avg(p.sweepMs, p.sweeps) +
      ' ms (en çok ' + p.sweepMax.toFixed(1) + ', tam ' + p.fullSweeps + ') | uzun görev ' + p.longN + ' (' + Math.round(p.longMs) + ' ms)' + frames;
  }
  function version() {
    try { return chrome.runtime.getManifest().version; } catch (e) { return '?'; }
  }
  function headerLines() {
    return [
      '=== ' + CRTR_PRODUCT + ' TANI RAPORU v' + version() + ' ===',
      'Zaman: ' + new Date().toISOString() + ' | Sayfa: ' + location.hostname + location.pathname.slice(0, 60),
      'Tarayıcı: ' + navigator.userAgent.replace(/\s+/g, ' ').slice(0, 160),
      'Çerçeve: ' + (window === window.top ? 'üst' : 'iframe') + ' | MAIN kanca: ' + (Env.hookReady ? 'evet' : 'HAYIR') +
        ' | Ayarlar: ' + JSON.stringify(Sync.settings)
    ];
  }
  // Yalnızca sayılar (örnek satırlar deneme raporunda)
  function gstatText(gs) {
    if (!gs || typeof gs !== 'object') return '-';
    return Object.keys(gs).filter((k) => typeof gs[k] === 'number').map((k) => k + '=' + gs[k]).join(', ') || '-';
  }
  function stateLines() {
    const ep = Sync.episode;
    const gm = Sync.dbg.gem || {};
    const engine = gm.has ? 'Gemini ' + gm.model + (gm.bad ? ' (REDDEDİLDİ)' : '') + ' [' + gm.n + ' model]' : 'Google';
    return [
      'Durum: gen=' + ep.gen + ' status=' + ep.status + ' ' + ep.done + '/' + ep.total + ' kaynak=' + ep.source + ' ham=' + ep.rawCount,
      'Motor: ' + engine + ' | Adaylar: ' + (Sync.dbg.cands.join(', ') || '-'),
      'Gemini sayaçları: ' + gstatText(Sync.dbg.gstat),
      'Altyazı stilleri: ' + (Sync.dbg.styles || '-')
    ];
  }
  function videoLines(v) {
    if (!v) return ['Video: BULUNAMADI'];
    const r = v.getBoundingClientRect();
    const out = ['Video: id=' + (v.id || '-') + ' class=' + String(v.className || '-').slice(0, 60) + ' kutu=' + Math.round(r.width) + 'x' +
      Math.round(r.height) + ' kaynak=' + v.videoWidth + 'x' + v.videoHeight + ' t=' + v.currentTime.toFixed(1) +
      ' src=' + (v.currentSrc ? v.currentSrc.slice(0, 20) : '-')];
    try { out.push('TextTracks: ' + (Array.from(v.textTracks).map((t) => t.kind + ':' + t.language + ':' + t.mode).join(', ') || '-')); } catch (e) {}
    const canvases = Array.from(document.querySelectorAll('canvas')).map((c) => {
      const q = c.getBoundingClientRect();
      return (c.id ? '#' + c.id : '') + '.' + String(c.className || '').slice(0, 30) + ' ' + Math.round(q.width) + 'x' + Math.round(q.height) +
        (c.classList.contains('crtr-orig-hidden') ? ' [GİZLİ]' : '');
    });
    out.push('Canvas (' + canvases.length + '): ' + (canvases.slice(0, 6).join(' | ') || '-'));
    return out;
  }
  const joinOr = (arr, fallback) => (Array.isArray(arr) && arr.length ? arr.join(' | ') : fallback);
  function eventLine(e) {
    return e.t + 's ' + e.kind + ' ' + (e.st || '') + ' ' + (e.ct || '') + ' ' + e.url +
      (e.manifest ? ' [MANIFEST]' : '') + (e.swapped ? ' [DEĞİŞTİ x' + e.swapped + ']' : '') +
      (e.sub ? ' [ALTYAZI ' + e.sub + (e.lines ? ' ' + e.lines : '') + ']' : '') + (e.blanked ? ' [BOŞALTILDI]' : '');
  }
  // Sayfa betiğinin verisi taklit edilebilir: yalnızca metne dökülür
  function pageLines(inj) {
    if (!inj) return ['--- Sayfa kancaları YANIT VERMEDİ (MAIN dünya betiği çalışmıyor olabilir)'];
    const arr = (k) => (Array.isArray(inj[k]) ? inj[k] : []);
    const manifests = arr('manifests');
    const out = [
      '--- Sayfa kancaları: ' + JSON.stringify(inj.hooks),
      'Bilinen altyazı yolları: ' + (arr('known').join(' , ') || '-'),
      'Manifestler (ai/hl): ' + (manifests.map((m) => m.ai + '/' + m.hl).join(', ') || 'HİÇ GÖRÜLMEDİ')
    ];
    if (manifests[0]) out.push('Manifest alanları: ' + manifests[0].keys);
    out.push(
      'Temiz yayın bulunan bölümler: ' + (arr('clean').length ? arr('clean').map((x) => String(x).slice(-12)).join(', ') : 'YOK'),
      'Değişimler: ' + (arr('swaps').map((x) => x.where + ' x' + x.n).join(', ') || 'yok'),
      'Worker: ' + joinOr(arr('workers'), 'yok'),
      'Manifest istek biçimleri: ' + joinOr(arr('maniReq'), '-'),
      'Manifest alanları (JSON): ' + joinOr(arr('maniShapes').map((x) => x.p + ' = ' + x.s), '-'),
      'Manifest çözme hataları: ' + joinOr(arr('maniFail').map((x) => x.why + ' @ ' + x.shape), '-'),
      'Temiz yayın sınaması: ' + joinOr(arr('probe').map((x) => (x.st || x.err) + (x.mpd ? ' MPD' : '') + (x.hls ? ' HLS' : '') + ' ' + x.url), 'yapılmadı'),
      'Atlanan medya istekleri: ' + JSON.stringify(inj.skipped),
      '--- Ağ olayları (son ' + arr('events').length + ')'
    );
    for (const e of arr('events')) out.push(eventLine(e));
    return out;
  }
  async function buildReport() {
    const inj = await askPage();
    const v = Player.video;
    const fe = Player.fullscreenEl();
    return [].concat(
      headerLines(),
      perfLine(v),
      stateLines(),
      videoLines(v),
      'Tam ekran: ' + (fe ? fe.tagName + '#' + (fe.id || '') : 'hayır') + ' | iframe sayısı: ' + document.querySelectorAll('iframe').length,
      pageLines(inj),
      '--- Eklenti günlüğü',
      Sync.dbg.log
    ).join('\n');
  }

  // ---------------- altyazıyı bu sayfa üzerinden indirme ----------------
  // Altyazı sunucusu eklentinin izin listesinde değilse arka plan bunu ister (yalnızca https, özel ağ değil).
  function safeHttpsUrl(url) {
    let x;
    try { x = new URL(String(url || '')); } catch (e) { return null; }
    const h = x.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
    if (x.protocol !== 'https:' || x.username || x.password || (x.port && x.port !== '443')) return null;
    if (!h || h === 'localhost' || !h.includes('.') || /^[\d.]+$/.test(h) || h.includes(':') || /\.(?:localhost|local|internal|lan|home|corp)$/i.test(h)) return null;
    return x;
  }
  async function fetchSubForBackground(url) {
    const x = safeHttpsUrl(url);
    if (!x) return null;
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), SUB_FETCH_TIMEOUT_MS);
    try {
      const r = await fetch(x.href, { credentials: 'omit', signal: ac.signal });
      if (!r.ok || parseInt(r.headers.get('content-length') || '0', 10) > SUB_FETCH_MAX) return null;
      const text = await r.text();
      return text.length > SUB_FETCH_MAX ? null : text;
    } catch (e) {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  // ---------------- ctl kumandaları ----------------
  // Yalnızca videoyu barındıran çerçeve yanıt verir; diğerleri sessiz kalır.
  const actions = {
    activeCue(msg, respond) {
      const u = Player.activeCueIdx();
      const ep = Sync.episode;
      respond({ ok: u >= 0, uIdx: u, gen: ep.gen, en: u >= 0 ? ep.uniq[u] : '', tr: u >= 0 ? (ep.tr[u] || '') : '' });
    },
    fetchSub(msg, respond) {
      fetchSubForBackground(msg.url).then((text) => respond({ ok: !!text, text }), () => respond({ ok: false }));
      return true;
    },
    saveResume(msg, respond) {
      Player.saveResume();
      respond({ ok: true });
    },
    diag(msg, respond) {
      buildReport().then((text) => respond({ ok: true, text }), (e) => respond({ ok: false, error: e.message }));
      return true;
    }
  };
  Env.onRuntime('ctl', (msg, respond) => {
    if (!Player.video || !Object.prototype.hasOwnProperty.call(actions, msg.action)) return undefined;
    return actions[msg.action](msg, respond);
  });

  return { buildReport };
})();
