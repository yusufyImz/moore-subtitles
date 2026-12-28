// main.js — bağlantılar ve başlatma: periyodik video taraması, olay abonelikleri, kısayollar.
'use strict';

(() => {
  const SCAN_WITH_VIDEO_MS = 800;
  const SCAN_NO_VIDEO_MS = 2000;      // videosuz çerçevelerde (reklam, menü) daha seyrek
  const SCAN_HIDDEN_MS = 5000;
  const DELAY_LIMIT_S = 15;

  const nativeWanted = (v) => !!(Sync.settings.enabled && v && Player.fullscreenEl() === v);

  // ---------------- tarama ----------------
  function scan() {
    if (Player.setVideo(Player.pickVideo()) && Player.video) Sync.resync(); // çeviri güncellemeleri video çerçevesine gider
    const v = Player.video;
    if (!v) { Overlay.hide(); Player.stop(); return; }
    Player.restoreResume();
    Overlay.ensure();
    Hide.ensureObserver(Hide.playerContainer());
    Hide.queueSweep();
    Player.start();
    NativeTrack.sync(v, nativeWanted(v));
    Hide.apply(v);
  }
  let scanTimer = 0;
  function scheduleScan() {
    clearTimeout(scanTimer);
    const gap = Player.video ? SCAN_WITH_VIDEO_MS : (document.visibilityState === 'hidden' ? SCAN_HIDDEN_MS : SCAN_NO_VIDEO_MS);
    scanTimer = setTimeout(() => { scan(); scheduleScan(); }, gap);
  }

  // ---------------- olaylar ----------------
  function onSettingsChanged(s) {
    Overlay.applyStyle(s);
    Player.invalidate();
    Player.invalidateLayout();
    NativeTrack.markDirty();
    const v = Player.video;
    if (!v) return;
    NativeTrack.sync(v, nativeWanted(v));
    Hide.apply(v);
  }
  function onEpisode(kind) {
    Player.onEpisode(kind);
    NativeTrack.onEpisode(kind);
  }
  function onFullscreen() {
    Player.invalidateLayout();
    Player.invalidate();
    scan();
  }

  // ---------------- masaüstü kısayolları (Alt+T, Alt+D, Alt+[ ], Alt+0, Esc) ----------------
  const inTextField = (t) => {
    const tag = (t && t.tagName) || '';
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || !!(t && t.isContentEditable);
  };
  function shiftDelay(delta) {
    const current = Number.isFinite(Sync.episode.syncDelay) ? Sync.episode.syncDelay : (Sync.settings.delay || 0);
    const next = +((current + delta).toFixed(1));
    Sync.saveEpisodeSync(Math.max(-DELAY_LIMIT_S, Math.min(DELAY_LIMIT_S, next)));
  }
  function onKey(e) {
    if (!e.isTrusted) return; // sayfanın ürettiği sahte tuş olayı
    if (e.key === 'Escape' && WordCard.isOpen()) { WordCard.close(true); return; }
    if (!Player.video || !e.altKey || e.ctrlKey || e.metaKey || inTextField(e.target)) return;
    const s = Sync.settings;
    const k = e.key.toLowerCase();
    let action = null;
    if (k === 't') action = () => Sync.saveSettings({ enabled: !s.enabled });
    else if (k === 'd') action = () => Sync.saveSettings({ dual: !s.dual });
    else if (k === 'r') action = () => {
      const uIdx = Player.activeCueIdx();
      if (uIdx >= 0 && Sync.episode.gen >= 0) Env.request({ cmd: 'retranslateCue', uIdx, gen: Sync.episode.gen });
    };
    else if (k === 's') action = () => Sync.saveSettings({ hideSongs: !s.hideSongs });
    else if (k === 'h') action = () => Sync.saveSettings({ hideOriginal: !s.hideOriginal });
    else if (e.key === '[' || e.code === 'BracketLeft') action = () => shiftDelay(-0.5);
    else if (e.key === ']' || e.code === 'BracketRight') action = () => shiftDelay(0.5);
    else if (e.key === '0') action = () => Sync.saveEpisodeSync(0);
    if (!action) return;
    e.preventDefault();
    action();
  }

  Sync.onSettings(onSettingsChanged);
  Sync.onEpisode(onEpisode);
  Env.onRuntime('jumpCue', (msg) => { Player.seekToCue(msg.time); });
  document.addEventListener('fullscreenchange', onFullscreen, true);
  document.addEventListener('webkitfullscreenchange', onFullscreen, true);
  document.addEventListener('keydown', onKey);
  document.addEventListener('DOMContentLoaded', scan);
  scheduleScan();
})();
