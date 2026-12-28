// hide.js — Crunchyroll'un kendi altyazısını gizleme.
// DOM'daki metin satırları (orijinal altyazıyla eşleşenler), oynatıcının altyazı tuvali,
// videonun kendi metin izleri ve ::cue görünümü.
'use strict';

const Hide = (() => {
  const SWEEP_MIN_GAP_MS = 150;   // tarama en sık bu aralıkla (DOM çok değişse de)
  const FULL_EVERY_MS = 2000;     // güvenlik için tam tarama aralığı
  const DIRTY_MAX = 200;          // bundan çok değişen düğümde tam tarama
  const FULL_BUDGET = 4000;       // tam taramada en çok bakılan metin düğümü
  const PART_BUDGET = 1500;       // kısmi taramada
  const SKIP_PARENTS = 'button,a,input,select,[role="button"],[role="menu"],[role="menuitem"],[role="dialog"],[role="listbox"]';

  const on = () => !!(Sync.settings.enabled && Sync.settings.hideOriginal);

  // ---------------- orijinal satır sözlüğü ----------------
  const norm = (t) => String(t || '').toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
  const lines = { gen: -2, set: new Set(), all: '' };
  function rebuildLines() {
    const ep = Sync.episode;
    const whole = [];
    lines.set = new Set();
    for (const s of ep.uniq) {
      const ns = norm(s);
      if (!ns) continue;
      whole.push(ns);
      lines.set.add(ns);
      for (const part of String(s).split('\n')) {
        const np = norm(part);
        if (np) lines.set.add(np);
      }
    }
    lines.all = '\n' + whole.join('\n') + '\n';
    lines.gen = ep.gen;
  }
  // Tam satır ya da (en az iki sözcüklük) bir satırın parçası mı?
  const isOriginal = (t) => lines.set.has(t) || (t.length >= 10 && t.indexOf(' ') >= 0 && lines.all.includes(t));
  const isOriginalBlock = (t) => !!t && (lines.set.has(t) || (t.length >= 10 && lines.all.includes(t)));

  // ---------------- tarama ----------------
  function playerContainer() {
    const v = Player.video;
    if (!v) return null;
    let c = v.parentElement;
    for (let i = 0; i < 6 && c && c.parentElement && c !== document.body; i++) c = c.parentElement;
    return c || null;
  }
  const outside = (r, vr) => r.right < vr.left || r.left > vr.right || r.bottom < vr.top || r.top > vr.bottom;
  // Eşleşen metnin, yalnızca altyazı metni taşıyan en dış kabını gizler
  function checkTextNode(node, container, vr) {
    const parent = node.parentElement;
    if (!parent || parent.classList.contains('crtr-orig-hidden') || Overlay.owns(parent)) return;
    const t = norm(node.data);
    if (t.length < 4 || !isOriginal(t)) return;
    if (parent.closest(SKIP_PARENTS)) return;
    if (outside(parent.getBoundingClientRect(), vr)) return;
    const v = Player.video;
    let target = parent;
    while (target.parentElement && target.parentElement !== container && !target.parentElement.contains(v)) {
      if (!isOriginalBlock(norm(target.parentElement.textContent))) break;
      target = target.parentElement;
    }
    target.classList.add('crtr-orig-hidden');
  }
  // Düğümün altındaki metinlere bakar; kalan bütçeyi döner
  function walk(node, container, vr, budget) {
    if (node.nodeType === 3) { checkTextNode(node, container, vr); return budget - 1; }
    if (node.nodeType !== 1 || Overlay.owns(node)) return budget;
    if (!node.firstElementChild) { // yalnızca metin içeren küçük düğüm: yürüyücüye gerek yok
      for (let c = node.firstChild; c && budget > 0; c = c.nextSibling) {
        if (c.nodeType === 3) { budget--; checkTextNode(c, container, vr); }
      }
      return budget;
    }
    const tw = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
    let n;
    while (budget > 0 && (n = tw.nextNode())) { budget--; checkTextNode(n, container, vr); }
    return budget;
  }

  // Gözlemci yalnızca değişen düğümleri not eder; tarama onlara bakar
  const dirty = new Set();
  let dirtyOverflow = true;
  let lastFullAt = 0;
  function sweep() {
    const v = Player.video;
    if (!on() || !v || !Sync.episode.uniq.length) { dirty.clear(); return; }
    const container = playerContainer();
    if (!container) return;
    ensureObserver(container);
    const genChanged = lines.gen !== Sync.episode.gen;
    const full = dirtyOverflow || genChanged || performance.now() - lastFullAt > FULL_EVERY_MS;
    if (genChanged) rebuildLines();
    const vr = v.getBoundingClientRect();
    if (vr.width < 50) return;
    if (full) {
      walk(container, container, vr, FULL_BUDGET);
      lastFullAt = performance.now();
      Env.perf.fullSweeps++;
    } else {
      let budget = PART_BUDGET;
      for (const node of dirty) {
        if (budget <= 0) break;
        if (node.isConnected && container.contains(node)) budget = walk(node, container, vr, budget);
      }
    }
    dirty.clear();
    dirtyOverflow = false;
  }
  let sweepQueued = false;
  let lastSweepAt = 0;
  function runSweep() {
    requestAnimationFrame(() => {
      sweepQueued = false;
      lastSweepAt = performance.now();
      sweep();
      const dt = performance.now() - lastSweepAt;
      const perf = Env.perf;
      perf.sweeps++;
      perf.sweepMs += dt;
      if (dt > perf.sweepMax) perf.sweepMax = dt;
    });
  }
  function queueSweep() {
    if (sweepQueued) return;
    sweepQueued = true;
    const wait = Math.max(0, SWEEP_MIN_GAP_MS - (performance.now() - lastSweepAt));
    if (wait) setTimeout(runSweep, wait); else runSweep();
  }

  // Gözlemci tüm sayfayı değil oynatıcı kabını izler; kap değişirse yeniden bağlanır
  let observer = null;
  let observed = null;
  function onMutations(muts) {
    if (!on() || !Sync.episode.uniq.length) return;
    let any = false;
    for (const m of muts) {
      if (Overlay.owns(m.target)) continue;
      any = true;
      if (dirtyOverflow) continue;
      if (m.type === 'characterData') dirty.add(m.target);
      else for (const a of m.addedNodes) dirty.add(a);
      if (dirty.size > DIRTY_MAX) { dirtyOverflow = true; dirty.clear(); }
    }
    if (any) queueSweep();
  }
  function ensureObserver(container) {
    const target = container || playerContainer() || document.body;
    if (!target || (observer && observed === target)) return;
    if (observer) observer.disconnect();
    else observer = new MutationObserver(onMutations);
    observed = target;
    dirtyOverflow = true;
    observer.observe(target, { childList: true, subtree: true, characterData: true });
  }

  // ---------------- tuval, metin izleri, ::cue ----------------
  function setTrackModes(v, hide) {
    try {
      for (const tt of v.textTracks) {
        if (NativeTrack.owns(tt)) continue;
        if (hide && tt.mode === 'showing') { tt.mode = 'hidden'; tt.__crtrHidden = true; }
        else if (!hide && tt.__crtrHidden) { tt.mode = 'showing'; tt.__crtrHidden = false; }
      }
    } catch (e) {}
  }
  function watchTracks(v) {
    if (v.__crtrTT) return;
    v.__crtrTT = true;
    try { v.textTracks.addEventListener('change', () => apply(Player.video)); } catch (e) {}
  }
  function restoreAll() {
    canvasKey = '';
    document.querySelectorAll('.crtr-orig-hidden').forEach((c) => c.classList.remove('crtr-orig-hidden'));
  }
  // Görüntü alanı (siyah bantlar hariç)
  function pictureBox(v) {
    const r = v.getBoundingClientRect();
    const box = { left: r.left, top: r.top, width: r.width, height: r.height };
    if (v.videoWidth && v.videoHeight && r.width && r.height) {
      const ar = v.videoWidth / v.videoHeight;
      if (r.width / r.height > ar) { const w = r.height * ar; box.left = r.left + (r.width - w) / 2; box.width = w; }
      else { const h = r.width / ar; box.top = r.top + (r.height - h) / 2; box.height = h; }
    }
    box.right = box.left + box.width;
    box.bottom = box.top + box.height;
    return box;
  }
  // Görüntünün en az yarısını kaplayan geniş tuval oynatıcının altyazı katmanıdır
  let canvasKey = '';
  function hideSubtitleCanvases(v) {
    const vr = pictureBox(v);
    const area = vr.width * vr.height;
    if (area <= 0) return;
    const canvases = document.getElementsByTagName('canvas');
    const key = canvases.length + '|' + [vr.left, vr.top, vr.width, vr.height].map(Math.round).join(',');
    if (key === canvasKey) return; // tuvaller ve alan aynı: tekrar bakmaya gerek yok
    canvasKey = key;
    for (const c of canvases) {
      if (Overlay.owns(c)) continue;
      const r = c.getBoundingClientRect();
      const ix = Math.max(0, Math.min(r.right, vr.right) - Math.max(r.left, vr.left));
      const iy = Math.max(0, Math.min(r.bottom, vr.bottom) - Math.max(r.top, vr.top));
      if (ix * iy > 0.5 * area && r.width >= vr.width * 0.8) c.classList.add('crtr-orig-hidden');
    }
  }
  function apply(v) {
    const hide = on();
    document.documentElement.classList.toggle('crtr-hide-orig', hide);
    if (!v) return;
    // Kendi yerel izimiz görünürken ::cue gizlenmez (o da ::cue ile çizilir)
    v.classList.toggle('crtr-hidecue', hide && !NativeTrack.isShowingOn(v));
    watchTracks(v);
    setTrackModes(v, hide);
    if (!hide) { restoreAll(); return; }
    hideSubtitleCanvases(v);
  }

  return { queueSweep, ensureObserver, playerContainer, apply };
})();
