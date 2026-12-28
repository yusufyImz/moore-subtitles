'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { loadScripts, makeBgEnv } = require('./helpers');
require('./check-syntax');

describe('Subtitles ASS export, UI helpers, dual styling & keyboard shortcuts', () => {
  it('passes syntax validation across all src/ and tests/ JS files', () => {
    const { FILES } = require('./check-syntax');
    assert.ok(FILES.length >= 25);
  });

  it('exports native .ass preserving styles, Dialogue metadata, and tags (single and dual)', () => {
    const sub = loadScripts(['src/core/settings.js', 'src/core/subtitles.js']);
    const rawAss = [
      '[Script Info]',
      'Title: Test Episode',
      'PlayResX: 1920',
      'PlayResY: 1080',
      '',
      '[V4+ Styles]',
      'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
      'Style: Signs,Arial,44,&H00FFFFFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,8,20,20,20,1',
      'Style: Default,Arial,44,&H0000AAFF,&H000000FF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,2,10,10,10,1',
      '',
      '[Events]',
      'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
      'Dialogue: 2,0:00:01.00,0:00:03.50,Signs,SignBoard,10,10,30,,{\\pos(960,120)}CHAPTER 1',
      'Dialogue: 0,0:00:05.00,0:00:07.00,Default,Hero,0,0,0,,Hello there!'
    ].join('\n');

    const parsed = sub.parseSubtitle(rawAss);
    assert.ok(parsed && parsed.cues.length === 2);
    assert.deepEqual(JSON.parse(JSON.stringify(parsed.styleColors)), ['rgb(255,255,255)', 'rgb(255,170,0)']);
    const tr = parsed.uniq.map((u) => (u.includes('CHAPTER') ? 'BÖLÜM 1' : 'Selam!'));

    const singleAss = sub.exportAss(rawAss, parsed.cues, parsed.uniq, tr, { delay: 0.5, dual: false });
    assert.ok(singleAss.includes('[V4+ Styles]'));
    assert.ok(singleAss.includes('Style: Signs,Arial,44'));
    assert.ok(singleAss.includes('Dialogue: 2,0:00:01.50,0:00:04.00,Signs,SignBoard,10,10,30,,{\\pos(960,120)}BÖLÜM 1'));
    assert.ok(singleAss.includes('Dialogue: 0,0:00:05.50,0:00:07.50,Default,Hero,0,0,0,,Selam!'));

    const dualAss = sub.exportAss(rawAss, parsed.cues, parsed.uniq, tr, { delay: 0, dual: true });
    assert.ok(dualAss.includes('Selam!\\NHello there!'));

    // Also synthesizes valid ASS from plain SRT/VTT without original ASS header
    const synth = sub.exportAss('', [[1, 3, 0, 1]], ['Top line'], ['Üst satır'], { dual: false });
    assert.ok(synth.includes('[Script Info]') && synth.includes('{\\an8}Üst satır'));
  });

  it('defines Shadow DOM overlay isolation, floating controls, style presets, and .ass style colors', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '..');
    const overlay = fs.readFileSync(path.join(ROOT, 'src/content/overlay.js'), 'utf8');
    const settings = loadScripts(['src/core/settings.js']);
    assert.ok(overlay.includes("attachShadow({ mode: 'closed' })"));
    assert.ok(overlay.includes('const PAGE_CSS ='));
    assert.ok(overlay.includes("id = 'crtr-page-style'"));
    assert.ok(overlay.includes('(document.head || document.documentElement).appendChild(pageStyleEl)'));
    assert.ok(overlay.includes("id = 'crtr-controls'"));
    assert.ok(overlay.includes('backdrop-filter'));
    assert.ok(overlay.includes('Sync.settings.wordPause === false'));
    assert.deepEqual(JSON.parse(JSON.stringify(settings.CRTR_STYLE_PRESETS.contrast)), {
      stylePreset: 'contrast', fontScale: 1.08, bgOpacity: 0.88, position: 6, outline: true, backdropBlur: 2
    });
  });

  it('formats shared UI status badges for pause, cooling, multi-key pool, and token metadata', () => {
    const ui = loadScripts(['src/core/settings.js', 'src/popup/shared.js']);
    const M = ui.MooreUI;

    assert.equal(ui.CRTR_DEFAULTS.dualScale, 0.78);
    assert.equal(ui.CRTR_DEFAULTS.dualOpacity, 0.92);
    assert.equal(ui.CRTR_DEFAULTS.dualColor, '#e4e4e4');
    assert.equal(M.clamp('dualScale', 2), 1.0);
    assert.equal(M.clamp('dualOpacity', 0.1), 0.4);

    const paused = M.gemState({ has: true, paused: true, keyCount: 5 });
    assert.equal(paused.badge, 'Duraklatıldı');
    assert.ok(paused.text.includes('5 anahtar hazır'));

    const cooling = M.gemState({ has: true, model: 'gemini-2.5-flash', n: 3, keyCount: 5, healthyKeys: 5, keyLabel: 'Anahtar 2', coolingSec: 18 });
    assert.equal(cooling.badge, 'Soğuma 18s');
    assert.equal(cooling.tone, 'warn');
    assert.ok(cooling.text.includes('Soğuma 18s') && cooling.text.includes('5/5 anahtar'));

    const ut = M.usageText({ model: 'gemini-2.5-flash', n: 12, inTok: 15000, outTok: 4000, thinkTok: 1200 });
    assert.ok(ut.includes('12 istek') && ut.includes('20K token') && ut.includes('1K düşünme'));
  });

  it('allows retranslateCue from content scripts and handles Alt+R / Alt+S / Alt+H shortcuts', async () => {
    const env = makeBgEnv();
    const { ctx } = env;
    assert.equal(vm.runInContext("CONTENT_OK.has('retranslateCue')", ctx), true);
    assert.equal(vm.runInContext("CONTENT_OK.has('setEpisodeSync')", ctx), true);
    assert.equal(vm.runInContext("CONTENT_OK.has('applySeriesSync')", ctx), false);

    // Verify main.js keydown bindings for Alt+R, Alt+S, Alt+H
    const savedPatches = [];
    const reqs = [];
    let keyHandler = null;
    const contentGlobals = {
      document: {
        addEventListener(ev, fn) { if (ev === 'keydown') keyHandler = fn; }
      },
      Env: {
        onRuntime() {},
        request(m) { reqs.push(m); return Promise.resolve({ ok: true }); }
      },
      Sync: {
        settings: { enabled: true, dual: false, hideSongs: false, hideOriginal: true, delay: 0 },
        episode: { gen: 7 },
        onSettings() {},
        onEpisode() {},
        saveSettings(p) { savedPatches.push(p); }
      },
      Player: {
        video: {},
        activeCueIdx() { return 14; },
        pickVideo: () => null, setVideo: () => {}, start: () => {}, stop: () => {}, invalidate: () => {}, invalidateLayout: () => {}, onEpisode: () => {}, seekToCue: () => {}, restoreResume: () => {}
      },
      Hide: { setEnabled: () => {}, apply: () => {}, queueSweep: () => {} },
      NativeTrack: { onSettings: () => {}, onEpisode: () => {} },
      Overlay: { ready: () => false, ensure: () => false, applyStyle: () => {}, hide: () => {} },
      WordCard: { isOpen: () => false, close: () => {} },
      DELAY_LIMIT_S: 15,
      clearTimeout() {},
      setTimeout() { return 0; }
    };
    loadScripts(['src/content/main.js'], contentGlobals);
    assert.equal(typeof keyHandler, 'function');

    let prevented = 0;
    const fire = (key) => keyHandler({ isTrusted: true, altKey: true, ctrlKey: false, metaKey: false, key, target: {}, preventDefault() { prevented++; } });
    fire('r');
    fire('s');
    fire('h');

    const clone = (x) => JSON.parse(JSON.stringify(x));
    assert.equal(prevented, 3);
    assert.deepEqual(clone(reqs[0]), { cmd: 'retranslateCue', uIdx: 14, gen: 7 });
    assert.deepEqual(clone(savedPatches[0]), { hideSongs: true });
    assert.deepEqual(clone(savedPatches[1]), { hideOriginal: false });
  });

  it('preserves inline SVG icons in MooreUI.busy/setBtnText, sanitizes Snap, and verifies studio PNG/SVG assets', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '..');

    // Verify all manifest PNG icons exist and have PNG magic header
    const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
    for (const rel of new Set([...Object.values(manifest.icons), ...Object.values(manifest.action.default_icon)])) {
      const buf = fs.readFileSync(path.join(ROOT, rel));
      assert.ok(buf.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), rel + ' must be valid PNG');
    }

    // Verify popup.html, options.html, and offline.html contain studio SVG brand mark and clean .btn-lbl spans
    for (const page of ['src/popup/popup.html', 'src/options/options.html', 'src/offline/offline.html']) {
      const html = fs.readFileSync(path.join(ROOT, page), 'utf8');
      assert.ok(html.includes('class="brand-mark"'), page + ' must include vector brand-mark SVG');
      assert.ok(html.includes('class="btn-lbl"'), page + ' must include .btn-lbl icon-safe spans');
    }

    // Minimal DOM & localStorage stub inside VM to test UI.busy, UI.setBtnText, and UI.Snap
    const ls = {};
    let svgDestroyed = false;
    const lblNode = { textContent: 'Anahtar ekle' };
    const btnMock = {
      disabled: false,
      classList: { add() {}, remove() {} },
      querySelector(sel) { return sel === '.btn-lbl' ? lblNode : null; },
      get textContent() { return lblNode.textContent; },
      set textContent(_) { svgDestroyed = true; }
    };
    const ui = loadScripts(['src/core/settings.js', 'src/popup/shared.js'], {
      localStorage: {
        getItem: (k) => (k in ls ? ls[k] : null),
        setItem: (k, v) => { ls[k] = String(v); }
      }
    });
    const M = ui.MooreUI;

    await M.busy(btnMock, 'Doğrulanıyor…', async () => {
      assert.equal(lblNode.textContent, 'Doğrulanıyor…');
      assert.equal(btnMock.disabled, true);
    });
    assert.equal(svgDestroyed, false, 'UI.busy must never replace btn.textContent when .btn-lbl exists');
    assert.equal(lblNode.textContent, 'Anahtar ekle');

    M.Snap.save({
      tabId: 1, title: 'Episode 1', prefLang: 'en', vocabCount: 3, cache: { count: 2, bytes: 1024 },
      gem: { has: true, keyLabel: 'A1', keyMask: 'AIza…1234', model: 'gemini-2.5-flash', n: 3 },
      state: { gen: 2, status: 'ready', done: 10, total: 10, uniq: ['VERY_LONG_SHOULD_NOT_STORE'] }
    });
    const loaded = M.Snap.load();
    assert.equal(loaded.title, 'Episode 1');
    assert.equal('uniq' in loaded.state, false, 'Snap must omit heavy subtitle arrays for instant startup');
  });

  it('uses three popup workspaces, shared design tokens, and a persisted high-contrast switch', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '..');
    const popup = fs.readFileSync(path.join(ROOT, 'src/popup/popup.html'), 'utf8');
    const options = fs.readFileSync(path.join(ROOT, 'src/options/options.html'), 'utf8');
    const tokens = fs.readFileSync(path.join(ROOT, 'src/ui/tokens.css'), 'utf8');
    const components = fs.readFileSync(path.join(ROOT, 'src/ui/components.css'), 'utf8');

    assert.equal((popup.match(/role="tab"[^>]*data-tab=/g) || []).length, 3);
    for (const id of ['panelEpisode', 'panelEngine', 'panelLook', 'panelGlossary', 'panelVocab', 'panelBackup']) {
      assert.ok(popup.includes('id="' + id + '"'), 'popup must retain ' + id);
    }
    assert.ok(popup.includes('data-utility="glossary"') && popup.includes('data-utility="vocab"') && popup.includes('data-utility="backup"'));
    for (const id of ['gemUsageChart', 'gemKeyHealth', 'vocabSearch', 'vocabSeriesFilter', 'vocabExportFormat', 'backupIncludeCache', 'btnClearProfile']) {
      assert.ok(popup.includes('id="' + id + '"'), 'popup must expose Phase 4 control ' + id);
    }
    const qa = fs.readFileSync(path.join(ROOT, 'src/popup/popup-qa.js'), 'utf8');
    assert.ok(qa.includes("P.ask('editCue'") && qa.includes('aria-label'));
    for (const id of ['sectionApi', 'sectionTranslate', 'sectionSeries', 'sectionCache', 'sectionVocab', 'sectionOffline', 'sectionBackup']) {
      assert.ok(options.includes('id="' + id + '"'), 'options dashboard must expose ' + id);
    }
    assert.ok(tokens.includes('[data-contrast="high"]') && tokens.includes('--space-1: 4px'));
    assert.ok(components.includes('.options-nav') && components.includes('.ui-toast'));

    const attrs = {};
    const listeners = {};
    const button = {
      setAttribute: (key, value) => { attrs[key] = value; },
      addEventListener: (event, fn) => { listeners[event] = fn; }
    };
    const storage = {};
    const ui = loadScripts(['src/core/settings.js', 'src/popup/shared.js'], {
      document: { body: { setAttribute: (key, value) => { attrs['body:' + key] = value; } } },
      localStorage: {
        getItem: (key) => storage[key] || null,
        setItem: (key, value) => { storage[key] = String(value); }
      }
    });
    ui.MooreUI.bindContrastToggle(button);
    assert.equal(attrs['aria-pressed'], 'false');
    assert.equal(attrs['body:data-contrast'], 'normal');
    listeners.click();
    assert.equal(attrs['aria-pressed'], 'true');
    assert.equal(storage['moore.ui.contrast'], 'high');
  });

  it('formats MooreUI.episodeSummary across all engine states without leaking raw keys', () => {
    const ui = loadScripts(['src/core/settings.js', 'src/popup/shared.js']);
    const S = ui.MooreUI.episodeSummary;

    const google = S({ has: false }, '', { engine: 'web' });
    assert.equal(google.tone, '');
    assert.equal(google.badge, 'Google');
    assert.equal(google.title, 'Google Çeviri');
    assert.equal(google.coolingSec, 0);

    const offline = S({ has: false }, '', { engine: 'off' });
    assert.equal(offline.tone, '');
    assert.equal(offline.badge, 'İnternetsiz');
    assert.ok(offline.title.includes('OPUS-MT'));

    const rawAq = 'AQ.SuperSecretRawKey_1234567890_abcdef.end';
    const rawAiza = 'AIzaSuperSecretRawKey_9876543210_xyz';
    const normal = S({
      has: true, keyLabel: 'Anahtar 2', keyMask: 'AQ.S….end', keyCount: 5, healthyKeys: 4,
      model: 'gemini-2.5-flash', key: rawAq, keys: [{ key: rawAiza }]
    }, '', { engine: 'G2:gemini-2.5-flash' });
    assert.equal(normal.tone, 'ok');
    assert.equal(normal.badge, 'Hazır');
    assert.equal(normal.pool, '4/5');
    assert.ok(normal.title.includes('Anahtar 2') && normal.title.includes('4/5 sağlıklı'));
    assert.equal(normal.meta, 'gemini-2.5-flash');
    const serialized = JSON.stringify(normal);
    assert.equal(serialized.includes(rawAq), false);
    assert.equal(serialized.includes(rawAiza), false);
    assert.equal(serialized.includes('AIza'), false);
    assert.equal(serialized.includes('AQ.'), false);

    const maskOnly = S({ has: true, keyLabel: '', keyMask: 'AIza…7890', keyCount: 1, healthyKeys: 1, model: 'gemini-2.5-flash' });
    assert.ok(maskOnly.title.includes('AIza…7890'));
    assert.equal(maskOnly.pool, '1/1');

    const saver = S({ has: true, keyLabel: 'A1', keyCount: 3, healthyKeys: 3, model: 'gemma-4-31b-it', quotaSaver: true });
    assert.equal(saver.tone, 'ok');
    assert.equal(saver.badge, 'Kota koruma');
    assert.equal(saver.meta, 'gemma-4-31b-it');

    const fallbackDaily = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 2, model: 'gemini-2.5-flash-lite', dailyOut: 'gemini-2.5-flash' });
    assert.equal(fallbackDaily.tone, 'ok');
    assert.equal(fallbackDaily.badge, 'Hazır');
    assert.ok(fallbackDaily.meta.includes('gemini-2.5-flash-lite') && fallbackDaily.meta.includes('yedek'));

    const saverFallback = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 2, model: 'gemini-2.5-flash-lite', quotaSaver: true }, 'gemini-2.5-flash');
    assert.equal(saverFallback.badge, 'Kota koruma');
    assert.ok(saverFallback.meta.includes('yedek'));

    const paused = S({ has: true, paused: true, keyLabel: 'A1', keyCount: 4, healthyKeys: 4, model: 'gemini-2.5-flash' });
    assert.equal(paused.tone, 'warn');
    assert.equal(paused.badge, 'Duraklatıldı');
    assert.ok(paused.meta.includes('Google'));

    const bad = S({ has: true, bad: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 0 });
    assert.equal(bad.tone, 'bad');
    assert.equal(bad.badge, 'Anahtar sorunlu');

    const exhausted = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 2, model: '', dailyOut: 'gemini-2.5-flash' });
    assert.equal(exhausted.tone, 'warn');
    assert.equal(exhausted.badge, 'Kota doldu');
    assert.ok(exhausted.meta.includes('gemini-2.5-flash') && exhausted.meta.includes('Google'));

    const cooling = S({ has: true, keyLabel: 'A3', keyCount: 5, healthyKeys: 5, model: 'gemini-2.5-flash', coolingSec: 23 });
    assert.equal(cooling.tone, 'warn');
    assert.equal(cooling.badge, 'Soğuma 23s');
    assert.equal(cooling.coolingSec, 23);
    assert.ok(cooling.meta.includes('gemini-2.5-flash') && cooling.meta.includes('Google'));

    // Boundary & malformed input guards
    const nullRes = S(null);
    assert.equal(nullRes.tone, '');
    assert.equal(nullRes.badge, 'Google');
    const undefRes = S(undefined);
    assert.equal(undefRes.tone, '');
    assert.equal(undefRes.badge, 'Google');

    const infCool = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 2, model: 'gemini-2.5-flash', coolingSec: Infinity });
    assert.equal(infCool.coolingSec, 0);
    assert.equal(infCool.badge, 'Hazır');
    assert.equal(infCool.tone, 'ok');

    const negCool = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 2, model: 'gemini-2.5-flash', coolingSec: -5 });
    assert.equal(negCool.coolingSec, 0);
    assert.equal(negCool.badge, 'Hazır');

    const nanCool = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 2, model: 'gemini-2.5-flash', coolingSec: NaN });
    assert.equal(nanCool.coolingSec, 0);
    assert.equal(nanCool.badge, 'Hazır');

    const unclamped = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 5, model: 'gemini-2.5-flash' });
    assert.equal(unclamped.pool, '2/2');
    assert.ok(unclamped.title.includes('2/2 sağlıklı'));

    const infKeys = S({ has: true, keyLabel: 'A1', keyCount: Infinity, healthyKeys: Infinity, model: 'gemini-2.5-flash' });
    assert.equal(infKeys.pool, '');

    const noModel = S({ has: true, keyLabel: 'A1', keyCount: 2, healthyKeys: 2, model: '', dailyOut: '' });
    assert.equal(noModel.tone, 'warn');
    assert.equal(noModel.badge, 'Model yok');
    assert.equal(noModel.meta, 'Google Çeviri yedeği');
    assert.equal(noModel.coolingSec, 0);
    assert.equal(noModel.pool, '2/2');
  });

  it('renders live Episode summary bar in popup.js + popup-episode.js + popup-engine.js, ticks coolingSec, syncs dailyOut, and navigates to #tabEngine', async () => {
    const makeEl = (id, extra = {}) => {
      const classes = new Set();
      const attrs = {};
      const listeners = {};
      return Object.assign({
        id,
        hidden: false,
        disabled: false,
        value: '',
        textContent: '',
        dataset: {},
        style: {},
        options: [],
        firstElementChild: { style: {} },
        className: '',
        classList: {
          add: (...cs) => cs.forEach((c) => classes.add(c)),
          remove: (...cs) => cs.forEach((c) => classes.delete(c)),
          toggle: (c, force) => {
            const on = force === undefined ? !classes.has(c) : !!force;
            if (on) classes.add(c); else classes.delete(c);
            return on;
          },
          contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => { attrs[k] = String(v); },
        getAttribute: (k) => attrs[k] || null,
        addEventListener: (ev, fn) => { (listeners[ev] = listeners[ev] || []).push(fn); },
        click: () => { (listeners.click || []).forEach((fn) => fn({ target: null })); },
        focus: () => { focused.push(id); },
        querySelector: () => null,
        querySelectorAll: () => [],
        append: () => {},
        appendChild: () => {},
        _attrs: attrs
      }, extra);
    };

    const focused = [];
    const els = new Map();
    const getEl = (id) => {
      if (!els.has(id)) els.set(id, makeEl(id));
      return els.get(id);
    };
    const tabEpisode = getEl('tabEpisode');
    tabEpisode.dataset.tab = 'episode';
    tabEpisode.setAttribute('aria-controls', 'panelEpisode');
    const tabEngine = getEl('tabEngine');
    tabEngine.dataset.tab = 'engine';
    tabEngine.setAttribute('aria-controls', 'panelEngine');
    getEl('panelEpisode');
    getEl('panelEngine').hidden = true;
    const epBar = getEl('epEngineBar');

    const intervals = [];
    let progressResp = null;
    const ls = {};
    const popupObj = {
      pick: '',
      isFull: false,
      tabId: 1,
      settings: {},
      data: null,
      parts: [],
      register(part) { popupObj.parts.push(part); },
      hasEpisode(st) { return !!(st && st.total > 0); },
      openOptions() {},
      openFull() {},
      async resolveTab() {},
      async refresh() {},
      async ask(cmd) {
        if (cmd === 'getPopupData') {
          return {
            tabId: 1, title: 'Ep 1', prefLang: 'auto', availLangs: [], dailyOut: 'gemini-2.5-flash',
            models: ['gemini-2.5-flash'],
            gem: { has: true, keyLabel: 'Anahtar 1', keyMask: 'AQ.1…9999', keyCount: 3, healthyKeys: 3, model: 'gemini-2.5-flash', coolingSec: 12 },
            state: { gen: 1, status: 'translating', done: 2, total: 10, engine: 'G3:gemini-2.5-flash', log: [] }
          };
        }
        if (cmd === 'getProgress') return progressResp;
        return null;
      },
      async ctl() { return null; }
    };

    const ctx = loadScripts(['src/core/settings.js', 'src/popup/shared.js', 'src/popup/popup-episode.js', 'src/popup/popup-engine.js', 'src/popup/popup.js'], {
      MoorePopup: popupObj,
      chrome: {
        storage: { local: { async get() { return {}; }, async set() {} } },
        runtime: { getURL: (p) => p, async sendMessage() { return null; } }
      },
      Option: class Option { constructor(text, value) { this.text = text; this.value = value; } },
      document: {
        visibilityState: 'visible',
        body: makeEl('body'),
        getElementById: (id) => getEl(id),
        createElement: (tag) => makeEl(tag),
        querySelectorAll: (sel) => (sel === '[role="tab"][data-tab]' ? [tabEpisode, tabEngine] : [])
      },
      localStorage: {
        getItem: (k) => (k in ls ? ls[k] : null),
        setItem: (k, v) => { ls[k] = String(v); }
      },
      window: { scrollTo() {}, close() {} },
      setInterval: (fn, ms) => { intervals.push({ fn, ms }); return intervals.length; },
      clearInterval: () => {}
    });

    await new Promise((r) => setTimeout(r, 10));

    assert.equal(typeof popupObj.showTab, 'function', 'popup.js must expose P.showTab');
    assert.equal(getEl('epSumBadge').textContent, 'Soğuma 12s');
    assert.equal(epBar.className, 'ep-summary warn');
    assert.ok(getEl('epSumTitle').textContent.includes('Anahtar 1') && getEl('epSumTitle').textContent.includes('3/3 sağlıklı'));
    assert.ok(getEl('epSumMeta').textContent.includes('20%'), 'live engine strip should expose translation progress');
    assert.equal(getEl('btnQuickPause').textContent, 'Duraklat');
    assert.ok(getEl('gemState').textContent.includes('bugünkü kota doldu'), 'initial #gemState should show daily quota message');

    // 1-second cooling ticker decrements coolingSec and re-renders bar
    const ticker = intervals.find((i) => i.ms === 1000);
    assert.ok(ticker, '1s cooling ticker interval must be registered');
    ticker.fn();
    assert.equal(popupObj.data.gem.coolingSec, 11);
    assert.equal(getEl('epSumBadge').textContent, 'Soğuma 11s');
    ticker.fn();
    assert.equal(popupObj.data.gem.coolingSec, 10);
    assert.equal(getEl('epSumBadge').textContent, 'Soğuma 10s');

    // 3-second poll updates BOTH #epEngineBar and #gemState, clearing stale dailyOut immediately
    const poller = intervals.find((i) => i.ms === 3000);
    assert.ok(poller, '3s poll interval must be registered');
    progressResp = {
      gen: 1, status: 'translating', done: 6, total: 10, missing: 0, next: null, log: [],
      gem: { has: true, keyLabel: 'Anahtar 2', keyMask: 'AQ.2…8888', keyCount: 3, healthyKeys: 2, model: 'gemini-2.5-flash', coolingSec: 0, dailyOut: '' }
    };
    await poller.fn();
    assert.equal(popupObj.data.dailyOut, '');
    assert.equal(epBar.className, 'ep-summary ok');
    assert.equal(getEl('epSumBadge').textContent, 'Hazır');
    assert.ok(getEl('epSumTitle').textContent.includes('Anahtar 2') && getEl('epSumTitle').textContent.includes('2/3 sağlıklı'));
    assert.ok(getEl('epSumMeta').textContent.includes('60%'));
    assert.equal(getEl('gemState').textContent.includes('bugünkü kota doldu'), false, '#gemState must clear daily quota message when poll() clears dailyOut');

    // Clicking #epEngineBar switches to #tabEngine with ARIA state and focus
    assert.equal(getEl('panelEpisode').hidden, false);
    assert.equal(getEl('panelEngine').hidden, true);
    epBar.click();
    assert.equal(tabEngine.getAttribute('aria-selected'), 'true');
    assert.equal(tabEpisode.getAttribute('aria-selected'), 'false');
    assert.equal(getEl('panelEngine').hidden, false);
    assert.equal(getEl('panelEpisode').hidden, true);
    assert.ok(focused.includes('tabEngine'));
    assert.equal(ls['moore.ui.tab'], 'engine');
    assert.ok(ctx.MooreUI.episodeSummary);
  });

  it('places #epEngineBar above .card.hero with accessible markup and >=44px responsive tap targets', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '..');

    const html = fs.readFileSync(path.join(ROOT, 'src/popup/popup.html'), 'utf8');
    const css = fs.readFileSync(path.join(ROOT, 'src/popup/popup.css'), 'utf8');

    const panelIdx = html.indexOf('id="panelEpisode"');
    const barIdx = html.indexOf('id="epEngineBar"');
    const heroIdx = html.indexOf('<div class="card hero">');
    assert.ok(panelIdx > 0 && barIdx > panelIdx && barIdx < heroIdx, '#epEngineBar must sit inside #panelEpisode before .card.hero');

    const barTag = html.slice(html.lastIndexOf('<button', barIdx), html.indexOf('>', barIdx) + 1);
    assert.ok(barTag.includes('type="button"'), '#epEngineBar must be type="button"');
    assert.ok(barTag.includes('aria-controls="panelEngine"'), '#epEngineBar must reference panelEngine');
    assert.ok(html.includes('en çok 12 anahtar'), 'popup.html Engine header tag must mention 12-key cap');

    const desktopMatch = /\.ep-summary\s*\{[^}]*min-height:\s*(\d+)px/.exec(css);
    assert.ok(desktopMatch && Number(desktopMatch[1]) >= 44, '.ep-summary desktop min-height must be >= 44px');
    const coarseMatch = /@media\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\.ep-summary\s*\{[^}]*min-height:\s*max\((\d+)px/.exec(css);
    assert.ok(coarseMatch && Number(coarseMatch[1]) >= 44, '.ep-summary coarse pointer min-height must be >= 44px');
  });

  it('hardens diag safeHttpsUrl, invalidates QA cache on in-place tr edits, syncs selModel on progress, and hides options clear button initially', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const ROOT = path.resolve(__dirname, '..');

    const diagSrc = fs.readFileSync(path.join(ROOT, 'src/content/diag.js'), 'utf8');
    assert.ok(diagSrc.includes(".replace(/\\.+$/, '')"), 'diag.js safeHttpsUrl must strip trailing dots');
    assert.ok(diagSrc.includes("h === 'localhost'"), 'diag.js safeHttpsUrl must reject localhost');

    const qaSrc = fs.readFileSync(path.join(ROOT, 'src/popup/popup-qa.js'), 'utf8');
    assert.ok(qaSrc.includes('trSigOf(st.tr)'), 'popup-qa.js rows() must include tr checksum in cache key');

    const engSrc = fs.readFileSync(path.join(ROOT, 'src/popup/popup-engine.js'), 'utf8');
    assert.ok(engSrc.includes('document.activeElement !== sel'), 'popup-engine.js must sync selModel.value when unfocused during progress');
    assert.ok(!engSrc.includes('async function loadQuota()'), 'dead loadQuota helper should be removed');

    const optHtml = fs.readFileSync(path.join(ROOT, 'src/options/options.html'), 'utf8');
    assert.ok(/id="btnClearKey"[^>]*\bhidden\b/.test(optHtml), 'options.html #btnClearKey must start hidden');

    const offSrc = fs.readFileSync(path.join(ROOT, 'src/background/engine-offline.js'), 'utf8');
    assert.ok(offSrc.includes('if (w.timer) clearTimeout(w.timer)'), 'engine-offline.js must clear offWaitHello timer on hello');
  });
});
