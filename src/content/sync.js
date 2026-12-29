// sync.js — ayarlar ve bölümün altyazı durumu; arka planla eşitleme.
// Ayar değişikliği ve bölüm olayları abonelere duyurulur (bağlantılar main.js'te kurulur).
'use strict';

const Sync = (() => {
  // ---------------- ayarlar ----------------
  let settings = crtrMergeSettings(null);
  let settingsSig = '';
  const settingsListeners = [];
  function onSettings(fn) { settingsListeners.push(fn); }
  function notifySettings() {
    for (const fn of settingsListeners) { try { fn(settings); } catch (e) { Env.warn(e); } }
  }

  // Sayfa betiği bu bayrakları localStorage'dan okur (ayar değil, yalnızca açık/kapalı)
  function setFlag(key, on) {
    try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) {}
  }
  function writePageFlags() {
    const on = !!settings.enabled;
    setFlag('__crtr_blank', on && settings.hideOriginal);
    setFlag('__crtr_clean', on && settings.cleanStream === true); // yazısız yayın: açıkça açılmadıkça kapalı
    setFlag('__crtr_next', on && settings.prefetchNext === true); // sıradaki bölüm isteği
    try { localStorage.removeItem('__crtr_auth'); } catch (e) {} // eski sürümlerden kalan anahtar
  }

  function applySettings(saved, force) {
    const next = crtrMergeSettings(saved);
    const sig = JSON.stringify(next);
    if (!force && sig === settingsSig) return;
    settingsSig = sig;
    settings = next;
    writePageFlags();
    notifySettings();
  }
  // Depodan oku: geri çağırmalı ve sözlü API'nin ikisini de destekler (imza aynıysa tekrar uygulanmaz)
  function reloadSettings(force) {
    let first = !!force;
    const take = (r) => {
      try { void chrome.runtime.lastError; } catch (e) {}
      applySettings(r && r.settings, first);
      first = false;
    };
    try {
      const p = chrome.storage.local.get('settings', take);
      if (p && typeof p.then === 'function') p.then(take, () => {});
    } catch (e) {}
  }
  // Kayıtlı ayarları bir kez okur (geri çağırma ya da söz, hangisi önce gelirse); okunamazsa null
  function readStoredSettings(cb) {
    let done = false;
    const once = (r) => {
      if (done) return;
      done = true;
      try { void chrome.runtime.lastError; } catch (e) {}
      cb(r && r.settings && typeof r.settings === 'object' ? r.settings : null);
    };
    try {
      const p = chrome.storage.local.get('settings', once);
      if (p && typeof p.then === 'function') p.then(once, () => once(null));
    } catch (e) { once(null); }
  }
  // Yalnızca değişen anahtarlar kayıtlı ayarların üzerine yazılır: başka sekmede/menüde yapılan
  // ve bu sekmenin henüz duymadığı değişiklikler korunur
  function saveSettings(patch) {
    applySettings(Object.assign({}, settings, patch), true);
    readStoredSettings((stored) => {
      const next = crtrMergeSettings(Object.assign({}, stored || settings, patch));
      try {
        const p = chrome.storage.local.set({ settings: next });
        if (p && p.catch) p.catch(() => {});
      } catch (e) {}
      applySettings(next, false);
    });
  }
  function saveEpisodeSync(value) {
    const n = Number(value);
    if (value == null || value === '' || !Number.isFinite(n)) return Promise.resolve({ ok: false, error: 'Senkron değeri geçersiz' });
    const delay = Math.round(Math.max(-15, Math.min(15, n)) * 10) / 10;
    if (episode.gen < 0) { saveSettings({ delay }); return Promise.resolve({ ok: true, delay }); }
    if (!episode.syncSeriesKey || !episode.syncEpisodeId) {
      saveSettings({ delay });
      return Promise.resolve({ ok: true, delay });
    }
    const target = episode;
    const previous = target.syncDelay;
    target.syncDelay = delay;
    notifyEpisode('sync');
    return Env.request({ cmd: 'setEpisodeSync', delay, seriesKey: target.syncSeriesKey, episodeId: target.syncEpisodeId }).then((res) => {
      if (res && res.ok) return res;
      if (episode === target) episode.syncDelay = previous;
      notifyEpisode('sync');
      Env.warn((res && res.error) || 'Bölüm senkronu kaydedilemedi');
      return res || { ok: false, error: 'Bölüm senkronu kaydedilemedi' };
    });
  }

  // Telefonda menü ayrı sekmede açılır; bu sırada bölüm sekmesi dondurulup değişiklik olayını
  // kaçırabilir. Sekmeye dönünce ayarlar depodan yeniden okunur.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reloadSettings(false); });
  window.addEventListener('pageshow', () => reloadSettings(false));
  window.addEventListener('focus', () => reloadSettings(false));
  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.settings && changes.settings.newValue) applySettings(changes.settings.newValue, false);
    });
  } catch (e) {}
  reloadSettings(true);

  // ---------------- bölüm durumu ----------------
  // cues: [başlangıç, bitiş, benzersiz satır sırası, üstte mi (1)] — başlangıca göre sıralı
  const dbg = { log: [], cands: [], gem: { has: false, model: '' }, gstat: null, styles: '' };
  let episode = makeEpisode({ gen: -1, status: 'wait' });
  const episodeListeners = [];
  function onEpisode(fn) { episodeListeners.push(fn); }
  function notifyEpisode(kind) {
    for (const fn of episodeListeners) { try { fn(kind); } catch (e) { Env.warn(e); } }
  }

  function makeEpisode(m) {
    const uniq = Array.isArray(m.uniq) ? m.uniq : [];
    return {
      gen: m.gen,
      uniq,
      kinds: m.kinds || [],
      italics: m.italics || [],
      speakers: m.speakers || [],
      styleColors: m.styleColors || [],
      syncDelay: Number.isFinite(m.syncDelay) ? m.syncDelay : undefined,
      syncSeriesKey: m.syncSeriesKey || '',
      syncEpisodeId: m.syncEpisodeId || '',
      subLang: m.subLang || '',
      cues: Array.isArray(m.cues) ? m.cues : [],
      tr: Array.isArray(m.tr) ? m.tr.slice() : new Array(uniq.length).fill(null),
      done: m.done || 0,
      total: m.total || 0,
      status: m.status || 'translating',
      failed: 0,
      source: m.source || '',
      engine: m.engine || '',
      rawCount: m.rawCount || 0,
      page: typeof m.page === 'string' ? m.page : '',
      maxEnd: runningMaxEnd(Array.isArray(m.cues) ? m.cues : [])
    };
  }
  // maxEnd[i]: cues[0..i] içindeki en geç bitiş; geriye tarama bu değer t'yi geçmeyince durur
  function runningMaxEnd(cues) {
    const out = new Array(cues.length);
    let m = -Infinity;
    for (let i = 0; i < cues.length; i++) { m = Math.max(m, cues[i][1]); out[i] = m; }
    return out;
  }
  // Bölüm başka bir /watch/ sayfasına aitse (SPA geçişi, yeniden yükleme) yenisi gelene kadar çizilmez
  const watchId = (u) => ((/\/watch\/([A-Z0-9]{6,24})(?:[/?#]|$)/i.exec(String(u || '')) || [])[1] || '').toUpperCase();
  function stalePage() {
    const a = watchId(episode.page);
    const b = watchId(location.pathname);
    return !!(a && b && a !== b);
  }
  function applyDbg(m) {
    if (Array.isArray(m.log)) dbg.log = m.log;
    if (Array.isArray(m.cands)) dbg.cands = m.cands;
    if (m.gem) dbg.gem = m.gem;
    if (m.gstat && typeof m.gstat === 'object') dbg.gstat = m.gstat;
    if (typeof m.styles === 'string') dbg.styles = m.styles;
  }
  function applyReset(m) {
    episode = makeEpisode(m);
    applyDbg(m);
    notifyEpisode('reset');
  }
  function applyTr(m) {
    if (m.gen !== episode.gen || !Array.isArray(m.items)) return;
    for (const [i, text] of m.items) episode.tr[i] = text;
    episode.done = m.done;
    episode.total = m.total;
    notifyEpisode('tr');
  }
  function applyStatus(m) {
    if (m.gen !== episode.gen) return;
    episode.status = m.status;
    episode.failed = m.failed;
    notifyEpisode('status');
  }
  // Sekme arka plandayken kaçan güncellemeleri arka plandaki durumdan tamamla
  function mergeSnapshot(res) {
    if (!Array.isArray(res.tr) || res.tr.length !== episode.tr.length) return;
    let changed = false;
    let statusChanged = false;
    res.tr.forEach((t, i) => { if (t && t !== episode.tr[i]) { episode.tr[i] = t; changed = true; } });
    if (typeof res.done === 'number' && res.done !== episode.done) { episode.done = res.done; statusChanged = true; }
    if (typeof res.total === 'number' && res.total !== episode.total) { episode.total = res.total; statusChanged = true; }
    if (res.status && res.status !== episode.status) { episode.status = res.status; statusChanged = true; }
    if (changed || statusChanged) notifyEpisode(changed ? 'tr' : 'status');
  }
  // Kuşak numaraları artarak gider: eski kuşaktan gelen durum yeni bölümü ezmez
  const olderGen = (gen) => typeof gen === 'number' && gen < episode.gen;
  function resync() {
    Env.request({ cmd: 'getState' }).then((res) => {
      if (!res || olderGen(res.gen)) return;
      if (res.gen !== episode.gen) applyReset(res);
      else mergeSnapshot(res);
    });
  }

  Env.onRuntime('reset', (m) => { if (!olderGen(m.gen)) applyReset(m); });
  Env.onRuntime('tr', (m) => { applyTr(m); });
  Env.onRuntime('status', (m) => { applyStatus(m); });
  Env.onRuntime('dbg', (m) => { applyDbg(m); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') resync(); });
  window.addEventListener('pageshow', (e) => { if (e.persisted) resync(); });
  resync();

  // t anında görünen satırlar: alttakiler ve üstteki tabela satırları (benzersiz sıra numaraları)
  function activeAt(t) {
    const cues = stalePage() ? [] : episode.cues;
    const bottom = [];
    const top = [];
    if (!cues.length) return { bot: bottom, top };
    const last = lastStartingBefore(cues, t);
    const seen = new Set();
    for (let i = last; i >= 0 && episode.maxEnd[i] > t; i--) {
      const [, end, u, atTop] = cues[i];
      const listKey = (atTop === 1 ? 't' : 'b') + u;
      if (end <= t || seen.has(listKey) || songHidden(u)) continue;
      seen.add(listKey);
      (atTop === 1 ? top : bottom).push(u);
    }
    return { bot: bottom.reverse(), top: top.reverse() };
  }
  // "Şarkı sözlerini gizle" açıkken açılış/kapanış şarkı satırları gösterilmez
  function songHidden(u) { return !!settings.hideSongs && episode.kinds[u] === 'lyric'; }
  function effectiveDelay() { return Number.isFinite(episode.syncDelay) ? episode.syncDelay : (settings.delay || 0); }
  function lastStartingBefore(cues, t) {
    let lo = 0;
    let hi = cues.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid][0] <= t) { idx = mid; lo = mid + 1; } else hi = mid - 1;
    }
    return idx;
  }

  return {
    get settings() { return settings; },
    get episode() { return episode; },
    dbg, onSettings, saveSettings, saveEpisodeSync, onEpisode, resync, activeAt, songHidden, effectiveDelay
  };
})();
