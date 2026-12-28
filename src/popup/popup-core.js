// popup-core.js: menünün ortak bağlamı (MoorePopup).
// Hedef Crunchyroll sekmesini bulur, arka plana ve sekmeye mesaj gönderir, bölümleri (parçaları) kaydeder.
'use strict';

(() => {
  const UI = MooreUI;
  const CTL_TIMEOUT_MS = 4000; // dondurulmuş sekme düğmeleri kilitlemesin
  const CR_URL = /crunchyroll\.com/i;
  const params = new URLSearchParams(location.search);
  const rawTab = params.get('tabId') || '';

  const P = {
    isFull: params.get('full') === '1',
    pick: params.get('pick') || '',
    view: params.get('view') || '',
    tabId: /^\d+$/.test(rawTab) ? Number(rawTab) : null,
    data: null,
    settings: crtrMergeSettings(null),
    parts: [],
    loader: null,

    register(part) { P.parts.push(part); },

    // Her yeniden yükleme isteği popup.js'teki yükleyiciye gider
    refresh() { return P.loader ? P.loader() : Promise.resolve(); },

    // Arka plan komutu; telefonda menü ayrı sekmede açıldığı için hedef sekme msg.tabId ile bildirilir
    ask(cmd, extra) {
      return UI.send(Object.assign({ cmd, tabId: P.tabId }, extra || {}));
    },

    // Sekmeye doğrudan mesaj (yalnızca videoyu barındıran çerçeve yanıtlar)
    toTab(msg) {
      if (P.tabId == null) return Promise.resolve(null);
      let pending;
      try { pending = chrome.tabs.sendMessage(P.tabId, msg); } catch (e) { return Promise.resolve(null); }
      return UI.withTimeout(pending, CTL_TIMEOUT_MS, null);
    },
    ctl(action, extra) { return P.toTab(Object.assign({ cmd: 'ctl', action }, extra || {})); },

    hasEpisode(st) { return !!(st && typeof st.gen === 'number' && st.gen >= 0); },

    // Sıra: adresle gelen sekme → bu penceredeki etkin CR sekmesi → en son kullanılan CR sekmesi
    async resolveTab() {
      if (P.tabId != null && await tabAlive(P.tabId)) return P.tabId;
      P.tabId = null;
      const active = await firstTab({ active: true, currentWindow: true });
      if (active && CR_URL.test(active.url || '')) return (P.tabId = active.id);
      const crTabs = await queryTabs({ url: '*://*.crunchyroll.com/*' });
      crTabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
      if (crTabs.length) P.tabId = crTabs[0].id;
      return P.tabId;
    },

    // Android'de dosya seçici açılınca menü kapanır; tam sayfa sekmesinde açılır
    openFull(pick) {
      const q = new URLSearchParams({ full: '1' });
      if (P.tabId != null) q.set('tabId', String(P.tabId));
      if (pick) q.set('pick', pick);
      try { chrome.tabs.create({ url: chrome.runtime.getURL('src/popup/popup.html?' + q.toString()) }); } catch (e) {}
      try { window.close(); } catch (e) {}
    },

    async openOptions() {
      try {
        if (chrome.runtime.openOptionsPage) { await chrome.runtime.openOptionsPage(); return; }
      } catch (e) {}
      try { await chrome.tabs.create({ url: chrome.runtime.getURL('src/options/options.html') }); } catch (e) {}
    }
  };

  async function tabAlive(id) {
    try { const t = await chrome.tabs.get(id); return !!(t && t.id != null); } catch (e) { return false; }
  }
  async function queryTabs(q) {
    try { return (await chrome.tabs.query(q)) || []; } catch (e) { return []; }
  }
  async function firstTab(q) { return (await queryTabs(q))[0] || null; }

  globalThis.MoorePopup = P;
})();
