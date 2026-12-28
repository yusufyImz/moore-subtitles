// player.js — videoyu bulma, katmanı konumlama, çizim döngüsü, ilk satırları bekleme,
// arka plana konum/öncelik bildirme ve sıradaki bölüm isteği.
'use strict';

const Player = (() => {
  const LAYOUT_EVERY_MS = 250;      // boyut değişmese de en geç bu aralıkla ölç
  const POS_EVERY_MS = 2000;        // çeviri sürerken konum bildirimi
  const PRIO_RETRY_MS = 10000;      // aynı satır için öncelik isteği aralığı
  const WAIT_MAX_MS = 8000;         // ilk satırları en çok bu kadar bekle
  const WAIT_CHECK_MS = 250;
  const WAIT_LOOKAHEAD_S = 2.5;     // sıradaki satır bu kadar yakınsa onu da bekle
  const RESUME_TTL_MS = 90000;
  const RESUME_TRIES = 4;
  const RESUME_KEY = '__crtr_resume';

  let video = null;
  let rafId = 0;
  let renderKey = '';               // '' = yeniden çiz; 'off' / 'wait' / görünen satırlar
  let lastTickT = -1;
  let lastPosAt = 0;
  let lastCueIdx = -1;
  const prioSentAt = new Map();
  const layout = { dirty: true, ok: false, at: 0, key: '' };

  // ---------------- video ve tam ekran ----------------
  function pickVideo() {
    let best = null;
    let bestArea = 0;
    for (const v of document.querySelectorAll('video')) {
      const r = v.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) { bestArea = area; best = v; }
    }
    return best;
  }
  const fullscreenEl = () => document.fullscreenElement || document.webkitFullscreenElement || null;
  // Tam ekran öğesi video/iframe değilse katman onun içine taşınır
  function mountTarget() {
    const fe = fullscreenEl();
    return fe && fe.tagName !== 'VIDEO' && fe.tagName !== 'IFRAME' ? fe : document.documentElement;
  }
  function onSeeking() {
    if (!video) return;
    invalidate();
    lastTickT = -1;
    if (Sync.episode.status !== 'translating') return;
    lastPosAt = performance.now();
    Env.send({ cmd: 'pos', t: video.currentTime });
    prioritizeMissing(Sync.activeAt(playbackTime()));
  }
  // Yeni bir video seçildiyse true döner
  function setVideo(v) {
    if (v === video) return false;
    if (video) try { video.removeEventListener('seeking', onSeeking); } catch (e) {}
    video = v;
    if (video) try { video.addEventListener('seeking', onSeeking, { passive: true }); } catch (e) {}
    invalidate();
    invalidateLayout();
    lastTickT = -1;
    watchSize(v);
    return true;
  }
  const delay = () => Sync.settings.delay || 0;
  const playbackTime = () => Math.max(0, video.currentTime - delay());

  // ---------------- yerleşim ----------------
  let sizeObserver = null;
  let observedVideo = null;
  function watchSize(v) {
    if (observedVideo === v) return;
    observedVideo = v;
    try {
      if (!sizeObserver && typeof ResizeObserver === 'function') sizeObserver = new ResizeObserver(invalidateLayout);
      if (sizeObserver) { sizeObserver.disconnect(); if (v) sizeObserver.observe(v); }
    } catch (e) {}
  }
  function invalidateLayout() { layout.dirty = true; layout.key = ''; }
  window.addEventListener('resize', invalidateLayout, { passive: true });
  window.addEventListener('scroll', invalidateLayout, { passive: true, capture: true });
  window.addEventListener('orientationchange', invalidateLayout, { passive: true });

  // Görüntünün kutu içindeki gerçek alanı (siyah bantlar hariç)
  function pictureRect(r, vw, vh) {
    const box = { x: r.left, y: r.top, w: r.width, h: r.height };
    if (!vw || !vh) return box;
    const ar = vw / vh;
    if (r.width / r.height > ar) { const w = r.height * ar; box.x += (r.width - w) / 2; box.w = w; }
    else { const h = r.width / ar; box.y += (r.height - h) / 2; box.h = h; }
    return box;
  }
  // Katmanın alanı ve yazı boyu. anchor: image = görüntü üstü, screen = alttaki boş bant, auto = bant büyükse bant
  function computePlacement(r, vw, vh, s) {
    if (r.width < 80 || r.height < 60) return null;
    const pic = pictureRect(r, vw, vh);
    if (!vw || !vh) return { box: pic, fontBase: r.height };
    const bottomBand = (r.top + r.height) - (pic.y + pic.h);
    const bigBand = (r.height - pic.h) > pic.h * 0.5;
    const useBand = s.anchor === 'screen' || (s.anchor === 'auto' && bigBand);
    if (!useBand) return { box: pic, fontBase: pic.h };
    if (bottomBand > 60) {
      return { box: { x: pic.x, y: pic.y + pic.h, w: pic.w, h: bottomBand }, fontBase: Math.max(pic.h, bottomBand * 0.5) };
    }
    // Bant dar: yatayda görüntü, dikeyde tüm kutu
    return { box: { x: pic.x, y: r.top, w: pic.w, h: r.height }, fontBase: pic.h };
  }
  const fontPx = (base, scale) => Math.max(15, Math.min(72, base * 0.052)) * scale;

  function measure() {
    const s = Sync.settings;
    const placement = computePlacement(video.getBoundingClientRect(), video.videoWidth, video.videoHeight, s);
    if (!placement) { Overlay.hide(); layout.key = ''; return false; }
    const { box } = placement;
    const px = fontPx(placement.fontBase, s.fontScale);
    const key = [box.x, box.y, box.w, box.h, px, s.position].map((n) => Math.round(n)).join(',');
    if (key !== layout.key) {
      layout.key = key;
      Overlay.place(box, px, s.position);
    }
    return true;
  }
  function measureIfDue() {
    const now = performance.now();
    if (!layout.dirty && now - layout.at <= LAYOUT_EVERY_MS) return;
    layout.dirty = false;
    layout.at = now;
    layout.ok = measure();
    Env.perf.layouts++;
    Env.perf.layoutMs += performance.now() - now;
  }

  // ---------------- ilk satırları bekleme (isteğe bağlı) ----------------
  // Çeviri başlarken o anki satır hazır değilse video en çok 8 sn duraklatılır; bölüm başına bir kez.
  // Yalnızca eklentinin kendi duraklattığı video yeniden başlatılır.
  const wait = { hold: null, doneGen: -1, checkedAt: 0 };
  function neededLines(t) {
    const a = Sync.activeAt(t);
    const now = a.bot.concat(a.top);
    if (now.length) return now;
    const cues = Sync.episode.cues;
    for (let i = 0; i < cues.length && i < 4000; i++) {
      if (cues[i][0] >= t) return cues[i][0] - t <= WAIT_LOOKAHEAD_S ? [cues[i][2]] : [];
    }
    return [];
  }
  const allTranslated = (idx) => idx.every((i) => Sync.episode.tr[i]);
  function endWait(reason) {
    const hold = wait.hold;
    wait.hold = null;
    invalidate();
    if (hold && video && video.paused && hold.video === video) {
      try { const p = video.play(); if (p && p.catch) p.catch(() => {}); } catch (e) {}
    }
    if (reason) Env.send({ cmd: 'note', msg: 'İlk satırlar beklendi: ' + reason });
  }
  // Beklemedeyken true döner (bu karede çizim yapılmaz)
  function holdWaiting() {
    const hold = wait.hold;
    const ep = Sync.episode;
    if (hold.gen !== ep.gen || hold.video !== video || !video.paused) { endWait(''); return false; } // kullanıcı oynattı vb.
    const ready = ep.status !== 'translating' || allTranslated(hold.idx);
    const late = performance.now() - hold.at > WAIT_MAX_MS;
    if (ready || late) { endWait(ready ? 'çeviri geldi' : 'süre doldu'); return false; }
    if (renderKey !== 'wait') { Overlay.showWaiting(); renderKey = 'wait'; }
    return true;
  }
  function maybeStartWait(t) {
    const ep = Sync.episode;
    if (!Sync.settings.waitFirst || ep.status !== 'translating' || wait.doneGen === ep.gen) return false;
    if (video.paused || video.ended || video.readyState < 2) return false;
    const now = performance.now();
    if (now - wait.checkedAt < WAIT_CHECK_MS) return false;
    wait.checkedAt = now;
    const idx = neededLines(t);
    if (!idx.length || allTranslated(idx)) return false;
    wait.doneGen = ep.gen;
    wait.hold = { gen: ep.gen, video, at: now, idx };
    try { video.pause(); } catch (e) { wait.hold = null; return false; }
    return true;
  }
  const waitingFirst = (t) => (wait.hold ? holdWaiting() : maybeStartWait(t));

  // ---------------- sıradaki bölüm isteği ----------------
  // Bölümün yarısı geçilince ve çeviri hazırken sayfa betiğinden bir kez istenir; pil düşükse istenmez.
  let battery = null;
  try { if (navigator.getBattery) navigator.getBattery().then((b) => { battery = b; }, () => {}); } catch (e) {}
  const lowBattery = () => !!(battery && !battery.charging && battery.level < 0.2);
  let nextAskedFor = '';
  function maybeAskNext() {
    const ep = Sync.episode;
    if (nextAskedFor === location.pathname || !Sync.settings.prefetchNext || ep.status !== 'ready' || !ep.total) return;
    const d = video.duration;
    if (!(d > 120) || !isFinite(d) || video.currentTime < d * 0.5) return;
    nextAskedFor = location.pathname;
    if (lowBattery()) { Env.send({ cmd: 'note', msg: 'Sıradaki bölüm: pil %20\'nin altında, önceden çevrilmedi' }); return; }
    Env.toPage('prefetchNext');
  }

  // ---------------- arka plana bildirimler ----------------
  function reportPosition() {
    const now = performance.now();
    if (Sync.episode.status !== 'translating' || now - lastPosAt <= POS_EVERY_MS) return;
    lastPosAt = now;
    Env.send({ cmd: 'pos', t: video.currentTime });
  }
  // Ekrandaki satırın çevirisi yoksa öne alınmasını iste
  function prioritizeMissing(active) {
    const ep = Sync.episode;
    if (ep.status !== 'translating' || !ep.cues.length) return;
    const now = performance.now();
    if (prioSentAt.size > 300) prioSentAt.clear();
    for (const u of active.bot.concat(active.top)) {
      if (ep.tr[u]) continue;
      const last = prioSentAt.get(u);
      if (last != null && now - last <= PRIO_RETRY_MS) continue;
      prioSentAt.set(u, now);
      Env.send({ cmd: 'prioritizeCue', uIdx: u, pos: video.currentTime });
    }
  }

  // ---------------- çizim döngüsü ----------------
  function renderActive(active) {
    if (active.bot.length) lastCueIdx = active.bot[active.bot.length - 1];
    else if (active.top.length) lastCueIdx = active.top[0];
    Overlay.render(active.bot, active.top);
    prioritizeMissing(active);
    Env.perf.renders++;
    Hide.queueSweep();
  }
  function frame() {
    if (!video || !Overlay.ready()) return;
    if (Overlay.mount(mountTarget())) invalidateLayout();
    measureIfDue();
    if (!layout.ok) return;
    const s = Sync.settings;
    const ep = Sync.episode;
    if (!s.enabled || !ep.cues.length) {
      if (renderKey !== 'off') { Overlay.clear(); renderKey = 'off'; }
      return;
    }
    const t = playbackTime();
    if ((wait.hold || s.waitFirst) && waitingFirst(t)) return;
    if (t === lastTickT && renderKey && ep.status !== 'translating') return; // duruyor ve değişen yok
    lastTickT = t;
    maybeAskNext();
    const active = Sync.activeAt(t);
    const key = ep.gen + ':' + (s.dual ? '1' : '0') + ':' + active.bot.join(',') + '|' + active.top.join(',');
    if (key !== renderKey) { renderKey = key; renderActive(active); }
    else if (ep.status === 'translating') prioritizeMissing(active);
    reportPosition();
  }
  function tick() {
    rafId = requestAnimationFrame(tick);
    const t0 = performance.now();
    frame();
    const dt = performance.now() - t0;
    const perf = Env.perf;
    perf.ticks++;
    perf.tickMs += dt;
    if (dt > perf.tickMax) perf.tickMax = dt;
  }
  function start() { if (!rafId) rafId = requestAnimationFrame(tick); }
  function stop() { if (rafId) { cancelAnimationFrame(rafId); rafId = 0; } }
  function invalidate() { renderKey = ''; }

  function onEpisode(kind) {
    invalidate();
    if (kind === 'reset') { lastCueIdx = -1; prioSentAt.clear(); }
  }

  // ---------------- menü kumandaları ----------------
  // Ekrandaki (yoksa son görülen) satırın sırası; yoksa -1
  function activeCueIdx() {
    const ep = Sync.episode;
    if (video && ep.cues.length) {
      const a = Sync.activeAt(playbackTime());
      if (a.bot.length) return a.bot[a.bot.length - 1];
      if (a.top.length) return a.top[0];
    }
    return lastCueIdx >= 0 && lastCueIdx < ep.uniq.length ? lastCueIdx : -1;
  }
  function seekToCue(time) {
    if (!video || typeof time !== 'number') return;
    try { video.currentTime = Math.max(0, time + delay()); } catch (e) {}
    invalidate();
  }
  // Sayfa yenilenince menünün kaydettiği konuma dön (kısa süreli, birkaç deneme)
  function saveResume() {
    if (!video) return;
    try {
      sessionStorage.setItem(RESUME_KEY, JSON.stringify({ p: location.pathname, t: video.currentTime, at: Date.now(), n: 0 }));
    } catch (e) {}
  }
  function restoreResume() {
    let r = null;
    try { r = JSON.parse(sessionStorage.getItem(RESUME_KEY) || 'null'); } catch (e) {}
    if (!r || !video) return;
    const drop = () => { try { sessionStorage.removeItem(RESUME_KEY); } catch (e) {} };
    if (r.p !== location.pathname || Date.now() - r.at > RESUME_TTL_MS || r.n > RESUME_TRIES) { drop(); return; }
    if (video.readyState < 1 || !(video.duration > 0)) return;
    if (Math.abs(video.currentTime - r.t) <= 3) { drop(); return; }
    try { video.currentTime = r.t; } catch (e) {}
    r.n++;
    try { sessionStorage.setItem(RESUME_KEY, JSON.stringify(r)); } catch (e) {}
  }

  return {
    get video() { return video; },
    pickVideo, setVideo, fullscreenEl, start, stop, invalidate, invalidateLayout, onEpisode,
    activeCueIdx, seekToCue, saveResume, restoreResume
  };
})();
