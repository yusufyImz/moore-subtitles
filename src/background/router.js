// router.js: eklenti içi mesajlar. Her komutun tek bir işleyicisi vardır.
// Sayfa çerçeveleri (içerik betiği) yalnızca CONTENT_OK listesindekileri gönderebilir; geri kalan her şey
// yalnızca eklentinin kendi sayfalarından (menü, ayar sayfası) kabul edilir.
'use strict';

const CONTENT_OK = new Set(['capture', 'getState', 'lookupWord', 'note', 'pos', 'prioritizeCue', 'retranslateCue', 'removeVocab', 'saveVocab', 'setEpisodeSync']);
const PROGRESS_LOG_MAX = 80;
const POPUP_VOCAB_MAX = 20;

function stateOf(tabId) { return tabId != null ? tabs.get(tabId) || null : null; }
function nextInfo(st) { return st && st.next ? Object.assign({}, st.next) : null; }
// Eksik satırlar ve Gemini bölümünde Google yedeğiyle doldurulmuş (zayıf) satırlar
function missingOf(st) { return st ? missingLines(st) : 0; }

// Menü için durum: bölüm varsa tam görüntü, yoksa yalnızca durum ve günlük
function popupState(st) {
  if (!st) return null;
  if (st.cues) return snapshot(st);
  return { status: st.status || 'wait', log: st.log || [], cands: candSummary(st), gem: GEMINFO };
}

function availLangsOf(st) {
  return st && Array.isArray(st.cands)
    ? Array.from(new Set(st.cands.map((c) => String(c.lang || '').trim()).filter(Boolean)))
    : [];
}

async function exportSrtFor(tabId, msg) {
  const st = stateOf(tabId);
  if (!st || !Array.isArray(st.cues) || !st.cues.length || !Array.isArray(st.uniq)) {
    return { ok: false, error: 'İndirilecek altyazı bulunamadı' };
  }
  const srt = exportSrt(st.cues, st.uniq, st.tr, { delay: msg.delay, dual: msg.dual });
  if (!srt) return { ok: false, error: 'Altyazı içeriği boş' };
  const rawTitle = (await tabTitle(tabId)) || crtrCleanTitle(msg.title) || st.source || 'moore-altyazi';
  const filename = sanitizeFilename(rawTitle, 'moore-altyazi') + (msg.dual ? '.tr-en.srt' : '.tr.srt');
  return { ok: true, srt, filename, done: Array.isArray(st.tr) ? countDone(st.tr) : 0, total: st.total || 0 };
}

async function exportAssFor(tabId, msg) {
  const st = stateOf(tabId);
  if (!st || !Array.isArray(st.cues) || !st.cues.length || !Array.isArray(st.uniq)) {
    return { ok: false, error: 'İndirilecek altyazı bulunamadı' };
  }
  const ass = exportAss(st.text, st.cues, st.uniq, st.tr, { delay: msg.delay, dual: msg.dual });
  if (!ass) return { ok: false, error: 'Altyazı içeriği boş' };
  const rawTitle = (await tabTitle(tabId)) || crtrCleanTitle(msg.title) || st.source || 'moore-altyazi';
  const filename = sanitizeFilename(rawTitle, 'moore-altyazi') + (msg.dual ? '.tr-en.ass' : '.tr.ass');
  return { ok: true, ass, filename, done: Array.isArray(st.tr) ? countDone(st.tr) : 0, total: st.total || 0 };
}

// Yanıt bekleyen komutlar: işleyicinin döndürdüğü değer yanıttır
const HANDLERS = {
  getState({ tabId }) {
    const st = stateOf(tabId);
    return st && st.cues ? snapshot(st) : null;
  },

  // Menü açıkken hafif yenileme
  async getProgress({ tabId }) {
    const st = stateOf(tabId);
    if (!st) return null;
    try { if (typeof getGem === 'function') refreshGemInfo(await getGem()); } catch (e) {}
    return {
      status: st.status, done: st.done || 0, total: st.total || 0, gen: st.gen,
      missing: missingOf(st), next: nextInfo(st), gem: GEMINFO, gstat: st.gstat || null,
      log: (st.log || []).slice(-PROGRESS_LOG_MAX)
    };
  },

  async getPopupData({ tabId }) {
    const st = stateOf(tabId);
    const [g, title, seriesMap, vocab, prefLang, glossary, cache, sync] = await Promise.all([
      getGem(),
      tabId != null ? seriesTitle(tabId) : Promise.resolve(''),
      getSeriesGlossaries(),
      getVocab(),
      getPrefLang(),
      getGlossary(),
      getCacheStats(),
      tabId != null ? effectiveEpisodeSync(tabId) : Promise.resolve(null)
    ]);
    refreshGemInfo(g);
    const seriesKey = extractSeriesKey(title);
    const [seriesHonorifics, usage] = await Promise.all([
      honorificsKept(seriesKey),
      usageSummary(g.model || (g.models && g.models[0]) || '')
    ]);
    return {
      state: popupState(st),
      title,
      seriesKey,
      seriesGlossary: seriesKey ? (seriesMap[seriesKey] || '') : '',
      seriesHonorifics,
      prefLang,
      availLangs: availLangsOf(st),
      vocabCount: vocab.length,
      vocab: vocab.slice(0, POPUP_VOCAB_MAX),
      missing: missingOf(st),
      next: nextInfo(st),
      gem: GEMINFO,
      dailyOut: g.dailyOut || GEMINFO.dailyOut || '',
      usage,
      models: g.models || [],
      glossary,
      cache,
      sync,
      tabId
    };
  },

  // Ayar sayfası: sekmeye bağlı olmayan ayarlar (anahtarın kendisi yok)
  async getOptionsData() {
    const [g, prefLang, glossary, cache, vocab, off] = await Promise.all([
      getGem(),
      getPrefLang(),
      getGlossary(),
      getCacheStats(),
      getVocab(),
      getOffCfg()
    ]);
    refreshGemInfo(g);
    const usage = await usageSummary(g.model || (g.models && g.models[0]) || '');
    return {
      gem: GEMINFO,
      models: g.models || [],
      dailyOut: g.dailyOut || GEMINFO.dailyOut || '',
      usage,
      prefLang,
      glossary,
      cache,
      vocabCount: vocab.length,
      off
    };
  },

  exportSrt({ tabId, msg }) { return exportSrtFor(tabId, msg); },
  exportAss({ tabId, msg }) { return exportAssFor(tabId, msg); },
  exportReport({ tabId }) { return buildEpisodeReport(tabId); },
  async clearCache() { return { ok: true, cleared: await clearCache() }; },
  clearProfile() { return clearProfileData(); },
  async exportCache({ msg }) {
    const backup = await exportCacheBackup(msg.includeCache !== false);
    return backup && backup.ok === false ? backup : { ok: true, backup };
  },
  importCache({ msg }) { return importCacheBackup(msg.backup); },

  setGlossary({ tabId, msg }) { return setGlossary(tabId, msg.glossary, msg.seriesKey, msg.seriesGlossary); },
  analyzeGlossary({ tabId }) { return analyzeSeriesGlossary(tabId); },
  setSeriesHonorifics({ tabId, msg }) { return setSeriesHonorifics(tabId, msg.seriesKey, msg.keep !== false); },
  setEpisodeSync({ tabId, msg }) { return setEpisodeSync(tabId, msg.delay, msg.seriesKey, msg.episodeId); },
  applySeriesSync({ tabId }) { return applySeriesSync(tabId); },
  retryMissing({ tabId }) { return retryMissing(tabId); },

  lookupWord({ tabId, msg }) {
    return lookupWord(String(msg.word || ''), {
      sl: msg.sl, en: msg.en, ctxTr: msg.ctxTr, series: msg.series, time: msg.time, save: msg.save !== false
    }, tabId);
  },
  async getVocab() { return { ok: true, vocab: await getVocab() }; },
  saveVocab({ msg }) { return upsertVocabEntry(msg.entry || {}); },
  removeVocab({ msg }) { return removeVocabWord(String(msg.word || '')); },
  async clearVocab() { await clearVocab(); return { ok: true }; },
  exportVocab({ msg }) { return exportVocabCsv(msg.format); },

  setPrefLang({ tabId, msg }) { return setPrefLang(tabId, String(msg.lang || 'auto')); },
  setKey({ tabId, msg }) { return setKey(tabId, String(msg.key || '').trim()); },
  addKey({ tabId, msg }) { return addKey(tabId, String(msg.key || '').trim(), msg.label, msg.makeActive); },
  removeKey({ tabId, msg }) { return removeKey(tabId, String(msg.keyId || '')); },
  selectKey({ tabId, msg }) { return selectKey(tabId, String(msg.keyId || '')); },
  renameKey({ msg }) { return renameKey(String(msg.keyId || ''), msg.label); },
  testGemini({ msg }) { return testGeminiKey(String(msg.key || '').trim(), msg.keyId); },
  cycleModel({ tabId }) { return cycleModel(tabId); },
  setModel({ tabId, msg }) { return setModel(tabId, String(msg.model || '')); },
  setModelOrder({ tabId, msg }) { return setModelOrder(tabId, String(msg.order || '')); },
  toggleGemThink({ tabId }) { return toggleGemThink(tabId); },
  toggleAutoGlossary({ tabId }) { return toggleAutoGlossary(tabId); },
  toggleQuotaSaver({ tabId }) { return toggleQuotaSaver(tabId); },
  toggleGemPause({ tabId }) { return toggleGemPause(tabId); },

  async cycleSource({ tabId }) { if (tabId != null) await cycleSource(tabId); return { ok: true }; },
  async retranslate({ tabId }) { if (tabId != null) await reTranslate(tabId, true); return { ok: true }; },
  retranslateCue({ tabId, msg }) { return retranslateCue(tabId, Number(msg.uIdx), msg.gen); },
  editCue({ tabId, msg }) { return editCue(tabId, Number(msg.uIdx), msg.tr, msg.gen); },
  prioritizeCue({ tabId, msg, sender, fromExtPage }) {
    if (!fromExtPage) noteVideoFrame(tabId, sender && sender.frameId);
    return prioritizeCue(tabId, Number(msg.uIdx), msg.pos);
  },
  polishEpisode({ tabId }) { return polishEpisode(tabId); }
};

// Yanıt beklemeyen, sekmeye bağlı olaylar (sayfa çerçevelerinden gelir)
const EVENTS = {
  capture({ tabId, msg, pageUrl }) {
    handleCapture(tabId, msg, pageUrl).catch((e) => console.warn(LOG_PREFIX, 'yakalama', e));
  },
  pos({ tabId, msg, sender }) {
    const st = tabs.get(tabId);
    if (st && typeof msg.t === 'number') st.pos = msg.t;
    noteVideoFrame(tabId, sender && sender.frameId);
  },
  note({ tabId, msg }) { log(tabId, msg.msg); }
};

function isExtPage(sender) {
  let origin = '';
  try { origin = chrome.runtime.getURL(''); } catch (e) {}
  return !!(origin && sender && typeof sender.url === 'string' && sender.url.startsWith(origin));
}

const ownEntry = (table, cmd) => (Object.prototype.hasOwnProperty.call(table, cmd) ? table[cmd] : null);

// Mesajın kaynağına göre bağlam: hedef sekme, sayfa adresi, eklenti sayfası mı
function routeContext(msg, sender, fromExtPage) {
  const tab = !fromExtPage && sender && sender.tab;
  const senderTabId = tab && tab.id != null ? tab.id : null;
  if (senderTabId != null && /crunchyroll\.com/i.test(String(tab.url || ''))) noteCrTab(senderTabId);
  return {
    fromExtPage,
    // Eklenti sayfası (telefonda ayrı sekmede açılan menü) hedef sekmeyi msg.tabId ile bildirir
    tabId: senderTabId != null ? senderTabId : (typeof msg.tabId === 'number' ? msg.tabId : null),
    pageUrl: tab && tab.url ? pageKeyOf(tab.url) : '',
    needsFallback: fromExtPage || !(sender && sender.tab)
  };
}

async function dispatch(handler, event, msg, sender, route) {
  let tabId = route.tabId;
  // Hedef sekme bilinmiyorsa son kullanılan Crunchyroll sekmesi
  if (tabId == null && route.needsFallback) tabId = await fallbackCrTab();
  const ctx = { tabId, msg, sender, pageUrl: route.pageUrl, fromExtPage: route.fromExtPage };
  if (handler) return handler(ctx);
  if (tabId != null) event(ctx);
  return undefined;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.cmd) return;
  const handler = ownEntry(HANDLERS, msg.cmd);
  const event = ownEntry(EVENTS, msg.cmd);
  if (!handler && !event) return;
  const fromExtPage = isExtPage(sender);
  if (!fromExtPage && !CONTENT_OK.has(msg.cmd)) return;
  const route = routeContext(msg, sender, fromExtPage);
  ensureReady()
    .then(() => dispatch(handler, event, msg, sender, route))
    .then((res) => { if (handler) sendResponse(res); }, (e) => { if (handler) sendResponse({ ok: false, error: redactGemKeys((e && e.message) || e) }); });
  if (handler) return true;
});
