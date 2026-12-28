// gemini-account.js: Gemini anahtarı ve model seçimi (menü ve ayar sayfası komutları).
// Anahtar yanıtta, günlükte ya da adreste hiç yer almaz.
'use strict';

// Yeni Google AI Studio Auth anahtarları (AQ.…) nokta (.) içerir ve 100 karakteri aşabilir;
// anahtarı biçime kilitlemek yerine güvenli opak belirteç olarak kabul edip doğrulamayı API'ye bırakıyoruz.
const GEM_KEY_RE = /^[A-Za-z0-9._~+/=-]{16,512}$/;
const GEM_TEST_TIMEOUT_MS = 25000;
// Yalnızca metin üreten Flash modelleri
const GEM_MODEL_SKIP_RE = /image|tts|live|audio|embedding|robotics|computer|thinking|exp|customtools|latest|-pro|-8b/i;

// Sıralama: kararlı önce, sonra tam Flash, sonra Gemma 4, en son Flash Lite; aynı grupta yeni sürüm ve büyük
// model önce. İlk model varsayılan olur; günlük kota dolunca sıradakine geçilir. 1.0.0'a kadar Lite
// yanlışlıkla öne geçiyordu ve Lite Türkçede belirgin biçimde daha çok yazım hatası yapar. Gemma 4 aynı
// ücretsiz anahtarla çok daha yüksek günlük kota verir ve Türkçesi Flash'a yakındır (geliştirici ölçümleri);
// Flash'ın kotası dolunca otomatik yedek olur.
const GEMMA_MODELS = ['gemma-4-31b-it', 'gemma-4-26b-a4b-it'];
const GEMMA_RE = /^gemma-4-[\w.-]*-it$/;

function modelRank(name, order) {
  const n = name.replace(/^models\//, '');
  const ord = MODEL_ORDERS.includes(order) ? order : 'balanced';
  if (/^gemma-/.test(n)) {
    const size = parseFloat((/-(\d+(?:\.\d+)?)b/.exec(n) || [0, 0])[1]);
    const grp = ord === 'quota' ? 0 : (ord === 'speed' ? 2 : 1);
    return [/preview/.test(n) ? 1 : 0, grp, -4, /-a\d+b/.test(n) ? 1 : 0, -size];
  }
  const v = parseFloat((/gemini-(\d+(?:\.\d+)?)/.exec(n) || [0, 0])[1]);
  const isLite = /lite/.test(n);
  const grp = ord === 'quota' ? (isLite ? 1 : 2) : (ord === 'speed' ? (isLite ? 1 : 0) : (isLite ? 2 : 0));
  return [/preview/.test(n) ? 1 : 0, grp, -v, 0, 0];
}

function compareModels(a, b, order) {
  const x = modelRank(a, order), y = modelRank(b, order);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

async function discoverModels(key, order) {
  const r = await timedFetch(GEM_BASE + 'models?pageSize=200', { headers: { 'x-goog-api-key': key } });
  if (r.status === 400 || r.status === 401 || r.status === 403) {
    const e = new Error('Geçersiz anahtar (HTTP ' + r.status + ')');
    e.badKey = true;
    throw e;
  }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const j = await r.json();
  return (j.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => m.name.replace(/^models\//, ''))
    .filter((n) => (/^gemini-\d/.test(n) && /flash/.test(n) && !GEM_MODEL_SKIP_RE.test(n)) || GEMMA_RE.test(n))
    .sort((a, b) => compareModels(a, b, order));
}

// Ayar değişikliği: kaydet, günlüğe yaz, sekmelere bildir, gerekirse bölümü yeniden çevir
async function applyGemChange(tabId, patch, message, retranslate) {
  await setGem(patch);
  if (message) log(tabId, message);
  broadcastDbg();
  if (retranslate && tabId != null) await reTranslate(tabId, false);
}

function cleanKeyToken(tok) {
  let s = String(tok || '')
    .replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '')
    .trim();
  // Çevredeki tırnak/parantezleri temizle ("AQ.…" veya 'AIza…')
  s = s.replace(/^["'`<(\[]+|[>"'`\])]+$/g, '').trim();
  // Sondaki noktalama işaretlerini (anahtar içi nokta hariç) at
  s = s.replace(/[.,;:]+$/, '');
  return s;
}

function parseKeyTokens(raw) {
  const text = String(raw || '').replace(/[\u200B-\u200D\uFEFF\u00A0]/g, '');
  if (!text.trim()) return [];
  const lines = text.split(/[\r\n]+/);
  const found = [];
  const rawTokens = [];
  for (const line of lines) {
    let l = line.trim();
    if (!l) continue;
    // "GEMINI_API_KEY=AQ.…" veya "Anahtar 1: AQ.…" gibi satırlarda etiketi ayır
    const assign = /^\s*(?:export\s+)?[A-Za-zÇĞİÖŞÜçğıöşü0-9_ .-]{1,32}\s*[:=]\s*(\S[\s\S]*)$/.exec(l);
    if (assign && !GEM_KEY_RE.test(cleanKeyToken(l))) l = assign[1].trim();
    for (const part of l.split(/[\s,;]+/)) {
      const c = cleanKeyToken(part);
      if (!c) continue;
      if (/^Bearer$/i.test(c) || /^\d+\.?$/.test(c)) continue;
      rawTokens.push(c);
      if (GEM_KEY_RE.test(c)) found.push(c);
    }
  }
  // Karışık etiketli metin yapıştırıldıysa geçerli anahtarları al; hiçbiri geçerli değilse ilk belirteçleri dön
  return found.length ? found : rawTokens;
}

async function migrateBareDailyFor(firstKeyId) {
  if (!firstKeyId) return;
  const d = Object.assign({}, await getGemDaily());
  let changed = false;
  for (const [k, v] of Object.entries(d)) {
    if (!k.includes('|')) {
      const next = slotKey(k, firstKeyId);
      if (!d[next]) d[next] = v;
      delete d[k];
      changed = true;
    }
  }
  if (changed) await saveGemDaily(d);
}

async function addKey(tabId, rawInput, rawLabel, makeActive) {
  const tokens = parseKeyTokens(rawInput);
  if (!tokens.length) return { ok: false, error: 'Önce en az bir anahtar girin' };
  const badFmt = tokens.find((t) => !GEM_KEY_RE.test(t));
  if (badFmt) return { ok: false, error: 'Anahtar biçimi tanınmadı (AQ.… veya AIza… gibi en az 16 karakter, boşluksuz olmalı)' };

  const cur = normalizeGem(await getGemRaw());
  const wasUsable = gemUsable(cur);
  const existingKeys = cur.keys.slice();
  if (existingKeys.length === 1) await migrateBareDailyFor(existingKeys[0].id);

  const uniqueNew = [];
  const existingByVal = new Map(existingKeys.map((k) => [k.key, k]));
  for (const tok of tokens) {
    if (!uniqueNew.includes(tok)) uniqueNew.push(tok);
  }
  const willAddCount = uniqueNew.filter((t) => !existingByVal.has(t)).length;
  if (existingKeys.length + willAddCount > GEM_KEYS_MAX) {
    return { ok: false, error: 'En fazla ' + GEM_KEYS_MAX + ' anahtar eklenebilir' };
  }

  log(tabId, uniqueNew.length > 1 ? uniqueNew.length + ' Gemini anahtarı doğrulanıyor…' : 'Gemini anahtarı doğrulanıyor…');
  const added = [];
  const errors = [];
  const baseLabel = cleanKeyLabel(rawLabel);

  for (let i = 0; i < uniqueNew.length; i++) {
    const key = uniqueNew[i];
    try {
      const models = await discoverModels(key, cur.modelOrder);
      if (!models.length) { errors.push(maskGemKey(key) + ': uygun model yok'); continue; }
      const id = keyIdOf(key);
      const prev = existingByVal.get(key);
      const label = baseLabel
        ? (uniqueNew.length > 1 ? baseLabel + ' ' + (i + 1) : baseLabel)
        : (prev ? prev.label : 'Anahtar ' + (existingKeys.length + 1));
      const entry = { id, label, key, models, bad: false, addedAt: (prev && prev.addedAt) || Date.now() };
      if (prev) {
        const idx = existingKeys.indexOf(prev);
        existingKeys[idx] = entry;
      } else {
        existingKeys.push(entry);
        existingByVal.set(key, entry);
      }
      // Yenilenen veya yeniden eklenen anahtarın soğumasını/günlük engelini temizle
      for (const m of models) {
        const sk = slotKey(m, id);
        gemRates.delete(sk);
        gemBusy.delete(sk);
      }
      added.push(entry);
    } catch (e) {
      errors.push(maskGemKey(key) + ': ' + redactGemKeys((e && e.message) || e));
    }
  }

  if (!added.length) {
    const errMsg = errors[0] || 'Anahtar kabul edilmedi';
    log(tabId, 'Anahtar eklenemedi: ' + errMsg);
    return { ok: false, error: errMsg };
  }

  // Eski hataları temizle (yeni/taze eklenen anahtar günlük kotada değil)
  const d = Object.assign({}, await getGemDaily());
  let dChanged = false;
  for (const e of added) {
    for (const k of Object.keys(d)) {
      if (k.startsWith(e.id + '|')) { delete d[k]; dChanged = true; }
    }
  }
  if (dChanged) await saveGemDaily(d);
  saveGemRuntimeSoon(true);

  const pickActive = (makeActive !== false || !cur.activeKeyId || existingKeys.every((k) => k.id !== cur.activeKeyId || k.bad))
    ? added[0]
    : existingKeys.find((k) => k.id === cur.activeKeyId);
  const next = normalizeGem(Object.assign({}, cur, {
    keys: existingKeys,
    activeKeyId: pickActive.id,
    key: pickActive.key,
    models: pickActive.models,
    model: cur.model && existingKeys.some((k) => !k.bad && k.models.includes(cur.model)) ? cur.model : pickActive.models[0],
    bad: false
  }));
  await clearGemCaps();
  await applyGemChange(tabId, next,
    'Gemini hazır (' + next.keys.length + ' anahtar). Etkin: ' + pickActive.label + ' → ' + next.model,
    !wasUsable || makeActive !== false);
  return { ok: true, added: added.length, keyCount: next.keys.length, model: next.model, models: next.models, partialErrors: errors };
}

async function removeKey(tabId, keyId) {
  const cur = normalizeGem(await getGemRaw());
  const target = cur.keys.find((k) => k.id === keyId);
  if (!target) return { ok: false, error: 'Anahtar bulunamadı' };
  const keys = cur.keys.filter((k) => k.id !== keyId);
  const d = Object.assign({}, await getGemDaily());
  for (const k of Object.keys(d)) if (k.startsWith(keyId + '|')) delete d[k];
  await saveGemDaily(d);
  for (const k of Array.from(gemRates.keys())) if (k.startsWith(keyId + '|')) gemRates.delete(k);
  for (const k of Array.from(gemBusy.keys())) if (k.startsWith(keyId + '|')) gemBusy.delete(k);
  saveGemRuntimeSoon(true);

  if (!keys.length) {
    await saveGemDaily({});
    await applyGemChange(tabId, { key: '', keyId: '', keyLabel: '', activeKeyId: '', keys: [], models: [], model: '', bad: false },
      'Son Gemini anahtarı silindi — Google Çeviri kullanılacak', true);
    return { ok: true, keyCount: 0 };
  }
  const next = normalizeGem(Object.assign({}, cur, {
    keys,
    activeKeyId: cur.activeKeyId === keyId ? keys[0].id : cur.activeKeyId,
    key: cur.activeKeyId === keyId ? keys[0].key : cur.key
  }));
  await applyGemChange(tabId, next,
    'Gemini anahtarı silindi (' + target.label + '). Kalan: ' + next.keys.length,
    cur.activeKeyId === keyId);
  return { ok: true, keyCount: next.keys.length, model: next.model };
}

async function selectKey(tabId, keyId) {
  const cur = normalizeGem(await getGemRaw());
  const target = cur.keys.find((k) => k.id === keyId);
  if (!target) return { ok: false, error: 'Anahtar bulunamadı' };
  const next = normalizeGem(Object.assign({}, cur, {
    activeKeyId: target.id,
    key: target.key,
    bad: false,
    keys: cur.keys.map((k) => (k.id === target.id ? Object.assign({}, k, { bad: false }) : k))
  }));
  await applyGemChange(tabId, next, 'Etkin Gemini anahtarı: ' + target.label, true);
  return { ok: true, activeKeyId: target.id, model: next.model };
}

async function renameKey(keyId, label) {
  const clean = cleanKeyLabel(label);
  if (!clean) return { ok: false, error: 'Etiket boş olamaz' };
  const cur = normalizeGem(await getGemRaw());
  if (!cur.keys.some((k) => k.id === keyId)) return { ok: false, error: 'Anahtar bulunamadı' };
  const next = normalizeGem(Object.assign({}, cur, {
    keys: cur.keys.map((k) => (k.id === keyId ? Object.assign({}, k, { label: clean }) : k))
  }));
  await setGem(next);
  broadcastDbg();
  return { ok: true, label: clean };
}

async function setKey(tabId, key) {
  resetGemRate();
  if (!key) {
    await saveGemDaily({});
    await applyGemChange(tabId, { key: '', keyId: '', keyLabel: '', activeKeyId: '', keys: [], models: [], model: '', bad: false },
      'Gemini anahtarları silindi — Google Çeviri kullanılacak', true);
    return { ok: true, cleared: true };
  }
  return addKey(tabId, key, '', true);
}

async function cycleModel(tabId) {
  const g = await getGem();
  if (!g.models || !g.models.length) {
    log(tabId, 'Önce Gemini anahtarını kaydedin');
    return { ok: false, error: 'Önce Gemini anahtarını kaydedin' };
  }
  const model = g.models[(g.models.indexOf(g.model) + 1) % g.models.length];
  await applyGemChange(tabId, { model }, 'Model: ' + model, true);
  return { ok: true, model };
}

// Listede olmayan ad kabul edilmez
async function setModel(tabId, model) {
  const cur = normalizeGem(await getGemRaw());
  if (!cur.models || !cur.models.includes(model)) return { ok: false, error: 'Bu model listede yok' };
  await applyGemChange(tabId, { model }, 'Model: ' + model, true);
  return { ok: true, model };
}

async function setModelOrder(tabId, order) {
  if (!MODEL_ORDERS.includes(order)) return { ok: false, error: 'Geçersiz sıralama' };
  const cur = normalizeGem(await getGemRaw());
  const prevModel = cur.model;
  const keys = cur.keys.map((k) => Object.assign({}, k, { models: sortByOrder(k.models, order) }));
  const next = normalizeGem(Object.assign({}, cur, { modelOrder: order, keys, model: '' }));
  const label = { balanced: 'Dengeli (Flash → Gemma → Lite)', speed: 'Hızlı (Flash → Lite → Gemma)', quota: 'Yüksek Kota (Gemma → Lite → Flash)' }[order];
  await applyGemChange(tabId, next, 'Model önceliği: ' + label + (next.model ? ' → ' + next.model : ''), next.model !== prevModel);
  return { ok: true, modelOrder: order, model: next.model };
}

async function toggleGemThink(tabId) {
  const think = (await getGem()).think === false;
  await applyGemChange(tabId, { think }, think ? 'Gemini kalite modu: Dengeli (düşünme açık)' : 'Gemini kalite modu: Hızlı', true);
  return { ok: true, think };
}

async function toggleAutoGlossary(tabId) {
  const autoGlossary = (await getGem()).autoGlossary === false;
  await applyGemChange(tabId, { autoGlossary }, autoGlossary ? 'Otomatik seri sözlüğü: Açık' : 'Otomatik seri sözlüğü: Kapalı', false);
  return { ok: true, autoGlossary };
}

async function toggleQuotaSaver(tabId) {
  const quotaSaver = !(await getGem()).quotaSaver;
  await applyGemChange(tabId, { quotaSaver }, quotaSaver ? 'Kota koruma modu: Açık (ek istekler kapalı)' : 'Kota koruma modu: Kapalı', false);
  return { ok: true, quotaSaver };
}

async function toggleGemPause(tabId) {
  const paused = !(await getGem()).paused;
  await applyGemChange(tabId, { paused }, paused ? 'Gemini duraklatıldı — şimdilik Google Çeviri kullanılacak' : 'Gemini yeniden etkinleştirildi', true);
  return { ok: true, paused };
}

// "Bağlantıyı dene": anahtarı doğrular ve tek kısa çeviri ister (kayıtlı olmayan anahtarla da)
async function testGeminiKey(rawKey, keyId) {
  const saved = normalizeGem(await getGemRaw());
  const firstRaw = parseKeyTokens(rawKey)[0] || '';
  const byId = keyId ? saved.keys.find((k) => k.id === keyId) : null;
  const key = firstRaw || (byId && byId.key) || saved.key || '';
  if (!key) return { ok: false, error: 'Kayıtlı anahtar yok' };
  if (!GEM_KEY_RE.test(key)) return { ok: false, error: 'Anahtar biçimi tanınmadı (AQ.… veya AIza… gibi en az 16 karakter, boşluksuz olmalı)' };
  const t0 = Date.now();
  let models;
  try {
    models = await discoverModels(key, saved.modelOrder);
  } catch (e) {
    return { ok: false, error: e.badKey ? 'Anahtar geçersiz' : 'Gemini\'ye bağlanılamadı (' + redactGemKeys(e.message || e).slice(0, 40) + ')' };
  }
  if (!models.length) return { ok: false, error: 'Anahtar geçerli ama uygun Flash modeli yok' };
  const savedEntry = saved.keys.find((k) => k.key === key);
  const isSaved = !!savedEntry;
  const model = isSaved && saved.model && models.includes(saved.model) ? saved.model : models[0];
  return testSampleTranslation(key, model, models, isSaved, t0, savedEntry && savedEntry.label);
}

async function testSampleTranslation(key, model, models, isSaved, t0, label) {
  try {
    const gc = !usesThinkingLevel(model) || isGemma(model) ? { temperature: 0 } : {};
    const body = { contents: [{ role: 'user', parts: [{ text: GEM_TEST_PROMPT }] }], generationConfig: gc };
    const r = await gemPost({ key, model }, body, GEM_TEST_TIMEOUT_MS);
    if (r.status === 429) return { ok: true, model, models, saved: isSaved, quota: true, ms: Date.now() - t0, label };
    if (!r.ok) return { ok: false, error: 'Model yanıt vermedi (HTTP ' + r.status + ')', model, label };
    const j = await r.json();
    const parts = (((j.candidates || [])[0] || {}).content || {}).parts || [];
    const sample = parts.filter((x) => !x.thought).map((x) => String(x.text || '')).join('').trim().slice(0, 80);
    return { ok: true, model, models, saved: isSaved, sample, ms: Date.now() - t0, label };
  } catch (e) {
    return { ok: false, error: 'Gemini\'ye bağlanılamadı', model, label };
  }
}
