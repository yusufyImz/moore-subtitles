// overlay.js — altyazı katmanı (çizim, görünüm) ve kelime kartı (sözlük).
// Konumu player.js hesaplar; burada yalnızca DOM ve stil vardır.
'use strict';

const Overlay = (() => {
  const CSS = `
:host{all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;}
#crtr-root{all:initial;position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;display:none;
font-family:var(--crtr-font,system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",Arial,sans-serif);}
#crtr-root *{box-sizing:border-box;}
#crtr-box,#crtr-top-box{position:absolute;left:4%;right:4%;display:flex;flex-direction:column;align-items:center;gap:.16em;
text-align:center;pointer-events:none;}
#crtr-box{bottom:7%;}
#crtr-top-box{top:5%;}
#crtr-root .crtr-cue{max-width:100%;text-wrap:balance;}
#crtr-root .crtr-line{display:inline;color:var(--crtr-color,#fff);font-weight:600;line-height:1.42;white-space:pre-wrap;
word-wrap:break-word;padding:.08em .44em;border-radius:.26em;background:rgba(12,12,16,var(--crtr-bg,.62));
backdrop-filter:blur(var(--crtr-backdrop-blur,0px));-webkit-backdrop-filter:blur(var(--crtr-backdrop-blur,0px));
-webkit-box-decoration-break:clone;box-decoration-break:clone;text-shadow:0 1px 3px rgba(0,0,0,.92),0 0 6px rgba(0,0,0,.72);}
#crtr-root.crtr-outline .crtr-line{
text-shadow:-1.5px -1.5px 0 #000,1.5px -1.5px 0 #000,-1.5px 1.5px 0 #000,1.5px 1.5px 0 #000,0 -1.5px 0 #000,0 1.5px 0 #000,-1.5px 0 0 #000,1.5px 0 0 #000,0 2px 5px rgba(0,0,0,.95);
-webkit-text-stroke:.45px rgba(0,0,0,.85);paint-order:stroke fill;}
#crtr-root .crtr-line.pending{color:#c9c9d4;font-style:italic;font-weight:500;}
#crtr-root .crtr-line.crtr-italic{font-style:italic;}
#crtr-root .crtr-dual-wrap{margin-top:.14em;}
#crtr-root .crtr-orig-sub{font-size:var(--crtr-dual-scale,.78em);font-weight:500;color:var(--crtr-dual-color,#e4e4e4);opacity:var(--crtr-dual-op,.92);}
#crtr-root.crtr-dual-on .crtr-orig-sub{pointer-events:auto;cursor:pointer;}
#crtr-root .crtr-w{border-radius:4px;padding:0 .06em;transition:background .12s ease;}
#crtr-root .crtr-w:hover{background:rgba(245,124,36,.36);}
#crtr-controls{position:absolute;left:50%;bottom:2.5%;transform:translateX(-50%) translateY(8px);display:flex;gap:5px;align-items:center;
padding:5px;border:1px solid rgba(255,255,255,.12);border-radius:999px;background:rgba(10,11,15,.82);box-shadow:0 8px 24px rgba(0,0,0,.32);
pointer-events:auto;opacity:0;visibility:hidden;transition:opacity .16s ease,transform .16s ease,visibility .16s ease;z-index:3;}
#crtr-root.crtr-controls-visible #crtr-controls{opacity:1;visibility:visible;transform:translateX(-50%) translateY(0);}
#crtr-controls button{min-width:34px;height:34px;border:0;border-radius:999px;background:rgba(255,255,255,.08);color:#fff;
font:650 11px system-ui,sans-serif;cursor:pointer;}
#crtr-controls button:hover{background:rgba(245,124,36,.38);}
#crtr-controls button[aria-pressed="true"]{background:#f57c24;color:#170901;}
#crtr-dict{position:absolute;left:50%;bottom:18%;transform:translateX(-50%);pointer-events:auto;display:none;min-width:200px;max-width:min(330px,86vw);
background:rgba(16,16,22,.96);color:#f4f4f7;border:1px solid rgba(245,124,36,.52);border-radius:13px;padding:11px 14px;
font:13px/1.4 system-ui,-apple-system,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.72),inset 0 1px 0 rgba(255,255,255,.07);text-align:left;z-index:2;}
#crtr-dict.open{display:block;}
#crtr-dict .crtr-dw{font-weight:700;color:#ffa454;font-size:14.5px;letter-spacing:-0.01em;}
#crtr-dict .crtr-dt{margin-top:3px;font-weight:600;color:#fff;}
#crtr-dict .crtr-dd{margin-top:5px;font-size:11.5px;color:#b8b8c6;white-space:pre-line;line-height:1.45;}
#crtr-dict .crtr-ds{margin-top:8px;display:inline-flex;align-items:center;gap:4px;background:#f57c24;color:#170901;border-radius:7px;padding:4px 9px;
font:650 11px system-ui,sans-serif;cursor:pointer;transition:background .12s ease;}
#crtr-dict .crtr-ds:hover{background:#ff9442;}
#crtr-dict .crtr-ds.saved{background:rgba(34,197,94,.16);color:#4ade80;border:1px solid rgba(74,222,128,.25);}
`;
  const PAGE_CSS = `
html.crtr-hide-orig #velocity-canvas,
html.crtr-hide-orig .libassjs-canvas,
html.crtr-hide-orig .libassjs-canvas-parent,
html.crtr-hide-orig canvas.JASSUB,
html.crtr-hide-orig .JASSUB,
html.crtr-hide-orig [class*="subtitle" i] canvas,
html.crtr-hide-orig .crtr-orig-hidden{opacity:0 !important;visibility:hidden !important;}
video.crtr-hidecue::cue{color:transparent !important;background:transparent !important;text-shadow:none !important;}
video.crtr-hidecue::-webkit-media-text-track-container{opacity:0 !important;}
`;
  const WAITING_TEXT = '⏳ Çeviri hazırlanıyor…';
  const WORD_RE = /([\p{L}\p{N}'’-]+)/gu;
  const IS_WORD_RE = /^[\p{L}\p{N}'’-]+$/u;
  const HAS_LETTER_RE = /\p{L}/u;

  let styleEl = null;
  let pageStyleEl = null;
  const parts = { host: null, shadow: null, root: null, bottom: null, top: null, dict: null, controls: null };
  let controlsTimer = 0;

  function controlButton(text, label) {
    const button = Env.el('button', '', text);
    button.type = 'button';
    button.setAttribute('aria-label', label);
    return button;
  }
  function revealControls() {
    if (!parts.root) return;
    parts.root.classList.add('crtr-controls-visible');
    clearTimeout(controlsTimer);
    controlsTimer = setTimeout(() => {
      if (parts.root) parts.root.classList.remove('crtr-controls-visible');
    }, 2200);
  }
  const wordContext = new WeakMap(); // sözcük öğesi → { en, tr }

  function ensureStyle() {
    if (styleEl && styleEl.isConnected) return;
    styleEl = Env.el('style');
    styleEl.id = 'crtr-style';
    styleEl.textContent = CSS;
    if (parts.shadow) parts.shadow.appendChild(styleEl);
  }
  function ensurePageStyle() {
    if (pageStyleEl && pageStyleEl.isConnected) return;
    pageStyleEl = Env.el('style');
    pageStyleEl.id = 'crtr-page-style';
    pageStyleEl.textContent = PAGE_CSS;
    (document.head || document.documentElement).appendChild(pageStyleEl);
  }
  function build() {
    parts.host = Env.el('div');
    parts.host.id = 'crtr-host';
    parts.shadow = parts.host.attachShadow({ mode: 'closed' });
    parts.root = Env.el('div');
    parts.root.id = 'crtr-root';
    parts.bottom = Env.el('div');
    parts.bottom.id = 'crtr-box';
    parts.top = Env.el('div');
    parts.top.id = 'crtr-top-box';
    parts.dict = Env.el('div');
    parts.dict.id = 'crtr-dict';
    parts.controls = Env.el('div');
    parts.controls.id = 'crtr-controls';
    parts.controls.setAttribute('aria-label', 'Altyazı hızlı kontrolleri');
    const tr = controlButton('TR', 'TR altyazısını aç veya kapat');
    const dual = controlButton('Çift', 'Çift altyazıyı aç veya kapat');
    const minus = controlButton('−0.5', 'Altyazıyı 0,5 saniye erkene al');
    const plus = controlButton('+0.5', 'Altyazıyı 0,5 saniye geciktir');
    const dict = controlButton('Sözlük', 'Çift altyazıda kelime sözlüğünü aç');
    tr.addEventListener('click', () => Sync.saveSettings({ enabled: !Sync.settings.enabled }));
    dual.addEventListener('click', () => Sync.saveSettings({ dual: !Sync.settings.dual }));
    minus.addEventListener('click', () => Sync.saveEpisodeSync((Number.isFinite(Sync.episode.syncDelay) ? Sync.episode.syncDelay : (Number(Sync.settings.delay) || 0)) - 0.5));
    plus.addEventListener('click', () => Sync.saveEpisodeSync((Number.isFinite(Sync.episode.syncDelay) ? Sync.episode.syncDelay : (Number(Sync.settings.delay) || 0)) + 0.5));
    dict.addEventListener('click', () => Sync.saveSettings({ dual: true }));
    parts.controls.append(tr, dual, minus, plus, dict);
    parts.root.append(parts.top, parts.bottom, parts.dict, parts.controls);
    ensureStyle();
    parts.shadow.appendChild(parts.root);
    parts.host.addEventListener('mousemove', revealControls, { passive: true });
    parts.root.addEventListener('mousemove', revealControls, { passive: true });
    parts.host.addEventListener('focusin', revealControls);
    const onWordClick = (e) => {
      if (!e.isTrusted) return; // sayfanın ürettiği sahte tıklama
      const ctx = e.target && wordContext.get(e.target);
      if (!ctx) return;
      e.preventDefault();
      e.stopPropagation();
      WordCard.open(e.target.textContent, ctx.en, ctx.tr);
    };
    parts.bottom.addEventListener('click', onWordClick);
    parts.top.addEventListener('click', onWordClick);
    WordCard.attach(parts.dict);
  }
  // Stil ve katman yoksa kurar; ilk kurulumda true döner
  function ensure() {
    if (parts.root) return false;
    ensurePageStyle();
    build();
    applyStyle(Sync.settings);
    return true;
  }
  const ready = () => !!parts.root;
  const owns = (node) => !!(parts.host && node && (node === parts.host || node === parts.root || parts.root.contains(node)));

  // Katman tam ekran öğesinin içine taşınabilir; yer değiştiyse true döner
  function mount(target) {
    if (!parts.host || parts.host.parentNode === target) return false;
    target.appendChild(parts.host);
    return true;
  }
  function hide() { if (parts.host) parts.host.style.display = 'none'; }
  // box: {x, y, w, h} ekran pikseli; fontPx: alt satır yazı boyu; position: alttan yüzde
  function place(box, fontPx, position) {
    if (parts.host) parts.host.style.display = 'block';
    Object.assign(parts.root.style, {
      display: 'block', left: box.x + 'px', top: box.y + 'px', width: box.w + 'px', height: box.h + 'px'
    });
    parts.bottom.style.fontSize = fontPx + 'px';
    parts.bottom.style.bottom = position + '%';
    parts.top.style.fontSize = (fontPx * 0.92) + 'px';
  }
  function applyStyle(s) {
    if (!parts.root) return;
    const color = (CRTR_COLORS.find((c) => c[0] === s.color) || CRTR_COLORS[0])[0];
    const font = (CRTR_FONTS.find((f) => f[0] === s.font) || CRTR_FONTS[0])[2];
    const dualColor = (CRTR_DUAL_COLORS.find((c) => c[0] === s.dualColor) || CRTR_DUAL_COLORS[0])[0];
    const dualScale = Math.max(0.6, Math.min(1.0, Number(s.dualScale) || CRTR_DEFAULTS.dualScale));
    const dualOp = Math.max(0.4, Math.min(1.0, s.dualOpacity != null ? Number(s.dualOpacity) : CRTR_DEFAULTS.dualOpacity));
    parts.root.style.setProperty('--crtr-bg', String(s.bgOpacity));
    parts.root.style.setProperty('--crtr-color', color);
    parts.root.style.setProperty('--crtr-font', font);
    parts.root.style.setProperty('--crtr-dual-scale', dualScale + 'em');
    parts.root.style.setProperty('--crtr-dual-op', String(dualOp));
    parts.root.style.setProperty('--crtr-dual-color', dualColor);
    const blur = Math.max(0, Math.min(12, Number(s.backdropBlur) || 0));
    parts.root.style.setProperty('--crtr-backdrop-blur', blur + 'px');
    parts.root.classList.toggle('crtr-outline', s.outline !== false || s.bgOpacity < 0.05);
    parts.root.classList.toggle('crtr-dual-on', !!s.dual);
    if (parts.controls) {
      const buttons = parts.controls.querySelectorAll('button');
      if (buttons[0]) buttons[0].setAttribute('aria-pressed', s.enabled ? 'true' : 'false');
      if (buttons[1]) buttons[1].setAttribute('aria-pressed', s.dual ? 'true' : 'false');
    }
  }

  // ---------------- çizim ----------------
  function clear() {
    if (!parts.root) return;
    parts.bottom.textContent = '';
    parts.top.textContent = '';
  }
  function showWaiting() {
    if (!parts.root) return;
    parts.bottom.textContent = WAITING_TEXT;
    parts.top.textContent = '';
  }
  function render(bottomIdx, topIdx) {
    if (!parts.root) return;
    fillBox(parts.bottom, bottomIdx);
    fillBox(parts.top, topIdx);
  }
  function fillBox(box, indexes) {
    box.textContent = '';
    for (const u of indexes) box.appendChild(cueNode(u));
  }
  // Konuşan renkleri: bölümde en az iki konuşan adı varsa, en çok konuşan ana rengi,
  // sonraki altı konuşan sırayla CRTR_SPEAKER_COLORS'u alır. Tabela ve şarkı satırları sayılmaz.
  let spkCache = { ep: null, map: null };
  function speakerColorMap(ep) {
    if (spkCache.ep === ep) return spkCache.map;
    const counts = new Map();
    const sp = ep.speakers || [];
    for (let u = 0; u < sp.length; u++) {
      const k = speakerKey(sp[u]);
      if (!k || (ep.kinds && ep.kinds[u] && ep.kinds[u] !== 'line')) continue;
      counts.set(k, (counts.get(k) || 0) + 1);
    }
    let map = null;
    if (counts.size >= 2) {
      const ranked = Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
      map = new Map();
      ranked.slice(1, 1 + CRTR_SPEAKER_COLORS.length).forEach(([k], i) => map.set(k, CRTR_SPEAKER_COLORS[i]));
    }
    spkCache = { ep, map };
    return map;
  }
  function speakerKey(name) { return String(name || '').trim().toLowerCase(); }
  function speakerColor(ep, u) {
    if (!Sync.settings.speakerColors || (ep.kinds && ep.kinds[u] && ep.kinds[u] !== 'line')) return '';
    const styleColor = ep.styleColors && ep.styleColors[u];
    if (styleColor) return styleColor;
    const map = speakerColorMap(ep);
    return (map && map.get(speakerKey(ep.speakers && ep.speakers[u]))) || '';
  }

  function cueNode(u) {
    const ep = Sync.episode;
    const tr = ep.tr[u];
    const orig = ep.uniq[u] || '';
    const italic = !!(ep.italics && ep.italics[u]);
    const pending = !tr && ep.status !== 'error';
    const cue = Env.el('div', 'crtr-cue');
    const color = speakerColor(ep, u);
    if (color) cue.style.setProperty('--crtr-color', color);
    cue.appendChild(Env.el('span', 'crtr-line' + (pending ? ' pending' : '') + (italic ? ' crtr-italic' : ''), tr || orig));
    if (Sync.settings.dual && tr && orig && tr !== orig) cue.appendChild(originalLine(orig, tr, italic));
    return cue;
  }
  // Çevirinin altındaki orijinal satır: her sözcüğe dokununca kelime kartı açılır
  function originalLine(orig, tr, italic) {
    const wrap = Env.el('div', 'crtr-dual-wrap');
    const line = Env.el('span', 'crtr-line crtr-orig-sub' + (italic ? ' crtr-italic' : ''));
    for (const piece of orig.split(WORD_RE)) {
      if (!piece) continue;
      if (IS_WORD_RE.test(piece) && HAS_LETTER_RE.test(piece)) {
        const w = Env.el('span', 'crtr-w', piece);
        wordContext.set(w, { en: orig, tr });
        line.appendChild(w);
      } else {
        line.appendChild(document.createTextNode(piece));
      }
    }
    wrap.appendChild(line);
    return wrap;
  }

  return { ensure, ready, owns, mount, hide, place, applyStyle, clear, showWaiting, render };
})();

// Kelime kartı: orijinal satırdaki sözcüğe dokununca anlamı gösterir, deftere ekler/çıkarır.
const WordCard = (() => {
  const TEXT = {
    searching: 'Anlam aranıyor…',
    notFound: 'Anlam bulunamadı',
    add: '+ Kelime defterine ekle',
    saved: '✓ Defterde (Kaldır)'
  };
  let card = null;
  let pausedByCard = false;
  let openSeq = 0; // her açılış yeni numara alır; eski sözcüğün geç yanıtı atılır

  const isOpen = () => !!(card && card.classList.contains('open'));
  function swallowPointer(node) {
    for (const t of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'click', 'dblclick']) {
      node.addEventListener(t, (e) => e.stopPropagation());
    }
  }
  function attach(node) {
    card = node;
    swallowPointer(card);
    card.addEventListener('click', (e) => { e.stopPropagation(); close(true); });
  }
  function close(resumeVideo) {
    if (!card) return;
    openSeq++;
    card.classList.remove('open');
    card.textContent = '';
    const v = Player.video;
    if (resumeVideo && pausedByCard && v && v.paused) {
      try { const p = v.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    }
    pausedByCard = false;
  }
  function pauseForCard() {
    if (Sync.settings.wordPause === false) return;
    const v = Player.video;
    if (!v || v.paused) return;
    try { v.pause(); pausedByCard = true; } catch (e) {}
  }

  async function open(word, en, tr) {
    if (!card || !word) return;
    const seq = ++openSeq;
    pauseForCard();
    card.textContent = '';
    const meaning = Env.el('div', 'crtr-dt', TEXT.searching);
    card.append(Env.el('div', 'crtr-dw', word), meaning);
    card.classList.add('open');
    const series = crtrCleanTitle(document.title).slice(0, 80);
    const videoTime = Player.video && Number(Player.video.currentTime);
    const time = Number.isFinite(videoTime) && videoTime >= 0 ? Math.floor(videoTime) : null;
    const res = await Env.request({ cmd: 'lookupWord', word, en: en || '', ctxTr: tr || '', series, time, save: !!en });
    if (seq !== openSeq || !isOpen()) return; // bu arada kapatıldı ya da başka sözcük açıldı
    if (!res || !res.ok) { meaning.textContent = TEXT.notFound; return; }
    meaning.textContent = res.tr || '—';
    if (Array.isArray(res.defs) && res.defs.length) card.appendChild(Env.el('div', 'crtr-dd', res.defs.join('\n')));
    card.appendChild(saveButton(res, { en: en || '', ctxTr: tr || '', series, time }));
  }
  function saveButton(res, ctx) {
    const btn = Env.el('div');
    let saved = !!res.saved;
    let inFlight = false;
    const paint = () => {
      btn.className = 'crtr-ds' + (saved ? ' saved' : '');
      btn.textContent = saved ? TEXT.saved : TEXT.add;
    };
    paint();
    btn.addEventListener('click', async (e) => {
      if (!e.isTrusted || inFlight) return;
      e.preventDefault();
      e.stopPropagation();
      inFlight = true;
      try {
        const reply = saved
          ? await Env.request({ cmd: 'removeVocab', word: res.word })
          : await Env.request({
            cmd: 'saveVocab',
            entry: { word: res.word, tr: res.tr, defs: res.defs, en: ctx.en, ctxTr: ctx.ctxTr, series: ctx.series, time: ctx.time, sl: res.sl || 'en' }
          });
        if (reply && reply.ok) { saved = !saved; paint(); }
      } finally {
        inFlight = false;
      }
    });
    return btn;
  }

  // Kartın dışına dokununca kapat
  document.addEventListener('pointerdown', (e) => {
    if (!isOpen() || card.contains(e.target)) return;
    if (e.target && e.target.classList && e.target.classList.contains('crtr-w')) return;
    close(true);
  }, true);

  return { attach, open, close, isOpen };
})();
