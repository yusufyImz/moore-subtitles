'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.resolve(__dirname, '..');

function makeStorageMock(backing = {}) {
  return {
    _data: backing,
    async get(keys) {
      if (keys == null) return Object.assign({}, backing);
      if (typeof keys === 'string') return { [keys]: backing[keys] };
      if (Array.isArray(keys)) {
        const out = {};
        for (const k of keys) out[k] = backing[k];
        return out;
      }
      const out = Object.assign({}, keys);
      for (const k of Object.keys(keys)) if (k in backing) out[k] = backing[k];
      return out;
    },
    async set(obj) { Object.assign(backing, obj); },
    async remove(keys) {
      for (const k of (Array.isArray(keys) ? keys : [keys])) delete backing[k];
    }
  };
}

function makeBgEnv(fetchImpl, opts = {}) {
  const localData = opts.localData || {};
  const sessionData = opts.sessionData || {};
  const changeListeners = [];
  const alarmListeners = [];
  const alarmsCreated = new Map();
  const logs = [];
  const sentTabMessages = [];

  const runtimeListeners = [];

  const chrome = {
    storage: {
      local: makeStorageMock(localData),
      session: makeStorageMock(sessionData),
      onChanged: {
        addListener(fn) { changeListeners.push(fn); }
      }
    },
    alarms: {
      create(name, info) { alarmsCreated.set(name, info); },
      async clear(name) { return alarmsCreated.delete(name); },
      onAlarm: { addListener(fn) { alarmListeners.push(fn); } }
    },
    tabs: {
      onRemoved: { addListener() {} },
      async sendMessage(tabId, msg, sendOpts) { sentTabMessages.push({ tabId, msg, sendOpts }); },
      async get(id) {
        return {
          id: id || 1,
          url: opts.tabUrl || 'https://www.crunchyroll.com/watch/G123456/test-episode',
          title: opts.tabTitle || 'Test Show Episode 1 - Crunchyroll'
        };
      },
      async query() { return [{ id: 1, active: true, url: opts.tabUrl || 'https://www.crunchyroll.com/watch/G123456/test-episode' }]; }
    },
    runtime: {
      onMessage: { addListener(fn) { runtimeListeners.push(fn); } },
      async sendMessage(msg, sender = { url: 'chrome-extension://test/offscreen.html' }) {
        for (const fn of runtimeListeners) fn(msg, sender, () => {});
        return null;
      },
      getURL(p) { return 'chrome-extension://test/' + p; },
      getManifest() { return { version: '1.0.5' }; }
    },
    offscreen: {
      async hasDocument() { return !!opts.hasOffscreen; },
      async createDocument(doc) {
        if (typeof opts.onCreateOffscreen === 'function') opts.onCreateOffscreen(doc, chrome);
      }
    }
  };

  const ctx = {
    console: { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')) },
    setTimeout, clearTimeout, setInterval, clearInterval, crypto: globalThis.crypto, TextEncoder,
    AbortController, Date, Math, JSON, Object, Array, Map, Set, String, Number, Boolean, RegExp, Error, SyntaxError, Promise, Intl, URL, URLSearchParams, encodeURIComponent, parseInt, parseFloat, isFinite,
    chrome,
    fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); }),
    importScripts(...files) {
      for (const f of files) {
        const full = path.join(ROOT, 'src/background', f);
        vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: full });
      }
    }
  };
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'src/background/index.js'), 'utf8'), ctx, { filename: path.join(ROOT, 'src/background/index.js') });

  return {
    ctx,
    chrome,
    storage: localData,
    session: sessionData,
    alarms: alarmsCreated,
    sentTabMessages,
    logs,
    async triggerAlarm(name) {
      for (const fn of alarmListeners) await fn({ name });
    },
    async dispatch(cmd, msg = {}, sender = { url: 'chrome-extension://test/src/popup/popup.html' }) {
      const fn = runtimeListeners[runtimeListeners.length - 1];
      return new Promise((resolve) => {
        const keepOpen = fn(Object.assign({ cmd, tabId: 1 }, msg), sender, resolve);
        if (!keepOpen) resolve(undefined);
      });
    }
  };
}

function makeResp(status, body, headers) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => (headers && headers[k.toLowerCase()]) || null },
    async json() { return body; },
    async text() { return typeof body === 'string' ? body : JSON.stringify(body); }
  };
}

function loadScripts(relPaths, extraGlobals = {}) {
  const ctx = Object.assign({
    console, setTimeout, clearTimeout, Date, Math, JSON, Object, Array, Map, Set, String, Number, Boolean, RegExp, Error, Promise, Intl, URL, URLSearchParams, encodeURIComponent, parseInt, parseFloat, isFinite
  }, extraGlobals);
  ctx.globalThis = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  for (const rel of relPaths) {
    const full = path.join(ROOT, rel);
    vm.runInContext(fs.readFileSync(full, 'utf8'), ctx, { filename: full });
  }
  return ctx;
}

module.exports = { ROOT, makeBgEnv, makeResp, loadScripts };
