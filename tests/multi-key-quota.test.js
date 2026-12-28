'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { makeBgEnv, makeResp } = require('./helpers');

const KEYS5 = Array.from({ length: 5 }, (_, i) => 'AIzaTestKeyNumber' + (i + 1) + '_1234567890');
const clone = (x) => JSON.parse(JSON.stringify(x));

describe('Multi-key Gemini pool, quota handling & MV3 persistence', () => {
  it('supports adding 5+ keys up to 12, rejects 13th, and never leaks raw keys', async () => {
    const env = makeBgEnv(async (url) => {
      if (url.includes('/models?')) {
        return makeResp(200, {
          models: [
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/gemma-4-31b-it', supportedGenerationMethods: ['generateContent'] }
          ]
        });
      }
      throw new Error('unexpected fetch: ' + url);
    });
    const { ctx, storage } = env;

    // Add 5 keys at once via newline-separated paste
    const r5 = await env.dispatch('addKey', { key: KEYS5.join('\n'), label: 'Hesap' });
    assert.equal(r5.ok, true);
    assert.equal(r5.added, 5);
    assert.equal(r5.keyCount, 5);

    // Add keys 6..12 individually
    for (let i = 6; i <= 12; i++) {
      const r = await env.dispatch('addKey', { key: 'AIzaTestKeyNumber' + i + '_1234567890', label: 'Key ' + i, makeActive: false });
      assert.equal(r.ok, true);
      assert.equal(r.keyCount, i);
    }

    // 13th key exceeds GEM_KEYS_MAX (12)
    const r13 = await env.dispatch('addKey', { key: 'AIzaTestKeyNumber13_1234567890' });
    assert.equal(r13.ok, false);
    assert.ok(r13.error.includes('12'));

    // Security: GEMINFO, popup data, and report must never expose raw API keys
    const popup = await env.dispatch('getPopupData');
    const serializedPopup = JSON.stringify(popup);
    const serializedInfo = JSON.stringify(vm.runInContext('GEMINFO', ctx));
    for (const k of KEYS5) {
      assert.equal(serializedPopup.includes(k), false, 'popup must not contain raw key');
      assert.equal(serializedInfo.includes(k), false, 'GEMINFO must not contain raw key');
    }
    assert.equal(popup.gem.keyCount, 12);
    assert.equal(popup.gem.keys.length, 12);
    assert.ok(storage.gem.keys.length === 12);
  });

  it('rotates through 5 keys on same model before switching model on 429', async () => {
    const usedCalls = [];
    const env = makeBgEnv(async (url, opts) => {
      const key = (opts.headers && opts.headers['x-goog-api-key']) || '';
      const m = /models\/([^:]+):generateContent/.exec(url)[1];
      usedCalls.push({ key, m });
      // Keys 1..4 return 429 PerMinute; Key 5 succeeds on same preferred model!
      if (key !== KEYS5[4]) {
        return makeResp(429, { error: { message: 'PerMinute limit', details: [{ retryDelay: '25s' }] } });
      }
      return makeResp(200, {
        candidates: [{ content: { parts: [{ text: '[{"i":0,"t":"Beşinci anahtar"}]' }] } }],
        usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 45, thoughtsTokenCount: 18 }
      });
    });
    const { ctx, storage } = env;
    storage.gem = {
      keys: KEYS5.map((k, i) => ({ id: 'k_' + (i + 1), label: 'A' + (i + 1), key: k, models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'] })),
      activeKeyId: 'k_1',
      model: 'gemini-2.5-flash',
      think: true
    };
    const g = await ctx.getGem();
    const out = await ctx.gemCallWithPolicy(g, 1, '[]', {});
    assert.equal(out[0].t, 'Beşinci anahtar');
    assert.equal(usedCalls.length, 5);
    assert.ok(usedCalls.every((c) => c.m === 'gemini-2.5-flash'), 'must exhaust keys on same model before downgrading model');
    assert.equal(g.keyId, 'k_5');
    assert.equal(g.busyFallback, undefined, 'same model via another key is NOT a model fallback');

    const usage = await ctx.usageSummary('gemini-2.5-flash');
    assert.equal(usage.inTok, 120);
    assert.equal(usage.outTok, 45);
    assert.equal(usage.thinkTok, 18);
  });

  it('isolates bad keys and daily-quota keys without stopping healthy keys', async () => {
    const calls = [];
    const env = makeBgEnv(async (url, opts) => {
      const key = opts.headers['x-goog-api-key'];
      calls.push(key);
      if (key === KEYS5[0]) return makeResp(401, { error: { message: 'API_KEY_INVALID' } });
      if (key === KEYS5[1]) return makeResp(429, { error: { message: 'PerDay limit: 20', details: [] } });
      return makeResp(200, { candidates: [{ content: { parts: [{ text: '[{"i":0,"t":"Hazır"}]' }] } }] });
    });
    const { ctx, storage } = env;
    storage.gem = {
      keys: KEYS5.slice(0, 3).map((k, i) => ({ id: 'k_' + (i + 1), label: 'K' + (i + 1), key: k, models: ['gemini-2.5-flash'] })),
      activeKeyId: 'k_1',
      model: 'gemini-2.5-flash',
      think: false
    };
    const g = await ctx.getGem();
    const out = await ctx.gemCallWithPolicy(g, 1, '[]', {});
    assert.equal(out[0].t, 'Hazır');
    assert.deepEqual(calls, [KEYS5[0], KEYS5[1], KEYS5[2]]);
    const updated = await ctx.getGem();
    assert.equal(updated.bad, false, 'key pool remains healthy via k_3');
    assert.equal(updated.keyId, 'k_3');
    assert.equal(storage.gem.keys.find((k) => k.id === 'k_1').bad, true);
  });

  it('migrates legacy single-key gem & gemDaily in 1.0.6-multi-key migration', async () => {
    const env = makeBgEnv();
    const { ctx, storage } = env;
    storage.gem = { key: KEYS5[0], model: 'gemini-2.5-flash', models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'], think: true };
    storage.gemDaily = { 'gemini-2.5-flash': Date.now() + 3600000 };
    await ctx.migrateSettings();
    assert.ok(Array.isArray(storage.gem.keys) && storage.gem.keys.length === 1);
    const id = storage.gem.keyId;
    assert.ok(id.startsWith('k_'));
    assert.ok(storage.gemDaily[id + '|gemini-2.5-flash'] > Date.now());
    assert.equal('gemini-2.5-flash' in storage.gemDaily, false);
  });

  it('persists gem cooldowns in chrome.storage.session and restores autoRefill via chrome.alarms', async () => {
    const sessionData = {};
    const localData = {
      gem: {
        keys: [{ id: 'k_1', label: 'Anahtar 1', key: KEYS5[0], models: ['gemini-2.5-flash'] }],
        activeKeyId: 'k_1',
        model: 'gemini-2.5-flash'
      }
    };
    const env1 = makeBgEnv(async () => makeResp(429, { error: { message: 'PerMinute', details: [{ retryDelay: '35s' }] } }), {
      localData, sessionData
    });
    const g1 = await env1.ctx.getGem();
    await env1.ctx.gemCallWithPolicy(g1, 1, '[]', {});
    env1.ctx.saveGemRuntimeSoon(true);
    assert.ok(sessionData.gemRuntime && sessionData.gemRuntime.rates.length > 0);

    // Simulate MV3 SW restart with fresh VM reading shared localData & sessionData
    const env2 = makeBgEnv(async () => { throw new Error('must not fetch during restored cooldown'); }, {
      localData, sessionData
    });
    await env2.ctx.ensureReady();
    assert.equal(env2.ctx.gemRateCalm('gemini-2.5-flash', 'k_1'), false, 'cooldown survives SW restart');

    // Verify chrome.alarms scheduling & alarm wakeup triggers autoRefill cleanly
    env2.ctx.AUTO_REFILL_MS = [60000];
    const st = env2.ctx.getTab(1);
    Object.assign(st, {
      gen: 5, key: 'epk', engine: 'G2:gemini-2.5-flash', status: 'ready',
      uniq: ['Hello'], kinds: ['line'], cues: [[0, 1, 0]], tr: ['TR'], weak: [1], total: 1, done: 1
    });
    env2.ctx.scheduleAutoRefill(1, st, 5);
    assert.ok(env2.alarms.has('crtr-refill:1'), 'alarm created for MV3 sleep survival');
    assert.ok(sessionData['refill:1'] && sessionData['refill:1'].gen === 5);

    // Make key healthy again, clear refired marker (simulate SW wake), trigger alarm
    env2.ctx.resetGemRate();
    let retried = false;
    env2.ctx.retryMissing = async () => { retried = true; return { ok: true, missing: 1 }; };
    st.refillFiredKey = '';
    await env2.triggerAlarm('crtr-refill:1');
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(retried, true, 'chrome.alarms wakeup executes autoRefill');
  });

  it('supports modelOrder (quota/speed/balanced), quotaSaver, and paused toggles', async () => {
    const env = makeBgEnv(async () => makeResp(200, {}));
    const { ctx, storage } = env;
    storage.gem = {
      keys: [{ id: 'k_1', label: 'A1', key: KEYS5[0], models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemma-4-31b-it'] }],
      activeKeyId: 'k_1'
    };
    const rQuota = await env.dispatch('setModelOrder', { order: 'quota' });
    assert.equal(rQuota.ok, true);
    assert.equal(rQuota.model, 'gemma-4-31b-it');

    const rSpeed = await env.dispatch('setModelOrder', { order: 'speed' });
    assert.equal(rSpeed.ok, true);
    assert.equal(rSpeed.model, 'gemini-2.5-flash');

    const rp = await env.dispatch('toggleGemPause');
    assert.equal(rp.paused, true);
    assert.equal(ctx.gemUsable(await ctx.getGem()), false, 'paused disables Gemini usage');

    const qs = await env.dispatch('toggleQuotaSaver');
    assert.equal(qs.quotaSaver, true);
  });

  it('accepts new AQ. Google AI Studio auth keys (>100 chars, dots) and messy pasted formats', async () => {
    const aqKey1 = 'AQ.Ab8RN6' + 'aB12_cD34-eF56'.repeat(8) + '.xyz987'; // >120 chars with dots
    const aqKey2 = 'AQ.Ab8RN6_SecondKeyExample_1234567890.end==';
    const legacyKey = 'AIzaSyLegacyKeyExample_123456789012345';
    const seenAuth = [];
    const env = makeBgEnv(async (url, opts) => {
      const key = opts && opts.headers && opts.headers['x-goog-api-key'];
      seenAuth.push({ key, hasBearer: !!(opts && opts.headers && opts.headers.Authorization) });
      if (url.includes('/models?')) {
        return makeResp(200, {
          models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }]
        });
      }
      return makeResp(200, { candidates: [{ content: { parts: [{ text: 'Neden?!' }] } }] });
    });

    // Mix BOM, quotes, env-var assignment, numbering, labels, and trailing commas
    const messyPaste = [
      '\uFEFFGEMINI_API_KEY="' + aqKey1 + '",',
      'Anahtar 2: ' + aqKey2,
      '3. \'' + legacyKey + '\';'
    ].join('\n');

    const res = await env.dispatch('addKey', { key: messyPaste });
    assert.equal(res.ok, true);
    assert.equal(res.added, 3);
    assert.equal(res.keyCount, 3);
    assert.ok(seenAuth.every((x) => !x.hasBearer), 'AQ. keys must only use x-goog-api-key, never Authorization: Bearer');
    assert.deepEqual(seenAuth.map((x) => x.key), [aqKey1, aqKey2, legacyKey]);

    // testGemini also works with AQ. key
    const tr = await env.dispatch('testGemini', { key: '"' + aqKey1 + '"' });
    assert.equal(tr.ok, true);

    // Clearly invalid short garbage still fails with helpful message
    const bad = await env.dispatch('addKey', { key: 'not_a_key' });
    assert.equal(bad.ok, false);
    assert.ok(bad.error.includes('AQ.'));
  });

  it('preserves core quota regression behavior (gemHttpError, fast 429 fail, daily fallback caching)', async () => {
    // 1. gemHttpError classification
    {
      const { ctx } = makeBgEnv();
      const e0 = ctx.gemHttpError(makeResp(429), { message: 'Quota exceeded, limit: 0', details: [] });
      assert.equal(e0.daily, true);
      const e205 = ctx.gemHttpError(makeResp(429), { message: 'Quota exceeded, limit: 205', details: [] });
      assert.equal(e205.daily, false);
    }

    // 2. Daily quota exhaustion caches under google key and skips autoRefill
    {
      let gemCalls = 0;
      const env = makeBgEnv(async (url) => {
        if (url.includes('generativelanguage.googleapis.com')) {
          gemCalls++;
          return makeResp(429, { error: { message: 'Quota exceeded, limit: 0', details: [] } });
        }
        throw new Error('unexpected url: ' + url);
      });
      const { ctx, storage } = env;
      storage.gem = { key: KEYS5[0], model: 'gemini-2.5-flash', models: ['gemini-2.5-flash'], think: true };
      const uniq = ['Hello world', 'How are you?', 'Goodbye'];
      const st = ctx.getTab(1);
      const ep = await ctx.episodeKey(1, { uniq }, 'en');
      Object.assign(st, {
        gen: 1, key: ep.key, cfgSig: ep.cfgSig, engine: ep.engine, subLang: 'en',
        uniq, kinds: ['line', 'line', 'line'], cues: [[0, 1, 0], [2, 3, 1], [4, 5, 2]],
        tr: [null, null, null], weak: [], total: 3, done: 0, status: 'translating', pos: 0
      });
      ctx.translateBatch = async (texts) => {
        const out = texts.map((t) => 'TR:' + t);
        out.method = 'çoklu (gtx)';
        return out;
      };
      await ctx.translateAll(1, st, 1);
      await new Promise((r) => setTimeout(r, 40));
      assert.equal(gemCalls, 1);
      assert.equal(vm.runInContext('GEMINFO.model', ctx), '');
      const localKey = ctx.localEpisodeKey(uniq, '', false, 'google');
      assert.deepEqual(clone(storage['c:' + localKey]), ['TR:Hello world', 'TR:How are you?', 'TR:Goodbye']);
      assert.deepEqual(clone(storage['c:' + ep.key]), [null, null, null]);
    }
  });

  it('preserves GEMINFO across getProgress polls instead of wiping keys during translation', async () => {
    const aqKey = 'AQ.Ab8RN6_ProgressTestKey_' + 'x9Y8z7'.repeat(14) + '.end';
    const env = makeBgEnv(async () => makeResp(200, {}));
    const { ctx, storage } = env;
    storage.gem = {
      keys: [
        { id: 'k_aq', label: 'A1', key: aqKey, models: ['gemini-2.5-flash'] },
        { id: 'k_az', label: 'A2', key: KEYS5[0], models: ['gemini-2.5-flash'] }
      ],
      activeKeyId: 'k_aq',
      model: 'gemini-2.5-flash'
    };
    const g = await ctx.getGem();
    ctx.refreshGemInfo(g);
    const st = ctx.getTab(1);
    Object.assign(st, { gen: 1, status: 'translating', done: 2, total: 10, log: [] });

    const p1 = await env.dispatch('getProgress');
    assert.equal(p1.gem.has, true);
    assert.equal(p1.gem.keyCount, 2);
    assert.equal(p1.gem.healthyKeys, 2);
    assert.equal(p1.gem.keyLabel, 'A1');
    assert.equal(p1.gem.keys.length, 2);
    assert.equal(p1.gem.coolingSec, 0);
    assert.equal(JSON.stringify(p1).includes(aqKey), false);
    assert.equal(JSON.stringify(p1).includes(KEYS5[0]), false);

    ctx.markGemBusy('gemini-2.5-flash', 25000, 'k_aq');
    ctx.markGemBusy('gemini-2.5-flash', 18000, 'k_az');
    const p2 = await env.dispatch('getProgress');
    assert.equal(p2.gem.has, true);
    assert.ok(p2.gem.coolingSec > 0 && p2.gem.coolingSec <= 18, 'coolingSec should reflect minimum cooldown across pool');
  });

  it('stays sticky on active healthy key across consecutive calls until 429 rotates it', async () => {
    const calls = [];
    let failKey1 = false;
    const env = makeBgEnv(async (url, opts) => {
      const key = opts.headers['x-goog-api-key'];
      const model = /models\/([^:]+):generateContent/.exec(url)[1];
      calls.push({ key, model });
      if (failKey1 && key === KEYS5[0]) {
        return makeResp(429, { error: { message: 'PerMinute limit', details: [{ retryDelay: '30s' }] } });
      }
      return makeResp(200, { candidates: [{ content: { parts: [{ text: '[{"i":0,"t":"Tamam"}]' }] } }] });
    });
    const { ctx, storage } = env;
    storage.gem = {
      keys: KEYS5.slice(0, 3).map((k, i) => ({ id: 'k_' + (i + 1), label: 'A' + (i + 1), key: k, models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'] })),
      activeKeyId: 'k_1',
      model: 'gemini-2.5-flash',
      think: false
    };
    const g = await ctx.getGem();

    // 3 consecutive healthy calls stay pinned to k_1 (no round-robin)
    for (let i = 0; i < 3; i++) await ctx.gemCallWithPolicy(g, 1, '[]', {});
    assert.deepEqual(calls.map((c) => c.key), [KEYS5[0], KEYS5[0], KEYS5[0]]);

    // 429 on k_1 rotates to k_2 on same preferred model
    failKey1 = true;
    await ctx.gemCallWithPolicy(g, 1, '[]', {});
    assert.equal(g.keyId, 'k_2');
    assert.equal(g.busyFallback, undefined);
    assert.equal(calls[calls.length - 1].model, 'gemini-2.5-flash');

    // Subsequent 2 calls remain pinned to k_2
    await ctx.gemCallWithPolicy(g, 1, '[]', {});
    await ctx.gemCallWithPolicy(g, 1, '[]', {});
    assert.deepEqual(calls.slice(-3).map((c) => c.key), [KEYS5[1], KEYS5[1], KEYS5[1]]);
    assert.ok(calls.every((c) => c.model === 'gemini-2.5-flash'));
  });

  it('rotates AQ. keys on 429 on same model and never leaks raw AQ. keys in popup/progress/report', async () => {
    const aqKeys = [
      'AQ.Ab8RN6_PoolOne_' + 'a1B2c3'.repeat(16) + '.one',
      'AQ.Ab8RN6_PoolTwo_' + 'd4E5f6'.repeat(16) + '.two',
      'AQ.Ab8RN6_PoolThree_' + 'g7H8i9'.repeat(16) + '.thr'
    ];
    const seen = [];
    const env = makeBgEnv(async (url, opts) => {
      const key = opts.headers['x-goog-api-key'];
      const model = /models\/([^:]+):generateContent/.exec(url)[1];
      seen.push({ key, model, hasBearer: !!opts.headers.Authorization });
      if (key !== aqKeys[2]) {
        return makeResp(429, { error: { message: 'Rate limit', details: [{ retryDelay: '20s' }] } });
      }
      return makeResp(200, { candidates: [{ content: { parts: [{ text: '[{"i":0,"t":"AQ3 hazır"}]' }] } }] });
    });
    const { ctx, storage } = env;
    storage.gem = {
      keys: aqKeys.map((k, i) => ({ id: 'aq_' + (i + 1), label: 'AQ' + (i + 1), key: k, models: ['gemini-2.5-flash', 'gemini-2.5-flash-lite'] })),
      activeKeyId: 'aq_1',
      model: 'gemini-2.5-flash',
      think: false
    };
    const st = ctx.getTab(1);
    Object.assign(st, {
      gen: 3, status: 'ready', engine: 'G3:gemini-2.5-flash', source: 'en',
      uniq: ['Hello'], kinds: ['line'], cues: [[0, 2, 0]], tr: ['Merhaba'], weak: [], done: 1, total: 1, log: []
    });

    const g = await ctx.getGem();
    const out = await ctx.gemCallWithPolicy(g, 1, '[]', {});
    assert.equal(out[0].t, 'AQ3 hazır');
    assert.equal(g.keyLabel, 'AQ3');
    assert.equal(g.busyFallback, undefined);
    assert.ok(seen.every((s) => !s.hasBearer && s.model === 'gemini-2.5-flash'));

    const popup = await env.dispatch('getPopupData');
    const prog = await env.dispatch('getProgress');
    const rep = await env.dispatch('exportReport');
    const info = vm.runInContext('GEMINFO', ctx);
    for (const [name, blob] of [['popup', popup], ['progress', prog], ['report', rep], ['GEMINFO', info]]) {
      const s = JSON.stringify(blob);
      for (const k of aqKeys) assert.equal(s.includes(k), false, name + ' must never leak raw AQ. key');
    }
  });

  it('sorts union model list by modelOrder, redacts keys in gemHttpError, and updates GEMINFO on busy/bad-key paths', async () => {
    // 1. sortByOrder union sorting under modelOrder: 'quota'
    {
      const { ctx } = makeBgEnv();
      const ng = ctx.normalizeGem({
        modelOrder: 'quota',
        keys: [
          { id: 'k_1', label: 'K1', key: KEYS5[0], models: ['gemini-2.5-flash'] },
          { id: 'k_2', label: 'K2', key: KEYS5[1], models: ['gemma-4-31b-it', 'gemini-2.5-flash-lite'] }
        ],
        activeKeyId: 'k_1'
      });
      assert.equal(ng.models[0], 'gemma-4-31b-it', 'quota order must place gemma first in union model list');
      assert.equal(ng.models[ng.models.length - 1], 'gemini-2.5-flash');
    }

    // 2. gemHttpError redacts key-like tokens before slicing (including _, digit, letter prefixes)
    {
      const { ctx } = makeBgEnv();
      const rawAq = 'AQ.Ab8RN6_LeakedInError_1234567890.end';
      const rawAz = 'AIzaSyLeakedInError_123456789012345';
      const errAq = ctx.gemHttpError(makeResp(401), { message: 'Invalid key ' + rawAq, details: [] });
      assert.ok(errAq.message.includes('[redacted]'));
      assert.equal(errAq.message.includes(rawAq), false);
      const errAz = ctx.gemHttpError(makeResp(400), { message: 'Bad key ' + rawAz, details: [] });
      assert.ok(errAz.message.includes('[redacted]'));
      assert.equal(errAz.message.includes(rawAz), false);

      const boundaryCases = [
        ['error_' + rawAz, rawAz],
        ['api_key_' + rawAq, rawAq],
        ['token1' + rawAz, rawAz],
        ['key' + rawAq, rawAq],
        ['Bearer' + rawAz, rawAz]
      ];
      for (const [msg, secret] of boundaryCases) {
        const err = ctx.gemHttpError(makeResp(401), { message: msg, details: [] });
        assert.ok(err.message.includes('[redacted]'), 'expected redaction for: ' + msg);
        assert.equal(err.message.includes(secret), false, 'leaked secret for: ' + msg);
        assert.equal(err.message.includes('AIza'), false, 'leaked AIza prefix for: ' + msg);
        assert.equal(err.message.includes('AQ.'), false, 'leaked AQ. prefix for: ' + msg);
      }
    }

    // 2b. discoverModels thrown errors are redacted in addKey (error + logs) and testGeminiKey
    {
      const rawAq = 'AQ.FakeNetErr_1234567890.PartB_XYZ';
      const env = makeBgEnv(async () => {
        throw new Error('Proxy failed for header x-goog-api-key=' + rawAq);
      });
      const addRes = await env.dispatch('addKey', { key: rawAq, label: 'ProxyTest' });
      assert.equal(addRes.ok, false);
      const errBody = addRes.error.slice(addRes.error.indexOf(': ') + 2);
      assert.equal(addRes.error.includes(rawAq), false, 'addKey error must redact raw key');
      assert.equal(addRes.error.includes('FakeNetErr'), false, 'addKey error must not leak key body');
      assert.equal(errBody.includes('AQ.'), false, 'addKey error body must not contain AQ. prefix');
      assert.ok(errBody.includes('[redacted]'), 'addKey error body should include [redacted]');
      const logJoined = env.logs.join('\n') + '\n' + (env.ctx.getTab(1).log || []).join('\n');
      assert.equal(logJoined.includes(rawAq), false, 'logs must not leak raw key from addKey');
      assert.equal(logJoined.includes('FakeNetErr'), false, 'logs must not leak key body from addKey');

      const testRes = await env.dispatch('testGemini', { key: rawAq });
      assert.equal(testRes.ok, false);
      assert.equal(testRes.error.includes(rawAq), false, 'testGeminiKey error must redact raw key');
      assert.equal(testRes.error.includes('FakeNetErr'), false, 'testGeminiKey error must not leak key body');
      assert.equal(testRes.error.includes('AQ.'), false, 'testGeminiKey error must not contain AQ. prefix');
    }

    // 3. switchAfterBusy cooling exhaustion refreshes GEMINFO.coolingSec immediately
    {
      const env = makeBgEnv(async () => makeResp(429, { error: { message: 'PerMinute', details: [{ retryDelay: '30s' }] } }));
      const { ctx, storage } = env;
      storage.gem = {
        keys: KEYS5.slice(0, 2).map((k, i) => ({ id: 'k_' + (i + 1), label: 'K' + (i + 1), key: k, models: ['gemini-2.5-flash'] })),
        activeKeyId: 'k_1',
        model: 'gemini-2.5-flash'
      };
      const g = await ctx.getGem();
      ctx.refreshGemInfo(g);
      assert.equal(vm.runInContext('GEMINFO.coolingSec', ctx), 0);
      await ctx.gemCallWithPolicy(g, 1, '[]', {});
      assert.ok(vm.runInContext('GEMINFO.coolingSec', ctx) > 0, 'GEMINFO.coolingSec must update immediately on cooling exhaustion');

      // Real switchAfterBusy rotation updates GEMINFO.keyId/keyLabel to k_2 without overwriting storage.local user preference
      ctx.resetGemRate();
      const gRot = await ctx.getGem();
      gRot.keys[0].label = 'Anahtar 1';
      gRot.keys[1].label = 'Anahtar 2';
      gRot.keyLabel = 'Anahtar 1';
      ctx.refreshGemInfo(gRot);
      assert.equal(vm.runInContext('GEMINFO.keyId', ctx), 'k_1');
      assert.equal(vm.runInContext('GEMINFO.keyLabel', ctx), 'Anahtar 1');
      const rotRes = await ctx.switchAfterBusy(gRot, 1, 'gemini-2.5-flash', 'k_1', '429', new Set(), 20000);
      assert.equal(rotRes, true);
      assert.equal(gRot.keyId, 'k_2');
      assert.equal(vm.runInContext('GEMINFO.keyId', ctx), 'k_2', 'GEMINFO.keyId must follow rotated k_2 without manual activeKeyId override');
      assert.equal(vm.runInContext('GEMINFO.keyLabel', ctx), 'Anahtar 2', 'GEMINFO.keyLabel must follow rotated k_2');
      assert.equal(vm.runInContext('GEMINFO.keys', ctx).find((k) => k.id === 'k_1').cooling, true);
      assert.equal(storage.gem.activeKeyId, 'k_1', 'runtime rotation must not overwrite storage.local activeKeyId user preference');

      // Concurrent switchAfterBusy early return (g already on healthy k_2 via applyGemCandidate) still refreshes k_1.cooling
      ctx.resetGemRate();
      const gConc = await ctx.getGem();
      ctx.applyGemCandidate(gConc, { key: KEYS5[1], keyId: 'k_2', keyLabel: 'K2', model: 'gemini-2.5-flash' });
      ctx.refreshGemInfo(gConc);
      const beforeK1 = vm.runInContext('GEMINFO.keys', ctx).find((k) => k.id === 'k_1');
      assert.equal(beforeK1.cooling, false);
      const busyRes = await ctx.switchAfterBusy(gConc, 1, 'gemini-2.5-flash', 'k_1', '429', new Set(), 20000);
      assert.equal(busyRes, true);
      assert.equal(gConc.keyId, 'k_2');
      const afterK1 = vm.runInContext('GEMINFO.keys', ctx).find((k) => k.id === 'k_1');
      assert.equal(afterK1.cooling, true, 'switchAfterBusy early return must refresh GEMINFO.keys[i].cooling immediately');
    }

    // 4. switchAfterBadKey avoids marking pool bad when remaining key is cooling and honors curSlot guard
    {
      const env = makeBgEnv();
      const { ctx, storage } = env;
      storage.gem = {
        keys: KEYS5.slice(0, 2).map((k, i) => ({ id: 'k_' + (i + 1), label: 'K' + (i + 1), key: k, models: ['gemini-2.5-flash'] })),
        activeKeyId: 'k_1',
        model: 'gemini-2.5-flash'
      };
      const g = await ctx.getGem();
      ctx.markGemBusy('gemini-2.5-flash', 20000, 'k_2');
      const stopRes = await ctx.switchAfterBadKey(g, 1, 'k_1', 401, new Set());
      assert.equal(stopRes.action, 'stop');
      assert.equal(g.bad, false, 'remaining non-bad cooling key must not mark whole pool bad');
      assert.equal(vm.runInContext('GEMINFO.bad', ctx), false);
      assert.equal(vm.runInContext('GEMINFO.healthyKeys', ctx), 1);

      // Concurrent stale 401 guard: g already rotated to healthy k_2
      ctx.resetGemRate();
      const g2 = {
        keys: KEYS5.slice(0, 2).map((k, i) => ({ id: 'k_' + (i + 1), label: 'K' + (i + 1), key: k, models: ['gemini-2.5-flash'], bad: false })),
        key: KEYS5[1], keyId: 'k_2', keyLabel: 'K2', activeKeyId: 'k_2', model: 'gemini-2.5-flash', models: ['gemini-2.5-flash']
      };
      const guardRes = await ctx.switchAfterBadKey(g2, 1, 'k_1', 401, new Set());
      assert.equal(guardRes.action, 'switched');
      assert.equal(g2.keyId, 'k_2');
    }

    // 5. onGemError redacts net TypeError and generic Error echoing raw AQ. / AIza keys across gstat, log, console, and report
    {
      const rawAq = 'AQ.Ab8RN6_OnGemNetLeak_9876543210.PartB_XYZ';
      const rawAz = 'AIzaSyOnGemGenLeak_9876543210_ABCDEF';
      const env = makeBgEnv();
      const { ctx, storage } = env;
      storage.gem = {
        keys: [{ id: 'k_1', label: 'K1', key: rawAq, models: ['gemini-2.5-flash'] }],
        activeKeyId: 'k_1',
        model: 'gemini-2.5-flash'
      };
      const st = ctx.getTab(1);
      st.uniq = ['Hello'];
      st.cues = [[0, 1, 0]];
      st.tr = ['Merhaba'];
      const g = await ctx.getGem();
      await ctx.onGemError(new TypeError('Failed to fetch: x-goog-api-key=' + rawAq), g, 1, 0, new Set());
      await ctx.onGemError(new Error('Proxy error echoing x-goog-api-key=' + rawAz), g, 1, 0, new Set());
      const errText = JSON.stringify((st.gstat && st.gstat.errors) || []);
      const tabLog = (st.log || []).join('\n');
      const conLog = env.logs.join('\n');
      const report = await ctx.buildEpisodeReport(1);
      assert.equal(report.ok, true, 'buildEpisodeReport must succeed');
      const reportText = report.text || '';
      for (const [surface, content] of [
        ['st.gstat.errors', errText],
        ['st.log', tabLog],
        ['env.logs', conLog],
        ['buildEpisodeReport', reportText]
      ]) {
        assert.equal(content.includes(rawAq), false, surface + ' must not leak raw AQ. key');
        assert.equal(content.includes(rawAz), false, surface + ' must not leak raw AIza key');
        assert.equal(content.includes('OnGemNetLeak'), false, surface + ' must not leak AQ. key body');
        assert.equal(content.includes('OnGemGenLeak'), false, surface + ' must not leak AIza key body');
        assert.ok(content.includes('[redacted]'), surface + ' must contain [redacted]');
      }
    }

    // 6. switchAfterDailyQuota early return refreshes GEMINFO.keys[i].dailyOut
    {
      const env = makeBgEnv();
      const { ctx, storage } = env;
      storage.gem = {
        keys: KEYS5.slice(0, 2).map((k, i) => ({ id: 'k_' + (i + 1), label: 'K' + (i + 1), key: k, models: ['gemini-2.5-flash'] })),
        activeKeyId: 'k_1',
        model: 'gemini-2.5-flash'
      };
      const g = await ctx.getGem();
      ctx.applyGemCandidate(g, { key: KEYS5[1], keyId: 'k_2', keyLabel: 'K2', model: 'gemini-2.5-flash' });
      ctx.refreshGemInfo(g);
      assert.equal(vm.runInContext('GEMINFO.keys', ctx).find((k) => k.id === 'k_1').dailyOut, false);
      const act = await ctx.switchAfterDailyQuota(g, 1, 'gemini-2.5-flash', 'k_1', new Set());
      assert.equal(act, 'switched');
      assert.equal(g.keyId, 'k_2');
      assert.equal(vm.runInContext('GEMINFO.keyId', ctx), 'k_2');
      assert.equal(vm.runInContext('GEMINFO.keys', ctx).find((k) => k.id === 'k_1').dailyOut, true, 'switchAfterDailyQuota early return must refresh GEMINFO.keys[i].dailyOut');
    }

    // 7. addKey non-Error string throw retains redacted text (not empty suffix)
    {
      const rawAq = 'AQ.StrThrowSecret_9876543210.End_XYZ';
      const env = makeBgEnv(async () => {
        throw 'Raw string boom x-goog-api-key=' + rawAq;
      });
      const res = await env.dispatch('addKey', { key: rawAq, label: 'StrThrow' });
      assert.equal(res.ok, false);
      const errBody = res.error.slice(res.error.indexOf(': ') + 2);
      assert.ok(errBody.includes('Raw string boom'), 'non-Error string throw must retain message text');
      assert.ok(errBody.includes('[redacted]'), 'non-Error string throw must redact key');
      assert.equal(errBody.includes(rawAq), false);
      assert.equal(errBody.includes('StrThrowSecret'), false);
    }

    // 8. router.js catch-all and pipeline.js startJob redact raw keys
    {
      const rawAq = 'AQ.RoutePipeSecret_9876543210.End_XYZ';
      const env = makeBgEnv();
      const { ctx } = env;
      // router.js catch-all
      vm.runInContext('HANDLERS.__testLeak = async () => { throw new Error("Boom " + ' + JSON.stringify(rawAq) + '); };', ctx);
      const rRes = await env.dispatch('__testLeak');
      assert.equal(rRes.ok, false);
      assert.ok(rRes.error.includes('[redacted]'), 'router.js catch-all must redact raw key');
      assert.equal(rRes.error.includes(rawAq), false);
      assert.equal(rRes.error.includes('RoutePipeSecret'), false);

      // pipeline.js startJob catch
      const st = ctx.getTab(1);
      st.gen = 7;
      ctx.translateAll = async () => { throw new Error('Pipeline boom ' + rawAq); };
      await ctx.startJob(1, st, 7);
      const pLog = (st.log || []).join('\n');
      assert.ok(pLog.includes('[redacted]'), 'pipeline.js startJob log must redact raw key');
      assert.equal(pLog.includes(rawAq), false);
      assert.equal(pLog.includes('RoutePipeSecret'), false);
    }
  });
});
