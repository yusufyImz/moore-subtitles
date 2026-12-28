'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { makeBgEnv, makeResp } = require('./helpers');

const clone = (x) => JSON.parse(JSON.stringify(x));

describe('Phase 4 profile and study tools', () => {
  it('exports complete non-secret profile data with optional translation cache and restores it without keys', async () => {
    const source = makeBgEnv();
    Object.assign(source.storage, {
      settings: { dual: true, fontScale: 1.2, secretLikeUnknown: 'must not export' },
      gem: { key: 'TEST_API_KEY_SENTINEL_NOT_A_CREDENTIAL', model: 'gemini-2.5-flash', quotaSaver: true, keys: [{ id: 'key-1', key: 'TEST_API_KEY_SENTINEL_NOT_A_CREDENTIAL' }] },
      off: { mode: 'backup', lowPower: false, ready: true, verified: true, localPath: '/private/model' },
      glossary: 'Luffy = Luffy',
      seriesGlossaries: { frieren: 'Fern = Fern' },
      seriesHonorifics: { frieren: false },
      syncOffsets: { series: { frieren: 1.5 }, episodes: { frieren: { ABCDE: -0.5 } } },
      prefLang: 'en',
      vocab: [{ word: 'cat', tr: 'kedi', en: 'The cat is sleeping.', ctxTr: 'Kedi uyuyor.', series: 'Frieren', time: 65 }],
      cidx: ['episode-key'],
      'c:episode-key': ['Merhaba']
    });

    const profile = await source.ctx.exportCacheBackup(false);
    assert.equal(profile.version, 2);
    assert.equal(profile.apiKeysIncluded, false);
    assert.equal(profile.entries && Object.keys(profile.entries).length, 0);
    assert.equal(profile.cidx, undefined);
    assert.equal(profile.settings.dual, true);
    assert.equal(profile.settings.enabled, true);
    assert.equal(profile.settings.secretLikeUnknown, undefined);
    assert.deepEqual(clone(profile.gemPrefs), {
      think: true, autoGlossary: true, quotaSaver: true, paused: false,
      modelOrder: 'balanced', model: 'gemini-2.5-flash'
    });
    assert.deepEqual(clone(profile.offline), { mode: 'backup', lowPower: false, variant: 'q8', opt: 'all', remap: false });
    assert.equal(JSON.stringify(profile).includes('TEST_API_KEY_SENTINEL_NOT_A_CREDENTIAL'), false);
    assert.equal(JSON.stringify(profile).includes('/private/model'), false);

    const withCache = await source.ctx.exportCacheBackup(true);
    assert.equal(withCache.entries['c:episode-key'][0], 'Merhaba');

    const target = makeBgEnv();
    target.storage.gem = { key: 'TEST_KEEP_SENTINEL', keys: [{ id: 'keep', key: 'TEST_KEEP_SENTINEL' }] };
    target.storage.settings = { enabled: false, hideSongs: true, staleCustomSetting: true };
    target.storage.seriesGlossaries = { stale: 'remove on full restore' };
    const imported = await target.ctx.importCacheBackup(profile);
    assert.equal(imported.ok, true);
    assert.equal(target.storage.settings.dual, true);
    assert.equal(target.storage.settings.enabled, true, 'full restore reinstates default-valued settings too');
    assert.equal(target.storage.settings.staleCustomSetting, undefined, 'full restore replaces unknown settings');
    assert.equal(target.storage.settings.hideSongs, false);
    assert.equal(target.storage.seriesGlossaries.stale, undefined);
    assert.equal(target.storage.gem.key, 'TEST_KEEP_SENTINEL');
    assert.equal(target.storage.gem.quotaSaver, true);
    assert.equal(target.storage.off.ready, undefined, 'model download verification is device-local');
    assert.equal(target.storage.seriesHonorifics.frieren, false);
    assert.equal(target.storage.syncOffsets.episodes.frieren.ABCDE, -0.5);
    assert.equal(target.storage.vocab[0].time, 65);
  });

  it('clears profile data without deleting Gemini credentials', async () => {
    const env = makeBgEnv();
    Object.assign(env.storage, {
      settings: { dual: true }, glossary: 'term', seriesGlossaries: { show: 'rule' },
      seriesHonorifics: { show: false }, syncOffsets: { series: { show: 1 }, episodes: {} },
      prefLang: 'en', vocab: [{ word: 'cat' }], cidx: ['one'], 'c:one': ['value'],
      gemUsage: { models: {} },
      gem: { key: 'TEST_KEEP_SENTINEL', keys: [{ id: 'keep', key: 'TEST_KEEP_SENTINEL' }], quotaSaver: true }
    });
    const result = await env.ctx.clearProfileData();
    assert.equal(result.ok, true);
    for (const key of ['settings', 'glossary', 'seriesGlossaries', 'seriesHonorifics', 'syncOffsets', 'prefLang', 'vocab', 'cidx', 'c:one', 'gemUsage']) {
      assert.equal(env.storage[key], undefined, key + ' cleared');
    }
    assert.equal(env.storage.gem.key, 'TEST_KEEP_SENTINEL');
    assert.equal(env.storage.gem.quotaSaver, false);
  });

  it('refuses oversized cache backups instead of exporting files that import will reject', async () => {
    const env = makeBgEnv();
    env.storage.cidx = ['large-episode'];
    env.storage['c:large-episode'] = ['x'.repeat(30 * 1024 * 1024)];
    const result = await env.ctx.exportCacheBackup(true);
    assert.equal(result.ok, false);
    assert.match(result.error, /30 MB/);
    const profileOnly = await env.ctx.exportCacheBackup(false);
    assert.equal(profileOnly.ok, undefined);
    assert.deepEqual(Object.keys(profileOnly.entries), []);
  });

  it('exports Anki CSV and TSV with full sentence context, series, and playback time', async () => {
    const env = makeBgEnv();
    env.storage.vocab = [{
      word: '=cat', tr: 'kedi', defs: ['noun: animal'], en: 'The cat is sleeping.',
      ctxTr: 'Kedi uyuyor.', series: 'Frieren', time: 65, sl: 'en'
    }];
    const csv = await env.ctx.exportVocabCsv('csv');
    const tsv = await env.ctx.exportVocabCsv('tsv');
    assert.equal(csv.ok, true);
    assert.match(csv.csv, /#separator:Comma/);
    assert.match(csv.csv, /#columns:.*Zaman/);
    assert.match(csv.csv, /"'=cat"/);
    assert.match(csv.csv, /"Frieren","00:01:05","en"/);
    assert.equal(tsv.filename.endsWith('.tsv'), true);
    assert.match(tsv.csv, /#separator:Tab/);
    assert.ok(tsv.csv.includes('The cat is sleeping.\tKedi uyuyor.\tFrieren\t00:01:05\ten'));
    assert.equal(env.ctx.formatVocabTime(null), '');
  });

  it('saves the clicked subtitle sentence, series, and playback timestamp to the vocabulary', async () => {
    const env = makeBgEnv(async () => makeResp(200, [[['kedi']], []]));
    const result = await env.ctx.lookupWord('cat', {
      sl: 'en', save: true, en: 'The cat is sleeping.', ctxTr: 'Kedi uyuyor.', series: 'Show', time: 87
    }, 1);
    assert.equal(result.ok, true);
    const [entry] = await env.ctx.getVocab();
    assert.equal(entry.en, 'The cat is sleeping.');
    assert.equal(entry.ctxTr, 'Kedi uyuyor.');
    assert.equal(entry.time, 87);
    assert.match(entry.series, /Test Show/);
  });

  it('keeps manual cue edits across in-flight translation and patches cache/export data', async () => {
    const env = makeBgEnv();
    const { ctx, storage } = env;
    const st = ctx.getTab(1);
    Object.assign(st, {
      gen: 7, key: 'manual-edit-episode', uniq: ['This is a test.'], tr: ['Old text'],
      weak: [1], fixedIdx: [], total: 1, done: 1,
      cues: [[0, 3, 0]], status: 'translating'
    });
    const result = await ctx.editCue(1, 0, '  Bu bir denemedir.\r\n  ', 7);
    assert.deepEqual(clone(result), { ok: true, uIdx: 0, tr: 'Bu bir denemedir.' });
    assert.equal(st.tr[0], 'Bu bir denemedir.');
    ctx.st = st;
    assert.equal(vm.runInContext('canFill(st, 0, false)', ctx), false, 'later translation batches cannot overwrite a manual correction');
    assert.equal(storage['c:manual-edit-episode'][0], 'Bu bir denemedir.');
    assert.match(ctx.exportSrt(st.cues, st.uniq, st.tr, {}), /Bu bir denemedir\./);
    assert.equal((await ctx.editCue(1, 0, 'stale edit', 6)).error, 'Bölüm değişti');
    assert.equal((await ctx.editCue(1, 0, '   ', 7)).ok, false);
    assert.equal((await ctx.editCue(1, 0, 'x'.repeat(501), 7)).ok, false);
  });

  it('reports daily token/request history, per-key 429 counts, and cache hit rate', async () => {
    const { ctx } = makeBgEnv();
    await ctx.usageCount('gemini-2.5-flash');
    await ctx.usageTokens('gemini-2.5-flash', { promptTokenCount: 12, candidatesTokenCount: 7, thoughtsTokenCount: 3 });
    await ctx.usageRate429('gemini-2.5-flash', 'key-1');
    const usage = await ctx.usageSummary('gemini-2.5-flash');
    assert.equal(usage.n, 1);
    assert.equal(usage.history.at(-1).n, 1);
    assert.equal(usage.history.at(-1).inTok, 12);
    assert.equal(usage.keyStats[0].rate429, 1);
    assert.equal(usage.keyStats[0].keyId, 'key-1');

    await ctx.cacheGet('missing');
    await ctx.cacheSet('present', ['value']);
    await ctx.cacheGet('present');
    const cache = await ctx.getCacheStats();
    assert.equal(cache.hits, 1);
    assert.equal(cache.misses, 1);
    assert.equal(cache.hitRate, 0.5);
  });

  it('bounds usage history and key telemetry memory while dropping unsafe stored property names', async () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      day: '2026-01-' + String(i + 1).padStart(2, '0'), n: i, inTok: 0, outTok: 0, thinkTok: 0
    }));
    const keyStats = Object.fromEntries(Array.from({ length: 30 }, (_, i) => ['k' + i, { n: i + 1 }]));
    Object.defineProperty(keyStats, '__proto__', { value: { n: 9 }, enumerable: true });
    const { ctx } = makeBgEnv(null, { localData: { gemUsage: { history, keyStats } } });
    const usage = await ctx.usageSummary('gemini-2.5-flash');
    assert.equal(usage.history.length, 14);
    assert.equal(usage.history[0].day, '2026-01-07');
    assert.ok(usage.keyStats.length <= 24);
    assert.equal(usage.keyStats.some((item) => item.keyId === '__proto__'), false);
  });

  it('limits popup bootstrap vocabulary payload while preserving the full count', async () => {
    const vocab = Array.from({ length: 30 }, (_, i) => ({ word: 'word' + i, tr: 'çeviri' + i }));
    const env = makeBgEnv(null, { localData: { vocab } });
    const payload = await env.dispatch('getPopupData');
    assert.equal(payload.vocabCount, 30);
    assert.equal(payload.vocab.length, 20);
    assert.equal(payload.vocab[19].word, 'word19');
  });

  it('records an actual Gemini 429 against the failing key without persisting its credential', async () => {
    const env = makeBgEnv(async () => makeResp(429, { error: { message: 'Resource exhausted' } }));
    await assert.rejects(env.ctx.gemPostAdaptive({
      key: 'TEST_API_KEY_SENTINEL', keyId: 'key-429', model: 'gemini-2.5-flash'
    }, 'system', 'request', 0.2, env.ctx.GEM_LINES_SCHEMA, false, 1000));
    await new Promise((resolve) => setTimeout(resolve, 850));
    const usage = await env.ctx.usageSummary('gemini-2.5-flash');
    assert.equal(usage.keyStats.find((x) => x.keyId === 'key-429').rate429, 1);
    assert.equal(env.storage.gemUsage.keyStats['key-429'].n, 1);
    assert.equal(JSON.stringify(env.storage.gemUsage).includes('TEST_API_KEY_SENTINEL'), false);
  });
});
