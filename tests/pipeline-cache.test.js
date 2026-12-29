'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { makeBgEnv, makeResp } = require('./helpers');

const TEST_KEY = 'AIzaTestKeySingle_123456789012345';
const clone = (x) => JSON.parse(JSON.stringify(x));

describe('Pipeline optimization, Google URL safety, cache reuse & offline dictionary', () => {
  it('applies token diet: filters relevant character names and shrinks context under quotaSaver', async () => {
    const { ctx } = makeBgEnv();
    const bigCast = [
      'Frieren', 'Fern', 'Stark', 'Himmel', 'Heiter', 'Eisen', 'Sein', 'Flamme',
      'Serie', 'Aura', 'Lugner', 'Linie', 'Draht', 'Kanne', 'Lawine'
    ];
    const filtered = clone(ctx.relevantCharacterNames(
      bigCast,
      [{ text: 'Hurry up, Fern!' }],
      ['Frieren is waiting.'],
      []
    ));
    assert.ok(filtered.includes('Frieren') && filtered.includes('Fern'));
    assert.equal(filtered.length, 6, 'matched 2 + at most 4 fallback names, trimming excess cast');

    const uniq = Array.from({ length: 12 }, (_, i) => 'Line ' + i);
    const st = {
      uniq,
      speakers: uniq.map(() => 'Spk'),
      kinds: uniq.map(() => 'line'),
      tr: uniq.map(() => '')
    };
    const job = {
      st,
      order: { startTimes: uniq.map((_, i) => i * 2), fullOrder: uniq.map((_, i) => i), posOf: new Map(uniq.map((_, i) => [i, i])) },
      g: { quotaSaver: false, models: ['gemini-2.5-flash'], key: TEST_KEY, keyId: 'k1', model: 'gemini-2.5-flash' }
    };
    const normal = ctx.gemBatchInput(job, { idx: [6, 7] });
    assert.equal(normal.before.length, 5);
    assert.equal(normal.after.length, 3);

    job.g.quotaSaver = true;
    const diet = ctx.gemBatchInput(job, { idx: [6, 7] });
    assert.equal(diet.before.length, 2);
    assert.equal(diet.after.length, 1);
  });

  it('injects the active series glossary into Gemini instructions and selects prefetch batches near playback', async () => {
    const env = makeBgEnv();
    const { ctx, storage } = env;
    storage.seriesGlossaries = { 'test show': 'Frieren = Frieren\nFern = Fern' };

    const glossary = await ctx.getEffectiveGlossary(1);
    assert.match(glossary, /Frieren = Frieren/);
    const prompt = ctx.gemSystemText(ctx.GEM_SYSTEM, glossary);
    assert.ok(prompt.includes(ctx.GEM_GLOSSARY_HEADER));
    assert.match(prompt, /Fern = Fern/);

    const batches = [
      { idx: [0], t1: 30, taken: false },
      { idx: [1], t1: 90, taken: false },
      { idx: [2], t1: 150, taken: false }
    ];
    assert.equal(ctx.nextBatch(batches, 125).idx[0], 2);
  });

  it('splits first urgent batch to <=12 lines and <=1200 chars, and shrinks oversized batches after MAX_TOKENS', async () => {
    const env = makeBgEnv(async (url, opts) => {
      const body = JSON.parse(opts.body);
      const userTxt = body.contents[0].parts[0].text;
      const itemsMatch = /ÇEVİR:\n([\s\S]+)$/.exec(userTxt);
      const items = itemsMatch ? JSON.parse(itemsMatch[1]) : [];
      if (items.length > 22 && !env._truncatedOnce) {
        env._truncatedOnce = true;
        return makeResp(200, {
          candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '[{"i":0,"t":"Kısmi"}' }] } }]
        });
      }
      return makeResp(200, {
        candidates: [{ content: { parts: [{ text: JSON.stringify(items.map((it) => ({ i: it.i, t: 'TR:' + it.text }))) }] } }]
      });
    });
    const { ctx, storage } = env;
    storage.gem = { key: TEST_KEY, model: 'gemini-2.5-flash', models: ['gemini-2.5-flash'], think: false };

    const seenBatchSizes = [];
    const origRunBatch = ctx.runBatch;
    ctx.runBatch = async (job, b, urgent) => {
      seenBatchSizes.push({ len: b.idx.length, urgent: !!urgent });
      return origRunBatch(job, b, urgent);
    };

    // 140 lines -> 4 batches (40,40,40,20); urgent split caps first <=12 lines, later wave shrinks >22 to half
    const uniq = Array.from({ length: 140 }, (_, i) => `Short dialogue line ${i}`);
    const st = ctx.getTab(1);
    const ep = await ctx.episodeKey(1, { uniq }, 'en');
    Object.assign(st, {
      gen: 1, key: ep.key, cfgSig: ep.cfgSig, engine: ep.engine, subLang: 'en',
      uniq, kinds: uniq.map(() => 'line'), cues: uniq.map((_, i) => [i, i + 0.5, i]),
      tr: uniq.map(() => null), weak: [], total: uniq.length, done: 0, status: 'translating', pos: 0
    });
    ctx.translateBatch = async (texts) => { const o = texts.map((t) => 'G:' + t); o.method = 'gtx'; return o; };
    await ctx.translateAll(1, st, 1);

    assert.ok(seenBatchSizes[0].urgent, 'first batch ran as urgent');
    assert.ok(seenBatchSizes[0].len <= 12, 'first urgent batch <= 12 lines, got ' + seenBatchSizes[0].len);
    assert.ok(seenBatchSizes.some((x) => !x.urgent && x.len === 20), 'adaptive shrinking halved subsequent 40-line batch after truncation');
    ctx.clearRefillTimer(1);
  });

  it('uses Google worker plan when all Gemini models/keys are cooling at episode start', async () => {
    const env = makeBgEnv();
    const { ctx, storage } = env;
    storage.gem = {
      keys: [{ id: 'k_1', label: 'A1', key: TEST_KEY, models: ['gemini-2.5-flash'] }],
      activeKeyId: 'k_1',
      model: 'gemini-2.5-flash'
    };
    ctx.markGemBusy('gemini-2.5-flash', 60000, 'k_1');
    const st = ctx.getTab(1);
    const uniq = Array.from({ length: 30 }, (_, i) => 'Line ' + i);
    Object.assign(st, {
      gen: 2, key: 'ep_cool', cfgSig: 'sig', engine: 'G2:gemini-2.5-flash', subLang: 'en',
      uniq, kinds: uniq.map(() => 'line'), cues: uniq.map((_, i) => [i, i + 1, i]),
      tr: uniq.map(() => null), weak: [], total: 30, done: 0, status: 'translating', pos: 0
    });
    const job = await ctx.prepareJob(1, st, 2);
    assert.equal(job.workerPlan, 'google');
    assert.ok(job.batches[0].idx.length <= 25, 'must slice into Google-sized <=25 line batches while cooling');
  });

  it('pre-splits gtxMulti requests exceeding GTX_MULTI_URL_MAX and recovers partial splits', async () => {
    const requestedUrls = [];
    const env = makeBgEnv(async (url) => {
      requestedUrls.push(url);
      const qs = [...new URL(url).searchParams.getAll('q')];
      return makeResp(200, qs.map((q) => 'TR:' + q.slice(0, 6)));
    });
    const { ctx } = env;
    const hugeLines = Array.from({ length: 14 }, (_, i) => 'Long segment ' + i + ' ' + encodeURIComponent('äöü ').repeat(20));
    const res = clone(await ctx.gtxMulti(hugeLines, 'en'));
    assert.equal(res.length, 14);
    assert.ok(requestedUrls.length >= 2, 'oversized gtxMulti batch must split safely');
    assert.ok(requestedUrls.every((u) => u.length <= 3850), 'every chunk stays under URL safety ceiling');
  });

  it('reuses partial cross-model Gemini and Google fallback caches inside loadFromCache', async () => {
    const env = makeBgEnv();
    const { ctx, storage } = env;
    storage.gem = {
      keys: [{ id: 'k_1', label: 'A1', key: TEST_KEY, models: ['gemini-2.5-flash', 'gemma-4-31b-it'] }],
      activeKeyId: 'k_1',
      model: 'gemini-2.5-flash'
    };
    const uniq = ['One', 'Two', 'Three'];
    const st = ctx.getTab(1);
    const epPrimary = await ctx.episodeKey(1, { uniq }, 'en');
    // Seed cache for gemma-4-31b-it (alt model) line 0 and google fallback line 1
    storage.gem.model = 'gemma-4-31b-it';
    const epAlt = await ctx.episodeKey(1, { uniq }, 'en');
    storage['c:' + epAlt.key] = ['Bir', null, null];
    const gKey = ctx.localEpisodeKey(uniq, '', false, 'google');
    storage['c:' + gKey] = [null, 'İki', null];
    storage.gem.model = 'gemini-2.5-flash';

    ctx.startEpisode(st, {
      gen: 3, key: epPrimary.key, cfgSig: epPrimary.cfgSig, engine: epPrimary.engine,
      parsed: { uniq, kinds: ['line', 'line', 'line'], cues: [[0, 1, 0], [1, 2, 1], [2, 3, 2]], rawCount: 3 }
    });
    const ok = await ctx.loadFromCache(1, st, 3, epPrimary.altKeys);
    assert.equal(ok, true);
    assert.equal(st.tr[0], 'Bir');
    assert.equal(st.weak[0], 0, 'cross-model Gemini cache preserved as strong');
    assert.equal(st.tr[1], 'İki');
    assert.equal(st.weak[1], 1, 'Google fallback cache marked as weak for Gemini upgrade');
    assert.equal(st.tr[2], null);
  });

  it('enforces raised cache limits (150/200), wider cue lookahead (5/7), and offline dictionary fallback', async () => {
    const offReplies = [];
    const env = makeBgEnv(async () => makeResp(500, {}), {
      onCreateOffscreen(doc, ch) {
        const nonce = new URL('chrome-extension://x/' + doc.url).searchParams.get('n');
        setTimeout(() => ch.runtime.sendMessage({ offline: true, role: 'host', op: 'hello', hostId: 'h1', nonce }), 5);
      }
    });
    const { ctx, chrome } = env;
    assert.equal(vm.runInContext('CACHE_MAX', ctx), 150);
    assert.equal(vm.runInContext('CACHE_IMPORT_MAX', ctx), 200);
    assert.equal(vm.runInContext('PRIO_TARGETS', ctx), 5);
    assert.equal(vm.runInContext('PRIO_LOOKAHEAD', ctx), 7);

    env.storage.off = { ready: true, verified: true, mode: 'backup', lowPower: false };
    const origSend = chrome.runtime.sendMessage;
    chrome.runtime.sendMessage = async (msg) => {
      if (msg && msg.offline && msg.op === 'translate') {
        offReplies.push(msg);
        return { ok: true, out: ['kararlı'] };
      }
      return origSend(msg);
    };

    const w = await ctx.lookupWord('determined', { sl: 'en', save: false });
    assert.equal(w.ok, true);
    assert.equal(w.tr, 'kararlı');
    assert.equal(offReplies.length, 1);
  });

  it('memoizes getCacheStats and invalidates immediately on cacheSet/clearCache', async () => {
    let getCalls = 0;
    const env = makeBgEnv();
    const { ctx, chrome } = env;
    const origGet = chrome.storage.local.get;
    chrome.storage.local.get = async (keys) => {
      if (keys === 'cidx') getCalls++;
      return origGet(keys);
    };
    chrome.storage.local.getBytesInUse = async () => 2048;

    await ctx.cacheSet('epA', ['Merhaba']);
    const s1 = await ctx.getCacheStats();
    const s2 = await ctx.getCacheStats();
    assert.equal(s1.count, 1);
    assert.equal(s2.bytes, 2048);
    const cAfterSecondRead = getCalls;
    await ctx.getCacheStats();
    assert.equal(getCalls, cAfterSecondRead, 'repeated getCacheStats calls must hit memory memo');

    await ctx.clearCache();
    const s3 = await ctx.getCacheStats();
    assert.equal(s3.count, 0, 'clearCache invalidates memoized stats immediately');
  });
});
