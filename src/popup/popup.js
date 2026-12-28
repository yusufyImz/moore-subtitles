// popup.js: menünün açılışı. Sekmeler, başlık düğmeleri, veri yükleme ve çeviri sürerken hafif yenileme.
'use strict';

(() => {
  const UI = MooreUI;
  const P = MoorePopup;
  const $ = UI.byId;
  const TAB_KEY = 'moore.ui.tab';
  const POLL_MS = 3000;
  const tabs = Array.from(document.querySelectorAll('[role="tab"][data-tab]'));
  const panelFor = {
    episode: 'panelEpisode', engine: 'panelEngine', look: 'panelLook',
    glossary: 'panelGlossary', vocab: 'panelVocab', backup: 'panelBackup'
  };
  const mainTabFor = { glossary: 'engine', vocab: 'engine', backup: 'engine' };

  // ---------- sekmeler ----------
  function showTab(name, focus) {
    const knownPanel = Object.prototype.hasOwnProperty.call(panelFor, name);
    const activeName = knownPanel ? name : 'episode';
    const panelId = panelFor[activeName];
    const selectedTab = Object.prototype.hasOwnProperty.call(mainTabFor, activeName) ? mainTabFor[activeName] : activeName;
    const target = tabs.find((t) => t.dataset.tab === selectedTab) || tabs[0];
    tabs.forEach((t) => {
      const on = t === target;
      t.setAttribute('aria-selected', on ? 'true' : 'false');
      t.tabIndex = on ? 0 : -1;
      t.setAttribute('aria-controls', on ? panelId : panelFor[t.dataset.tab]);
    });
    const panels = Array.from(document.querySelectorAll('.panel[role="tabpanel"]'));
    if (panels.length) panels.forEach((panel) => { panel.hidden = panel.id !== panelId; });
    else {
      tabs.forEach((tab) => {
        const id = panelFor[tab.dataset.tab];
        if (id) $(id).hidden = id !== panelId;
      });
      $(panelId).hidden = false;
    }
    if (focus) target.focus();
    try { localStorage.setItem(TAB_KEY, activeName); } catch (e) {}
    try { window.scrollTo(0, 0); } catch (e) {}
  }
  P.showTab = showTab;

  tabs.forEach((t, i) => {
    t.addEventListener('click', () => showTab(t.dataset.tab));
    t.addEventListener('keydown', (e) => {
      const delta = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!delta) return;
      e.preventDefault();
      showTab(tabs[(i + delta + tabs.length) % tabs.length].dataset.tab, true);
    });
  });
  document.querySelectorAll('[data-utility]').forEach((button) => {
    button.addEventListener('click', () => showTab(button.dataset.utility));
  });
  document.querySelectorAll('.utility-back').forEach((button) => {
    button.addEventListener('click', () => showTab('engine'));
  });

  function startTab() {
    if (P.pick === 'backup') return 'backup';
    if (Object.prototype.hasOwnProperty.call(panelFor, P.view)) return P.view;
    try { return localStorage.getItem(TAB_KEY) || 'episode'; } catch (e) { return 'episode'; }
  }

  // Anahtar satırının herhangi bir yerine dokunmak anahtarı çevirir (büyük dokunma alanı)
  document.querySelectorAll('.setting').forEach((row) => {
    const sw = row.querySelector('button.sw');
    if (!sw) return;
    row.addEventListener('click', (e) => { if (!sw.contains(e.target) && !sw.disabled) sw.click(); });
  });

  // ---------- başlık ----------
  $('ver').textContent = UI.version();
  $('btnOptions').addEventListener('click', () => P.openOptions());
  $('btnContrast') && UI.bindContrastToggle($('btnContrast'));
  $('btnOpenOptionsLook') && $('btnOpenOptionsLook').addEventListener('click', () => P.openOptions());
  $('btnFullPage').addEventListener('click', () => P.openFull(''));
  $('btnBackTab').addEventListener('click', async () => {
    if (P.tabId == null) return;
    try { await chrome.tabs.update(P.tabId, { active: true }); } catch (e) { return; }
    if (P.isFull) try { window.close(); } catch (e) {}
  });

  if (P.isFull) {
    document.body.classList.add('full');
    $('btnFullPage').hidden = true;
    if (P.pick === 'backup') {
      $('pickBanner').hidden = false;
      $('btnImportCache').classList.add('primary');
    }
  }

  // ---------- veri ----------
  function applyData(data) {
    if (!data) return;
    P.data = data;
    $('btnBackTab').hidden = !(P.isFull && P.tabId != null);
    P.parts.forEach((part) => { try { part.render(data); } catch (e) { console.warn('[Moore] menü', e); } });
  }

  async function loadAll() {
    await P.resolveTab();
    const data = await P.ask('getPopupData');
    if (!data) {
      if (!P.data) UI.setMsg($('tabMsg'), 'Eklentiye ulaşılamadı. Menüyü kapatıp yeniden açın.', true);
      return;
    }
    // Sekme burada bulunamadıysa arka planın bildiği son Crunchyroll sekmesi
    if (P.tabId == null && typeof data.tabId === 'number') P.tabId = data.tabId;
    UI.Snap.save(data);
    applyData(data);
  }
  P.loader = loadAll;

  // Çeviri sürerken yalnızca durum, ilerleme, sıradaki bölüm ve günlük yenilenir (yazılan alanlara dokunmaz)
  async function poll() {
    const data = P.data;
    if (document.visibilityState !== 'visible' || !data || !data.state) return;
    const busy = data.state.status === 'translating' || (data.next && data.next.status === 'translating');
    if (!busy) return;
    const p = await P.ask('getProgress');
    if (!p) return;
    // Bu arada yeni bölüm başladı: menü tümüyle yeniden yüklenir
    if (p.gen !== data.state.gen) { await P.refresh(); return; }
    Object.assign(data.state, { status: p.status, done: p.done, total: p.total, log: p.log, gstat: p.gstat || data.state.gstat || null });
    if (p.gem) { data.gem = p.gem; data.state.gem = p.gem; data.dailyOut = p.gem.dailyOut || ''; }
    data.next = p.next;
    data.missing = p.missing;
    P.parts.forEach((part) => { if (part.progress) part.progress(data); });
  }
  setInterval(poll, POLL_MS);

  // Soğuma geri sayımını ek IPC olmadan saniye saniye günceller
  setInterval(() => {
    const data = P.data;
    if (document.visibilityState !== 'visible' || !data || !data.gem || !(data.gem.coolingSec > 0)) return;
    data.gem.coolingSec = Math.max(0, data.gem.coolingSec - 1);
    P.parts.forEach((part) => { if (part.progress) part.progress(data); });
  }, 1000);

  showTab(startTab());
  const cachedSnap = UI.Snap.load();
  if (cachedSnap) applyData(cachedSnap);
  loadAll();
})();
