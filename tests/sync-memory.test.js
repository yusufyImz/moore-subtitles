'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeBgEnv } = require('./helpers');

describe('Episode and series sync memory', () => {
  it('remembers an episode offset, then promotes it to the whole series without changing global settings', async () => {
    const env = makeBgEnv();
    const { ctx, storage } = env;
    storage.settings = { delay: 1.5 };
    const st = ctx.getTab(1);
    st.pageUrl = 'https://www.crunchyroll.com/watch/G123456/test-episode';
    st.srcPage = st.pageUrl;

    const fallback = await ctx.effectiveEpisodeSync(1);
    assert.equal(fallback.delay, 1.5);
    assert.equal(fallback.source, 'settings');

    const saved = await env.dispatch('setEpisodeSync', {
      delay: 4.5,
      seriesKey: 'test show',
      episodeId: 'G123456'
    });
    assert.equal(saved.ok, true);
    assert.equal(st.syncDelay, 4.5);
    assert.equal(storage.syncOffsets.episodes['test show'].G123456, 4.5);

    st.pageUrl = 'https://www.crunchyroll.com/watch/H123456/another-episode';
    const stale = await env.dispatch('setEpisodeSync', {
      delay: 3,
      seriesKey: 'test show',
      episodeId: 'G123456'
    });
    assert.equal(stale.ok, false);
    assert.equal(storage.syncOffsets.episodes['test show'].H123456, undefined);
    st.pageUrl = 'https://www.crunchyroll.com/watch/G123456/test-episode';

    const episodeValue = await ctx.effectiveEpisodeSync(1);
    assert.deepEqual(JSON.parse(JSON.stringify(episodeValue)), {
      seriesKey: 'test show',
      episodeId: 'G123456',
      delay: 4.5,
      source: 'episode'
    });

    const promoted = await env.dispatch('applySeriesSync');
    assert.equal(promoted.ok, true);
    assert.equal(storage.syncOffsets.series['test show'], 4.5);
    assert.equal(storage.syncOffsets.episodes['test show'], undefined);
    assert.equal(storage.settings.delay, 1.5);
    assert.equal(st.syncDelay, 4.5);

    const seriesValue = await ctx.effectiveEpisodeSync(1);
    assert.equal(seriesValue.delay, 4.5);
    assert.equal(seriesValue.source, 'series');
  });

  it('clamps persisted offsets to the same bounds as the player controls', async () => {
    const env = makeBgEnv();
    const { ctx, storage } = env;
    const st = ctx.getTab(1);
    st.pageUrl = 'https://www.crunchyroll.com/watch/G123456/test-episode';

    const saved = await env.dispatch('setEpisodeSync', { delay: 99 });
    assert.equal(saved.ok, true);
    assert.equal(saved.delay, 15);
    assert.equal(st.syncDelay, 15);
    const invalid = await env.dispatch('setEpisodeSync', { delay: null });
    assert.equal(invalid.ok, false);
    assert.equal(storage.syncOffsets.episodes['test show'].G123456, 15);
  });
});
