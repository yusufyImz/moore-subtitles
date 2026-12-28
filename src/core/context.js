// context.js: kısa satırlara bağlam (Google).
// "Right!" gibi kısa satırlar tek başına yanlış çevrilir ("Sağ!"). Bu satırlar önceki ve sonraki
// cümleyle aynı istekte (her biri ayrı satırda) gönderilir; çeviriden yalnızca hedef satır alınır.
// Satır sayısı tutmazsa satır tek başına çevrilir.
(function (root) {
  'use strict';

  const CTX_SHORT_MAX_WORDS = 3;
  const CTX_SHORT_MAX_CHARS = 24;
  const CTX_CLIP = 90;            // bağlam satırının en fazla uzunluğu
  const CTX_BATCH_BUDGET = 1200;  // paketteki toplam bağlam karakteri (istek adresi çok uzamasın)

  function isShortForCtx(t, kind) {
    if (kind === 'sign' || kind === 'lyric') return false;
    const s = String(t || '').trim();
    if (!s || s.includes('\n') || s.length > CTX_SHORT_MAX_CHARS || !/\p{L}/u.test(s)) return false;
    return s.split(/\s+/).length <= CTX_SHORT_MAX_WORDS;
  }

  function clipCtxLine(s) {
    const line = String(s || '').replace(/\s*\n\s*/g, ' ').trim();
    return line.length > CTX_CLIP ? line.slice(0, CTX_CLIP) : line;
  }

  // Önceki / hedef / sonraki satırları birleştirir; plan hedefin sırasını ve toplam satır sayısını tutar
  function withNeighbours(target, prev, next) {
    const parts = [];
    if (prev) parts.push(prev);
    const at = parts.length;
    parts.push(String(target).trim());
    if (next) parts.push(next);
    return { text: parts.join('\n'), plan: { at, count: parts.length } };
  }

  const CTX_ENCODED_BUDGET = 1600;

  // ctx[i] = { prev, next } (boş olabilir). Dönüş: { send, kinds, plan }; plan[i] null ise satır tek gider
  function buildCtxBatch(texts, kinds, ctx) {
    const send = texts.slice();
    const outKinds = texts.map((_, i) => (kinds && kinds[i]) || 'line');
    const plan = new Array(texts.length).fill(null);
    if (!Array.isArray(ctx)) return { send, kinds: outKinds, plan };
    let budget = CTX_BATCH_BUDGET;
    let encBudget = CTX_ENCODED_BUDGET;
    texts.forEach((t, i) => {
      const c = ctx[i];
      if (!c || !isShortForCtx(t, outKinds[i])) return;
      const prev = clipCtxLine(c.prev), next = clipCtxLine(c.next);
      const cost = prev.length + next.length;
      if ((!prev && !next) || cost > budget) return;
      const joined = withNeighbours(t, prev, next);
      const extraEnc = Math.max(0, encodeURIComponent(joined.text).length - encodeURIComponent(String(t)).length);
      if (extraEnc > encBudget) return;
      budget -= cost;
      encBudget -= extraEnc;
      send[i] = joined.text;
      outKinds[i] = 'ctx';
      plan[i] = joined.plan;
    });
    return { send, kinds: outKinds, plan };
  }

  // Bağlamlı çeviriden hedef satırı alır; satır sayısı tutmazsa null
  function pickCtxLine(tr, p) {
    if (!tr) return null;
    const lines = String(tr).split('\n').map((x) => x.trim()).filter(Boolean);
    return lines.length === p.count ? lines[p.at] : null;
  }

  const api = { CTX_SHORT_MAX_WORDS, CTX_SHORT_MAX_CHARS, CTX_CLIP, CTX_BATCH_BUDGET, isShortForCtx, clipCtxLine, buildCtxBatch, pickCtxLine };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
