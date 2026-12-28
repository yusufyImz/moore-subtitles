// offline.js: internetsiz (cihaz içi) çeviri motoru — ES modülü.
// Görünür sayfa: modeli indirir, bilinen cümlelerle sınar (doğrular), siler ve deneme çevirisi yapar.
// Gizli mod (?host=offscreen | ?host=iframe): arka plandan gelen ping/translate isteklerini karşılar.
// Sınavı geçmemiş model (off.verified yanlış) altyazıda asla kullanılmaz.
import { pipeline, env } from '../../vendor/transformers.min.js';

// ---------------- sabitler ----------------
const MODEL = 'onnx-community/opus-mt-tc-big-en-tr';
// Bir commit kimliği yazılırsa model o sürüme sabitlenir (değişirse ~530 MB yeniden iner)
const MODEL_REV = 'main';
const BASE = 'https://huggingface.co/' + MODEL + '/resolve/' + MODEL_REV + '/';
const COMMON_FILES = ['config.json', 'generation_config.json', 'tokenizer.json', 'tokenizer_config.json'];
const VARIANTS = {
  q8: { dtype: 'q8', mb: 530, files: ['onnx/encoder_model_quantized.onnx', 'onnx/decoder_model_merged_quantized.onnx'] },
  fp32: { dtype: 'fp32', mb: 1180, files: ['onnx/encoder_model.onnx', 'onnx/decoder_model_merged.onnx'] }
};
const CACHE_NAME = 'transformers-cache';
const BATCH = 6;
const GEN_OPTS = { num_beams: 1, max_new_tokens: 128 };
// Modelin tanıtım sayfasındaki örnekler: sağlam model bunlara çok yakın çeviri verir
const CHECKS = [
  ["I know Tom didn't want to eat that.", "Tom'un bunu yemek istemediğini biliyorum."],
  ['On Sundays, we would get up early and go fishing.', 'Pazar günleri erkenden kalkıp balık tutmaya giderdik.']
];
const PASS_AVG = 0.5;
const PASS_MIN = 0.3;
const IDLE_LOW_MS = 60 * 1000;   // pil tasarrufu açıkken
const IDLE_MS = 3 * 60 * 1000;
const IDLE_TICK_MS = 15 * 1000;
const OFF_DEFAULT = { mode: 'off', ready: false, verified: false, lowPower: true, variant: 'q8', opt: 'all', remap: false };
const SPECIAL_PIECES = new Set(['<pad>', '</s>', '<unk>', '<s>']);

const params = new URLSearchParams(location.search);
const hostKind = params.get('host') || '';
const isHost = hostKind === 'offscreen' || hostKind === 'iframe';
const hostNonce = params.get('n') || '';
const hostId = Math.random().toString(36).slice(2) + Date.now().toString(36);

// ---------------- ayar (chrome.storage.local 'off') ----------------
async function getOff() {
  try {
    const r = await chrome.storage.local.get('off');
    return Object.assign({}, OFF_DEFAULT, (r && r.off) || {});
  } catch (e) {
    return Object.assign({}, OFF_DEFAULT);
  }
}
async function patchOff(patch) {
  const next = Object.assign(await getOff(), patch || {});
  try { await chrome.storage.local.set({ off: next }); } catch (e) {}
  return next;
}

// ---------------- çalışma ortamı ----------------
env.allowLocalModels = false;
env.allowRemoteModels = true;
env.useBrowserCache = true;
env.useWasmCache = false;
const wasm = env.backends && env.backends.onnx && env.backends.onnx.wasm;
if (wasm) {
  wasm.wasmPaths = {
    mjs: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.asyncify.mjs'),
    wasm: chrome.runtime.getURL('vendor/ort-wasm-simd-threaded.asyncify.wasm')
  };
  wasm.numThreads = 1;
  wasm.proxy = false;
}

let lowPower = true;
// Pil tasarrufu kapalıysa ve sayfa çapraz köken yalıtımlıysa birden çok çekirdek
function applyThreads() {
  if (!wasm) return;
  const cores = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2;
  const isolated = typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated;
  wasm.numThreads = !lowPower && isolated ? Math.max(1, Math.min(4, Math.floor(cores / 2))) : 1;
}

// ---------------- dosya önbelleği ----------------
const filesOf = (variant) => COMMON_FILES.concat((VARIANTS[variant] || VARIANTS.q8).files);

async function cachedState(variant) {
  const need = filesOf(variant);
  try {
    if (typeof caches === 'undefined') return { ok: false, missing: need };
    const cache = await caches.open(CACHE_NAME);
    const missing = [];
    for (const f of need) if (!(await cache.match(BASE + f))) missing.push(f);
    return { ok: missing.length === 0, missing };
  } catch (e) {
    return { ok: false, missing: need, error: String((e && e.message) || e) };
  }
}

async function deleteFiles(keep) {
  try {
    const cache = await caches.open(CACHE_NAME);
    for (const req of await cache.keys()) {
      if (!req.url.startsWith(BASE)) continue;
      if (!keep || !keep(req.url.slice(BASE.length))) await cache.delete(req);
    }
  } catch (e) {}
}

// ---------------- model ----------------
const model = { pipe: null, key: '', loading: null, lastUse: Date.now(), busy: 0 };

async function releaseModel() {
  const p = model.pipe;
  model.pipe = null;
  model.key = '';
  try { if (p && typeof p.dispose === 'function') await p.dispose(); } catch (e) {}
}

// İndirme ilerlemesini dosya dosya toplayıp tek yüzdeye çevirir
function progressSink(onProgress) {
  const files = new Map();
  return (p) => {
    if (!onProgress || !p) return;
    if (p.status === 'ready') { onProgress({ phase: 'ready' }); return; }
    if (p.status !== 'progress' || !p.file) return;
    files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
    let loaded = 0;
    let total = 0;
    for (const v of files.values()) { loaded += v.loaded; total += v.total; }
    onProgress({ phase: 'download', loaded, total, file: p.file });
  };
}

function loadModel(onProgress, variant, opt) {
  const key = variant + '|' + opt;
  if (model.pipe && model.key === key) return Promise.resolve(model.pipe);
  if (model.loading) return model.loading.then(() => loadModel(onProgress, variant, opt));
  model.loading = (async () => {
    if (model.pipe) await releaseModel();
    lowPower = (await getOff()).lowPower !== false;
    applyThreads();
    const pipe = await pipeline('translation', MODEL, {
      dtype: (VARIANTS[variant] || VARIANTS.q8).dtype,
      device: 'wasm',
      revision: MODEL_REV,
      session_options: { graphOptimizationLevel: opt === 'disabled' ? 'disabled' : 'all' },
      progress_callback: progressSink(onProgress)
    });
    model.pipe = pipe;
    model.key = key;
    model.lastUse = Date.now();
    return pipe;
  })();
  const clear = () => { model.loading = null; };
  model.loading.then(clear, clear);
  return model.loading;
}

// ---------------- sözlük denetimi ----------------
// tokenizer.json'un parça→numara eşlemesi modelin vocab.json'uyla uyuşmazsa numaralar elle çevrilir
const remap = { enc: null, dec: null, key: '' };
const clearRemap = () => { remap.enc = null; remap.dec = null; remap.key = ''; };

async function fetchVocabJson() {
  const url = BASE + 'vocab.json';
  let res = null;
  try { res = await (await caches.open(CACHE_NAME)).match(url); } catch (e) {}
  if (!res) {
    res = await fetch(url);
    if (!res.ok) throw new Error('vocab.json HTTP ' + res.status);
    try { await (await caches.open(CACHE_NAME)).put(url, res.clone()); } catch (e) {}
  }
  return res.json();
}

function tokenizerVocab(tok) {
  try {
    const v = tok.get_vocab();
    if (v instanceof Map) return v;
    if (v && typeof v === 'object') return new Map(Object.entries(v));
  } catch (e) {}
  return null;
}

async function vocabCheck(pipe) {
  const tv = tokenizerVocab(pipe.tokenizer);
  const mv = await fetchVocabJson();
  if (!tv || !mv) return { ok: true, checked: false, mismatches: 0 };
  let mismatches = 0;
  let missing = 0;
  const ex = [];
  for (const [piece, id] of Object.entries(mv)) {
    const tid = tv.get(piece);
    if (tid === undefined) { missing++; continue; }
    if (Number(tid) === Number(id)) continue;
    mismatches++;
    if (ex.length < 3) ex.push(piece + ':' + tid + '≠' + id);
  }
  return { ok: mismatches === 0, checked: true, mismatches, missing, total: Object.keys(mv).length, sizeTok: tv.size, ex };
}

function buildRemap(pipe, mv, key) {
  const enc = new Map();
  for (const [piece, tid] of tokenizerVocab(pipe.tokenizer) || []) {
    if (Object.prototype.hasOwnProperty.call(mv, piece)) enc.set(Number(tid), Number(mv[piece]));
  }
  const dec = new Map();
  for (const [piece, id] of Object.entries(mv)) dec.set(Number(id), piece);
  remap.enc = enc;
  remap.dec = dec;
  remap.key = key || '';
}

function decodeTrueIds(ids) {
  const pieces = [];
  for (const raw of ids) {
    const p = remap.dec.get(Number(raw));
    if (p && !SPECIAL_PIECES.has(p)) pieces.push(p);
  }
  return pieces.join('').replace(/▁/g, ' ').replace(/\s+/g, ' ').trim();
}

// ---------------- çeviri ----------------
async function runPlain(pipe, inputs) {
  const res = await pipe(inputs, GEN_OPTS);
  return (Array.isArray(res) ? res : [res]).map((r) => {
    const txt = r && (r.translation_text || r.generated_text);
    return txt ? String(txt).trim() : null;
  });
}

// Uyuşmazlıkta giriş numaraları modelinkilere çevrilir, çıkış modelin kendi sözlüğüyle çözülür
async function runRemapped(pipe, inputs) {
  const enc = pipe.tokenizer(inputs, { padding: true, truncation: true });
  const ids = enc.input_ids.data;
  for (let i = 0; i < ids.length; i++) {
    const m = remap.enc.get(Number(ids[i]));
    if (m !== undefined) ids[i] = typeof ids[i] === 'bigint' ? BigInt(m) : m;
  }
  const out = await pipe.model.generate(Object.assign({ inputs: enc.input_ids, attention_mask: enc.attention_mask }, GEN_OPTS));
  const [rows, cols] = out.dims;
  const res = [];
  for (let r = 0; r < rows; r++) res.push(decodeTrueIds(Array.from(out.data.slice(r * cols, (r + 1) * cols))) || null);
  return res;
}

const runModel = (pipe, inputs) => (remap.enc ? runRemapped(pipe, inputs) : runPlain(pipe, inputs));

async function translateTexts(texts, variant, opt) {
  const pipe = await loadModel(null, variant, opt);
  const out = new Array(texts.length).fill(null);
  for (let i = 0; i < texts.length; i += BATCH) {
    const idx = [];
    const inputs = [];
    texts.slice(i, i + BATCH).forEach((x, k) => {
      const s = String(x || '').trim();
      if (s) { idx.push(i + k); inputs.push(s); }
    });
    if (!inputs.length) continue;
    (await runModel(pipe, inputs)).forEach((txt, k) => { out[idx[k]] = txt || null; });
  }
  model.lastUse = Date.now();
  return out;
}

// Döngüye girmiş ya da aşırı uzamış çıktı (anlamsız) satırı boş bırakılır; arka plan o satırı başka motorla çevirir
function looksGibberish(src, out) {
  const s = String(src || '');
  const o = String(out || '').trim();
  if (!o) return true;
  if (o.length > Math.max(60, s.length * 4)) return true;
  const loop = (x) => /(.{2,})\1{4,}/u.test(x.replace(/\s+/g, ''));
  return loop(o) && !loop(s); // kaynak da tekrar ediyorsa ("No, no, no…") dokunma
}
const guardOutputs = (texts, outs) => outs.map((o, i) => (o && !looksGibberish(texts[i], o) ? o : null));

// ---------------- kalite sınavı ----------------
function words(s) {
  return String(s || '').toLocaleLowerCase('tr').replace(/[^\p{L}\s']/gu, ' ').split(/\s+/).filter((w) => w.length > 1);
}
// Kaynakça sözcüklerinin çıktıda bulunma oranı; ek farkı için 5 harflik kök yarım puan
function overlap(out, ref) {
  const have = new Set(words(out));
  const want = words(ref);
  if (!want.length) return 0;
  let hit = 0;
  for (const w of want) {
    if (have.has(w)) { hit += 1; continue; }
    const stem = w.slice(0, 5);
    if (stem.length >= 4 && [...have].some((x) => x.startsWith(stem))) hit += 0.5;
  }
  return hit / want.length;
}
async function verify(variant, opt) {
  const outs = await translateTexts(CHECKS.map((c) => c[0]), variant, opt);
  const scores = outs.map((o, i) => overlap(o, CHECKS[i][1]));
  const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
  return { ok: avg >= PASS_AVG && Math.min(...scores) >= PASS_MIN, avg, scores, outs };
}

// ---------------- gizli çeviri sayfası (host) ----------------
// Mesaj sözleşmesi v4.0.7 ile aynı: hello/bye/idle/downloaded yukarı, ping/translate aşağı
const hostSay = (msg) => {
  try { return Promise.resolve(chrome.runtime.sendMessage(Object.assign({ offline: true, role: 'host', hostId }, msg))).catch(() => {}); } catch (e) { return Promise.resolve(); }
};

async function prepareHostModel() {
  const cfg = await getOff();
  if (!cfg.verified) return { ok: false, error: 'not_verified' };
  if (!(await cachedState(cfg.variant)).ok) return { ok: false, error: 'not_downloaded' };
  const key = cfg.variant + '|' + cfg.opt;
  if (!cfg.remap) clearRemap();
  else if (!remap.enc || remap.key !== key) buildRemap(await loadModel(null, cfg.variant, cfg.opt), await fetchVocabJson(), key);
  return { ok: true, cfg };
}

async function hostTranslate(texts) {
  try {
    const p = await prepareHostModel();
    if (!p.ok) {
      hostSay({ op: 'downloaded', ready: false });
      return { ok: false, error: p.error === 'not_verified' ? 'not_downloaded' : p.error };
    }
    return { ok: true, out: guardOutputs(texts, await translateTexts(texts, p.cfg.variant, p.cfg.opt)) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 160) };
  }
}

function startHost() {
  let closing = false;
  let queue = Promise.resolve();

  try {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes.off && changes.off.newValue) {
        lowPower = changes.off.newValue.lowPower !== false;
      }
    });
  } catch (e) {}

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.offline || msg.cmd || msg.role === 'host') return;
    if (msg.hostId && msg.hostId !== hostId) return;
    if (msg.op === 'ping') {
      sendResponse(closing ? { ok: false, closing: true } : { ok: true, hostId, kind: hostKind, loaded: !!model.pipe });
      return;
    }
    if (msg.op !== 'translate') return;
    if (closing) { sendResponse({ ok: false, error: 'closing' }); return; }
    const texts = Array.isArray(msg.texts) ? msg.texts : [];
    model.busy++;
    model.lastUse = Date.now();
    // İstekler sırayla çalışır: model aynı anda iki iş yapmaz
    const job = queue.then(() => hostTranslate(texts));
    queue = job.catch(() => {});
    job.then((r) => r, () => ({ ok: false, error: 'host' })).then((r) => {
      model.busy--;
      model.lastUse = Date.now();
      sendResponse(r);
    });
    return true;
  });

  // Boşta kalınca model bırakılır ve sayfanın kapatılması istenir (bellek gerçekten boşalır)
  setInterval(async () => {
    if (closing || model.loading || model.busy) return;
    if (Date.now() - model.lastUse < (lowPower ? IDLE_LOW_MS : IDLE_MS)) return;
    closing = true;
    await releaseModel();
    hostSay({ op: 'idle', kind: hostKind });
  }, IDLE_TICK_MS);

  addEventListener('pagehide', () => { hostSay({ op: 'bye' }); });
  hostSay({ op: 'hello', kind: hostKind, nonce: hostNonce });
}

// ---------------- görünür sayfa ----------------
function startPage() {
  // Görünür sayfa yalnızca kendi sekmesinde açılır; başka bir sayfanın çerçevesinde düğmeler çalışmaz
  // (gizli çeviri çerçevesi ?host=iframe ile startHost'a gider)
  if (window.top !== window) return;
  const $ = (id) => document.getElementById(id);
  const mb = (n) => Math.round((n || 0) / 1048576);
  const diagLines = [];
  const ramGb = (typeof navigator !== 'undefined' && navigator.deviceMemory) || 0;
  const lowRam = ramGb > 0 && ramGb < 4;
  const buttons = ['btnDownload', 'btnDelete', 'btnFp32', 'btnTest'];

  const addDiag = (line) => { diagLines.push(line); $('diag').textContent = diagLines.join('\n'); };
  const lock = (on) => buttons.forEach((id) => { $(id).disabled = on; });

  function setStatus(text, isErr) {
    $('status').textContent = text;
    $('status').classList.toggle('err', !!isErr);
  }
  function setBar(pct) { $('bar').style.width = Math.max(0, Math.min(100, pct)) + '%'; }

  function showRam() {
    const el = $('ram');
    if (!ramGb) return;
    el.textContent = lowRam
      ? 'Uyarı: Bu cihaz ' + ramGb + ' GB RAM bildiriyor. Çeviri sırasında yaklaşık 1 GB bellek gerekir; 4 GB altında tarayıcı yavaşlayabilir ya da sekme kapanabilir. Bu yüzden internetsiz çeviri kendiliğinden açılmaz.'
      : 'Cihaz belleği: ' + (ramGb >= 8 ? '8 GB veya üzeri' : ramGb + ' GB') + ' (yeterli).';
    el.classList.toggle('err', lowRam);
  }

  async function storageLine() {
    try {
      if (!navigator.storage || !navigator.storage.estimate) return '';
      return 'Eklentinin kullandığı alan: ' + mb((await navigator.storage.estimate()).usage) + ' MB';
    } catch (e) { return ''; }
  }

  function setBtnLabel(id, text) {
    const el = $(id);
    const lbl = el && el.querySelector('.btn-lbl');
    if (lbl) lbl.textContent = text;
    else if (el) el.textContent = text;
  }

  async function refresh() {
    const cfg = await getOff();
    const cs = await cachedState(cfg.variant);
    const kind = cfg.variant === 'fp32' ? 'tam sürüm' : 'sıkıştırılmış sürüm';
    if (cs.ok && cfg.verified) {
      setStatus('Model indirilmiş ve doğrulanmış ✓ (' + kind + ')');
      setBtnLabel('btnDownload', 'Modeli yeniden sına');
    } else if (cs.ok) {
      setStatus('Model indirilmiş ama doğrulanmadı. "Modeli sına" ile denetleyin; doğrulanana kadar altyazıda kullanılmaz.');
      setBtnLabel('btnDownload', 'Modeli sına');
    } else {
      setStatus('Model henüz indirilmedi.');
      setBtnLabel('btnDownload', 'Modeli indir (yaklaşık ' + (VARIANTS[cfg.variant] || VARIANTS.q8).mb + ' MB)');
    }
    setBar(cs.ok ? 100 : 0);
    $('btnDelete').hidden = !cs.ok;
    $('detail').textContent = await storageLine();
  }

  const onProgress = (p) => {
    if (p.phase !== 'download' || !p.total) return;
    setBar(Math.floor((p.loaded / p.total) * 100));
    $('detail').textContent = mb(p.loaded) + ' / ' + mb(p.total) + ' MB';
  };

  // Bir sürümü yükler, sözlüğünü denetler ve kalite sınavına sokar
  async function tryVariant(variant, opt) {
    const label = variant + (opt === 'disabled' ? ' (iyileştirmesiz)' : '');
    setStatus('Deneniyor: ' + label + '… Bu sayfayı kapatmayın.');
    clearRemap();
    const t0 = Date.now();
    const pipe = await loadModel(onProgress, variant, opt);
    addDiag('[' + label + '] yüklendi, ' + Math.round((Date.now() - t0) / 1000) + ' sn');
    let remapped = false;
    try {
      const vc = await vocabCheck(pipe);
      if (!vc.checked) addDiag('  sözlük: denetlenemedi');
      else if (vc.ok) addDiag('  sözlük: uyumlu (' + vc.total + ')');
      else {
        addDiag('  sözlük: ' + vc.mismatches + ' uyuşmazlık, ' + vc.missing + ' eksik; örn. ' + vc.ex.join(' '));
        buildRemap(pipe, await fetchVocabJson(), variant + '|' + opt);
        remapped = true;
      }
    } catch (e) {
      addDiag('  sözlük denetimi hatası: ' + String((e && e.message) || e).slice(0, 120));
    }
    try {
      const ids = pipe.tokenizer.encode ? pipe.tokenizer.encode('Is that so?') : null;
      if (ids) addDiag('  "Is that so?" → ' + Array.from(ids).join(','));
    } catch (e) {}
    const v = await verify(variant, opt);
    addDiag('  sınav: %' + Math.round(v.avg * 100) + ' → ' + (v.ok ? 'GEÇTİ' : 'KALDI'));
    v.outs.forEach((o, i) => addDiag('    ' + CHECKS[i][0] + ' → ' + (o || '(boş)')));
    if (!v.ok && remapped) clearRemap();
    return { ok: v.ok, remap: remapped };
  }

  // Önce iyileştirmeli, olmazsa iyileştirmesiz grafikle dener
  async function tryBoth(variant) {
    for (const opt of ['all', 'disabled']) {
      const r = await tryVariant(variant, opt);
      if (r.ok) return { variant, opt, remap: r.remap };
    }
    return null;
  }

  async function finishOk(found, started) {
    await patchOff({ ready: true, verified: true, variant: found.variant, opt: found.opt, remap: found.remap });
    if ((await getOff()).mode === 'off' && !lowRam) await patchOff({ mode: 'backup' });
    const keep = new Set(filesOf(found.variant));
    await deleteFiles((f) => !f.startsWith('onnx/') || keep.has(f)); // kullanılmayan sürümün dosyaları silinir
    await refresh();
    setStatus('Hazır ✓ Model doğrulandı (' + Math.round((Date.now() - started) / 1000) + ' sn).');
    $('btnFp32').hidden = true;
  }

  async function failAll(text) {
    await patchOff({ ready: false, verified: false, mode: 'off' });
    await releaseModel();
    setStatus(text, true);
  }

  const NOT_WORKING = 'İnternetsiz çeviri kapalı kaldı; Google Çeviri ve Gemini etkilenmez. Aşağıdaki ayrıntıların ekran görüntüsünü paylaşabilirsiniz.';
  const errText = (e) => 'Hata: ' + String((e && e.message) || e).slice(0, 300);

  async function onDownload() {
    lock(true);
    $('btnFp32').hidden = true;
    const started = Date.now();
    diagLines.length = 0;
    addDiag('Moore Subtitles ' + chrome.runtime.getManifest().version + ' · RAM ' + (ramGb || '?') + ' GB · çekirdek ' + ((navigator && navigator.hardwareConcurrency) || '?'));
    try {
      const first = (await getOff()).variant === 'fp32' ? 'fp32' : 'q8';
      const found = await tryBoth(first);
      if (found) { await finishOk(found, started); return; }
      await patchOff({ ready: false, verified: false });
      await releaseModel();
      if (first === 'q8') {
        setStatus('Sıkıştırılmış model bu cihazda anlamsız çeviri üretiyor, altyazıda kullanılmayacak. Tam sürümü (yaklaşık 1,2 GB ek indirme, çeviri sırasında yaklaşık 2 GB RAM) deneyebilirsiniz.', true);
        $('btnFp32').hidden = false;
      } else {
        await failAll('Model doğrulanamadı: bu tarayıcıda doğru çeviri üretmiyor. ' + NOT_WORKING);
      }
    } catch (e) {
      await failAll(errText(e));
    } finally {
      lock(false);
    }
  }

  async function onFp32() {
    lock(true);
    const started = Date.now();
    try {
      const found = await tryBoth('fp32');
      if (found) { await finishOk(found, started); return; }
      await deleteFiles((f) => !f.startsWith('onnx/') || VARIANTS.q8.files.includes(f));
      await failAll('Tam sürüm de doğru çeviri üretmedi. ' + NOT_WORKING);
      $('btnFp32').hidden = true;
    } catch (e) {
      await failAll(errText(e));
    } finally {
      lock(false);
    }
  }

  async function onDelete() {
    lock(true);
    clearRemap();
    await releaseModel();
    await deleteFiles(null);
    await patchOff({ ready: false, verified: false, variant: 'q8', opt: 'all', remap: false });
    await refresh();
    lock(false);
  }

  async function onTest() {
    const lines = $('testIn').value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 30);
    if (!lines.length) return;
    const cfg = await getOff();
    if (!(await cachedState(cfg.variant)).ok && !model.pipe) { $('testOut').textContent = 'Önce modeli indirin.'; return; }
    lock(true);
    $('testOut').textContent = 'Çevriliyor…';
    const t0 = Date.now();
    try {
      const key = cfg.variant + '|' + cfg.opt;
      if (!cfg.remap) clearRemap();
      else if (!remap.enc || remap.key !== key) buildRemap(await loadModel(null, cfg.variant, cfg.opt), await fetchVocabJson(), key);
      const out = guardOutputs(lines, await translateTexts(lines, cfg.variant, cfg.opt));
      $('testOut').textContent = out.map((x, i) => lines[i] + '\n→ ' + (x || '(boş ya da anlamsız)')).join('\n\n') +
        '\n\n(' + lines.length + ' satır, ' + ((Date.now() - t0) / 1000).toFixed(1) + ' sn)' +
        (cfg.verified ? '' : '\nNot: model doğrulanmadı, altyazıda kullanılmıyor.');
    } catch (e) {
      $('testOut').textContent = errText(e);
    } finally {
      lock(false);
    }
  }

  $('btnDownload').addEventListener('click', onDownload);
  $('btnFp32').addEventListener('click', onFp32);
  $('btnDelete').addEventListener('click', onDelete);
  $('btnTest').addEventListener('click', onTest);
  showRam();
  refresh();
}

if (isHost) startHost();
else if (typeof document !== 'undefined') startPage();

export const __test = { overlap, verify, words, CHECKS, vocabCheck, buildRemap, decodeTrueIds, runModel, getOff, translateTexts, looksGibberish };
