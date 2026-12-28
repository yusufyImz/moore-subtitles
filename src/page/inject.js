// inject.js — Moore Subtitles sayfa (MAIN dünya) betiği.
// fetch, XMLHttpRequest, Worker ve kaynak zamanlaması üzerinden altyazı dosyasını ve Play API
// yanıtını yakalar, içerik betiğine window.postMessage köprüsüyle iletir. Ayara göre oynatıcının
// kendi altyazısını boşaltır, sıradaki bölümün altyazı listesini alır ve (açıksa) yazısız yayına geçer.
// Bu dünyada çalışan her şeyi sayfa görebilir ve taklit edebilir: burada anahtar ya da ayar tutulmaz.
(() => {
  'use strict';
  if (window.__crtrHooked) return;
  window.__crtrHooked = true;

  const TAG = '__crtr';
  const pageFetch = window.fetch; // kancasız fetch: kendi isteklerimiz bununla gider
  const MB = 1e6;
  const LIMIT = {
    jsonBytes: 4 * MB,     // bundan büyük JSON yanıtına bakılmaz
    subBytes: 8 * MB,      // altyazı olduğu bilinen dosya üst sınırı
    guessBytes: 2 * MB,    // altyazı olduğu bilinmeyen metin üst sınırı
    altTtlMs: 20 * 60 * 1000,
    subsPerList: 40
  };

  // ================= köprü =================
  function post(payload) {
    try { window.postMessage(Object.assign({ [TAG]: true, dir: 'up' }, payload), '*'); } catch (e) {}
  }
  const note = (msg) => post({ type: 'note', msg });
  const notedOnce = new Set();
  function noteOnce(key, msg) {
    if (notedOnce.has(key)) return;
    notedOnce.add(key);
    note(msg);
  }

  // İçerik betiğinden (dir: 'down') gelen istekler
  const downHandlers = {
    ping: () => post({ type: 'ready' }),
    prefetchNext: () => prefetchNextEpisode(),
    diag: () => post({ type: 'diagResult', data: diagSnapshot() })
  };
  window.addEventListener('message', (ev) => {
    const d = ev.data;
    if (ev.source !== window || !d || d[TAG] !== true || d.dir !== 'down') return;
    if (!Object.prototype.hasOwnProperty.call(downHandlers, d.type)) return;
    try { Promise.resolve(downHandlers[d.type]()).catch(() => {}); } catch (e) {}
  });
  post({ type: 'ready' });

  // ================= ayar bayrakları (içerik betiği yazar) =================
  function readFlag(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  const blankOn = () => readFlag('__crtr_blank') !== '0';   // oynatıcıya boş altyazı ver (varsayılan açık)
  const cleanOn = () => readFlag('__crtr_clean') === '1';   // yazısız yayın (varsayılan kapalı)
  const nextOn = () => readFlag('__crtr_next') === '1';     // sıradaki bölüm (varsayılan kapalı)
  const swapAllowed = () => cleanOn() && blankOn();
  // Oynatıcının oturum başlığı yalnızca bu iki özellikten biri açıkken okunur
  const authAllowed = () => cleanOn() || nextOn();

  // ================= adres yardımcıları =================
  function absUrl(u) {
    try { return new URL(String(u), location.href).href; } catch (e) { return String(u); }
  }
  function pathOf(u) {
    try { return new URL(String(u), location.href).pathname; } catch (e) { return ''; }
  }
  function shortUrl(u) {
    try {
      const x = new URL(String(u), location.href);
      const p = x.pathname;
      return x.hostname + (p.length > 70 ? '…' + p.slice(-70) : p);
    } catch (e) { return String(u).slice(0, 80); }
  }
  // Adresin biçimi: uzun parçalar <uzunluk>, sorgudan yalnızca anahtarlar (bilet/imza sızmaz)
  function shapeOf(u) {
    try {
      const x = new URL(String(u), location.href);
      const segs = x.pathname.split('/').map((s) => (s.length > 26 ? '<' + s.length + '>' : s));
      const keys = Array.from(x.searchParams.keys()).join('&');
      return x.hostname + segs.join('/') + (keys ? '?' + keys : '');
    } catch (e) { return String(u).slice(0, 60); }
  }
  function requestUrlOf(input) {
    try { return typeof input === 'string' ? input : (input && input.url) || String(input); } catch (e) { return ''; }
  }

  // ================= altyazı metni tanıma ve boşaltma =================
  const SUB_FILE_RE = /\.(ass|ssa|vtt)(\?|#|$)/i;
  const MEDIA_RE = /\.(m4s|mp4|m4a|m4v|ts|aac|jpe?g|png|webp|avif|gif|svg|ico|woff2?|ttf|otf|css)(\?|$)/i;
  const isSubFileUrl = (u) => typeof u === 'string' && SUB_FILE_RE.test(u);
  function isVtt(s) {
    return typeof s === 'string' && /^﻿?\s*WEBVTT/.test(s) && s.includes('-->') &&
      !/\.(jpg|jpeg|png|webp)(#|\?|$)/im.test(s.slice(0, 3000)); // küçük resim (thumbnail) VTT'si değil
  }
  function isAss(s) {
    return typeof s === 'string' && s.length > 40 &&
      (/^﻿?\s*\[Script Info\]/i.test(s.slice(0, 400)) || (s.includes('[Events]') && s.includes('Dialogue:')));
  }
  const isSubText = (s) => isAss(s) || isVtt(s);
  const subKindOf = (s) => (isAss(s) ? 'ass' : 'vtt');

  const EMPTY_VTT = 'WEBVTT\n\n';
  const EMPTY_ASS = '[Script Info]\nScriptType: v4.00+\n\n[Events]\n' +
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n';
  // [Events] içindeki Dialogue satırlarını atar; başlık, stiller ve Format satırı kalır
  function stripDialogue(text) {
    let inEvents = false;
    return text.split(/\r?\n/).filter((line) => {
      const x = line.trim();
      if (/^\[.*\]$/.test(x)) { inEvents = /^\[events\]$/i.test(x); return true; }
      return !(inEvents && /^dialogue\s*:/i.test(x));
    }).join('\n');
  }
  function blankOf(text) {
    if (isAss(text)) return stripDialogue(text);
    return isVtt(text) ? EMPTY_VTT : text;
  }
  const blankUrls = new Map();
  function blankUrlFor(kind) {
    const key = kind === 'vtt' ? 'vtt' : 'ass';
    if (blankUrls.has(key)) return blankUrls.get(key);
    const text = key === 'vtt' ? EMPTY_VTT : EMPTY_ASS;
    try {
      if (typeof URL.createObjectURL === 'function' && typeof Blob === 'function') {
        const u = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
        blankUrls.set(key, u);
        return u;
      }
    } catch (e) {}
    try { return 'data:text/plain;charset=utf-8,' + encodeURIComponent(text); } catch (e) { return null; }
  }
  function syntheticResponse(body, res, url) {
    const h = new Headers(res.headers);
    h.delete('content-length');
    h.delete('content-encoding');
    const out = new Response(body, { status: res.status, statusText: res.statusText, headers: h });
    if (url) { try { Object.defineProperty(out, 'url', { value: url }); } catch (e) {} }
    return out;
  }

  // ================= tanı kaydı =================
  const record = {
    events: [], manifests: [], swaps: [], workers: [], skipped: {}, hooks: {},
    maniShapes: [], maniFail: [], maniReq: [], probe: []
  };
  function pushCapped(arr, item, max) {
    arr.push(item);
    if (arr.length > max) arr.shift();
  }
  function logEvent(kind, url, extra) {
    const u = String(url || '');
    if (MEDIA_RE.test(u)) { // video parçaları vb. yalnızca sayılır
      const ext = (/\.([a-z0-9]+)(\?|$)/i.exec(u) || [0, '?'])[1].toLowerCase();
      record.skipped[ext] = (record.skipped[ext] || 0) + 1;
      return;
    }
    pushCapped(record.events, Object.assign({ t: (performance.now() / 1000).toFixed(1), kind, url: shortUrl(u) }, extra || {}), 70);
  }
  function logSwap(where, n) {
    pushCapped(record.swaps, { where, n: n || 1 }, 30);
  }
  function diagSnapshot() {
    const pathClean = Array.from(cleanPaths).map((p) => {
      const m = /\/([^/]+)\/clean\//i.exec(p);
      return m ? 'yol:' + m[1].slice(-12) : 'yol:' + p.slice(-24);
    });
    return JSON.parse(JSON.stringify({
      hooks: record.hooks,
      maniShapes: record.maniShapes,
      maniFail: record.maniFail,
      maniReq: record.maniReq,
      probe: record.probe,
      known: Array.from(knownSubs).filter((x) => x.startsWith('/')).map((x) => x.slice(-68)),
      clean: Array.from(new Set(Array.from(cleanByAi.keys()).concat(pathClean))),
      manifests: record.manifests,
      swaps: record.swaps,
      workers: record.workers,
      skipped: record.skipped,
      events: record.events
    }));
  }

  // ================= oynatıcının oturum başlığı =================
  // Yalnızca bellekte; ayarlar gerektirmiyorsa hiç okunmaz ve eldeki silinir.
  let authHeader = null;
  function rememberAuth(value) {
    if (!authAllowed()) { authHeader = null; return; }
    if (/^Bearer /i.test(String(value))) authHeader = String(value);
  }
  function currentAuth() {
    if (!authAllowed()) authHeader = null;
    return authHeader;
  }
  const authHeaders = () => { const a = currentAuth(); return a ? { Authorization: a } : undefined; };
  function authFrom(headers) {
    if (!headers) return null;
    try {
      return typeof headers.get === 'function' ? headers.get('authorization') : (headers.Authorization || headers.authorization);
    } catch (e) { return null; }
  }
  function captureFetchAuth(input, init) {
    if (!authAllowed()) { authHeader = null; return; }
    const au = authFrom(init && init.headers) || (input && typeof input === 'object' ? authFrom(input.headers) : null);
    if (au) rememberAuth(au);
  }

  // ================= bilinen altyazı adresleri =================
  // Play API'nin verdiği adresler: uzantısı .ass olmasa da altyazı olarak tanınır
  const knownSubs = new Set();
  function addKnownSub(u) {
    if (!u) return;
    knownSubs.add(absUrl(u));
    const p = pathOf(u);
    if (p && p.length > 8) knownSubs.add(p);
  }
  const isKnownSub = (u) => !!u && (knownSubs.has(absUrl(u)) || knownSubs.has(pathOf(u)));
  const isSubUrl = (u) => isSubFileUrl(u) || isKnownSub(u);
  const isSubContentType = (ct) => ct.includes('ssa') || ct.includes('x-ass') || ct.includes('text/ass') || ct.includes('text/vtt');
  const isTextish = (ct, url) => ct.startsWith('text/plain') || ct.includes('octet-stream') || isSubContentType(ct) ||
    (!ct && /\.txt(\?|$)/i.test(url || ''));
  const jsonUrlLike = (u) => /play|subtitle|playback|stream|vilos|media/i.test(u || '');
  function looksLikeSubBytes(buf) {
    try {
      const head = new TextDecoder('utf-8').decode(new Uint8Array(buf, 0, Math.min(400, buf.byteLength)));
      return /^﻿?\s*(?:\[Script Info\]|WEBVTT|\d+\s*\r?\n\d\d:)/i.test(head) || head.includes('[Events]');
    } catch (e) { return false; }
  }

  const reportText = (text, url) => post({ type: 'ass', text, url: url ? absUrl(url) : null });
  const reportUrl = (url, from) => post({ type: 'url', url: absUrl(url), from });

  // ================= Play API yanıtı =================
  // JSON içindeki tüm "subtitles" / "captions" listelerini toplar
  function collectSubs(obj, depth, acc) {
    const out = acc || [];
    if (!obj || typeof obj !== 'object' || depth > 5) return out;
    let n = 0;
    for (const k in obj) {
      if (++n > 80) break;
      const v = obj[k];
      if (!v || typeof v !== 'object') continue;
      if (/^(subtitles|captions|closed_captions)$/i.test(k)) addSubEntries(out, k, v);
      else collectSubs(v, depth + 1, out);
    }
    return out;
  }
  function addSubEntries(out, listKey, list) {
    const items = Array.isArray(list) ? list.map((x) => [null, x]) : Object.entries(list);
    for (const [key, it] of items) {
      if (!it || typeof it !== 'object' || typeof it.url !== 'string' || !it.url) continue;
      out.push({
        kind: /cap/i.test(listKey) ? 'captions' : 'subtitles',
        lang: String(it.language || it.locale || key || ''),
        url: absUrl(it.url),
        format: String(it.format || '').toLowerCase()
      });
    }
  }
  const usableSubs = (subs) => subs.filter((x) => x.url && x.lang && x.lang !== 'none');

  // Bölüm bilgisi (content/v2/cms/objects/<bölüm>): dizi adı sekme başlığından güvenilirdir;
  // sekme başlığı sayfa geçişinde bir süre genel kalabiliyor
  const CMS_OBJ_RE = /\/content\/v2\/cms\/objects\/([A-Z0-9]{5,24})/;
  function reportMeta(obj, url) {
    const m = CMS_OBJ_RE.exec(String(url || ''));
    if (!m || !obj || !Array.isArray(obj.data)) return;
    for (const it of obj.data.slice(0, 5)) {
      const em = it && it.episode_metadata;
      if (!em || typeof em.series_title !== 'string' || !em.series_title.trim()) continue;
      const id = typeof it.id === 'string' && /^[A-Z0-9]{5,24}$/.test(it.id) ? it.id : m[1];
      post({ type: 'meta', id, series: em.series_title.slice(0, 120) });
    }
  }

  function handleJson(obj, url) {
    reportMeta(obj, url);
    rememberPlay(obj, url);
    const subs = collectSubs(obj, 0);
    if (subs.length) {
      subs.forEach((x) => addKnownSub(x.url));
      post({ type: 'json', subs, url: absUrl(url) });
    }
    maybeFetchOriginalVersion(obj, url, subs);
  }

  // Ek oynatma oturumunu kapatır (eşzamanlı yayın sınırına takılmamak için)
  function releaseSession(playUrl, guid, token, headers) {
    try {
      const x = new URL(playUrl);
      const m = /^(.*?\/v\d+)\//.exec(x.pathname);
      if (!m) return;
      const del = x.origin + m[1] + '/token/' + encodeURIComponent(guid) + '/' + encodeURIComponent(token);
      pageFetch.call(window, del, { method: 'DELETE', credentials: 'include', headers }).catch(() => {});
    } catch (e) {}
  }
  // Başka bir oynatma adresinin JSON'unu alır; hata olursa günlüğe yazar ve null döner
  async function fetchPlayJson(url, headers, failMsg) {
    try {
      const r = await pageFetch.call(window, url, { credentials: 'include', headers });
      if (r.ok) return await r.json();
      note(failMsg + ' (HTTP ' + r.status + ')');
    } catch (e) {
      note(failMsg + ': ' + String((e && e.message) || e).slice(0, 60));
    }
    return null;
  }

  // ---------- dublajlı bölüm: orijinal sürümün altyazıları ----------
  const altBusy = new Set();
  const altCache = new Map(); // orijinal guid → { subs, at }
  function dubInfo(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const versions = Array.isArray(obj.versions) ? obj.versions : null;
    const audio = String(obj.audioLocale || obj.audio_locale || '');
    if (!versions || !versions.length || !audio) return null;
    const cur = versions.find((v) => v && v.audio_locale === audio);
    const orig = versions.find((v) => v && v.original === true) ||
      versions.find((v) => v && /^ja/i.test(String(v.audio_locale || '')));
    if (!cur || !orig || !cur.guid || !orig.guid || orig.guid === cur.guid) return null; // zaten orijinal ses
    return { audio, cur, orig };
  }
  const hasOwnCaptions = (obj) => !!(obj.captions && typeof obj.captions === 'object' &&
    Object.values(obj.captions).some((x) => x && typeof x.url === 'string' && x.url));

  function maybeFetchOriginalVersion(obj, url, dubSubs) {
    try {
      const dub = dubInfo(obj);
      if (!dub) return;
      const { audio, cur, orig } = dub;
      if (hasOwnCaptions(obj)) {
        noteOnce('dubcc:' + cur.guid, 'Dublaj (' + audio + '): dublajın kendi kapalı altyazısı (CC) kullanılacak');
        return;
      }
      const playUrl = absUrl(url);
      if (playUrl.indexOf(cur.guid) < 0) { noteOnce('dubnourl', 'Dublaj (' + audio + '): orijinal sürümün adresi çıkarılamadı'); return; }
      const page = location.pathname;
      const send = (subs) => {
        if (location.pathname !== page) return; // bu arada başka bölüme geçildi
        post({ type: 'altjson', subs, dubSubs, audio, origAudio: String(orig.audio_locale || '') });
      };
      const cached = altCache.get(orig.guid);
      if (cached && Date.now() - cached.at < LIMIT.altTtlMs) { send(cached.subs); return; }
      if (altBusy.has(orig.guid)) return;
      altBusy.add(orig.guid);
      note('Dublaj algılandı (' + audio + '), orijinal sürümün (' + (orig.audio_locale || '?') + ') altyazıları alınıyor');
      fetchOriginalSubs(playUrl.split(cur.guid).join(orig.guid), orig.guid).then((subs) => {
        if (subs) send(subs);
      });
    } catch (e) {}
  }
  async function fetchOriginalSubs(altUrl, guid) {
    const headers = authHeaders();
    const j = await fetchPlayJson(altUrl, headers, 'Orijinal sürüm altyazısı alınamadı');
    altBusy.delete(guid);
    if (!j || typeof j !== 'object') return null;
    if (j.token) releaseSession(altUrl, guid, j.token, headers);
    const subs = usableSubs(collectSubs(j, 0));
    if (!subs.length) { note('Orijinal sürümde de altyazı bulunamadı'); return null; }
    altCache.set(guid, { subs, at: Date.now() });
    return subs;
  }

  // ---------- sıradaki bölüm: altyazı listesini önceden al ----------
  // Bu bölümün oynatma isteği hatırlanır; istenince aynı adresle sıradaki bölümünki alınır.
  let lastPlay = null;
  const nextById = new Map();
  const nextAsked = new Set();
  const ID_RE = /^[A-Z0-9]{6,24}$/i;
  function pageEpisodeId() {
    const m = /\/watch\/([A-Z0-9]{6,24})(?:[/?#]|$)/i.exec(location.pathname);
    return m ? m[1] : '';
  }
  function isPlayHost(u) {
    try { return /(?:^|\.)(?:crunchyroll\.com|crunchyrollsvc\.com)$/i.test(new URL(u).hostname); } catch (e) { return false; }
  }
  function findNextIdIn(obj, id, depth) {
    if (!obj || typeof obj !== 'object' || depth > 4) return '';
    if (obj.id === id && typeof obj.next_episode_id === 'string' && ID_RE.test(obj.next_episode_id)) return obj.next_episode_id;
    let n = 0;
    for (const k in obj) {
      if (++n > 60) break;
      const v = obj[k];
      if (v && typeof v === 'object') {
        const found = findNextIdIn(v, id, depth + 1);
        if (found) return found;
      }
    }
    return '';
  }
  function rememberPlay(obj, url) {
    try {
      const id = pageEpisodeId();
      if (!id) return;
      const nx = findNextIdIn(obj, id, 0);
      if (nx) nextById.set(id, nx);
      const u = absUrl(url);
      const isThisPlay = u.indexOf('/' + id + '/') >= 0 && /play/i.test(u) && isPlayHost(u);
      if (isThisPlay && obj && (obj.token || collectSubs(obj, 0).length)) lastPlay = { url: u, id, page: location.pathname };
    } catch (e) {}
  }
  async function lookupNextId(id, headers) {
    if (nextById.has(id)) return nextById.get(id);
    try {
      const r = await pageFetch.call(window, 'https://www.crunchyroll.com/content/v2/discover/up_next/' + encodeURIComponent(id),
        { credentials: 'include', headers });
      if (!r.ok) { note('Sıradaki bölüm sorgusu başarısız (HTTP ' + r.status + ')'); return ''; }
      const j = await r.json();
      const first = j && Array.isArray(j.data) ? j.data[0] : null;
      const panel = first && (first.panel || first);
      const nid = panel && typeof panel.id === 'string' ? panel.id : '';
      return nid && nid !== id && ID_RE.test(nid) ? nid : '';
    } catch (e) { return ''; }
  }
  async function prefetchNextEpisode() {
    if (!nextOn()) return; // ayar kapalıyken hiç istek atılmaz
    const page = location.pathname;
    if (nextAsked.has(page) || !lastPlay || lastPlay.page !== page) return; // bu çerçeve oynatma isteğini görmedi
    nextAsked.add(page);
    const play = lastPlay;
    const headers = authHeaders();
    const nid = await lookupNextId(play.id, headers);
    if (!nid) { note('Sıradaki bölüm bulunamadı (son bölüm olabilir)'); return; }
    if (location.pathname !== page) return;
    const nextUrl = play.url.split('/' + play.id + '/').join('/' + nid + '/');
    if (nextUrl === play.url || !isPlayHost(nextUrl)) return;
    const j = await fetchPlayJson(nextUrl, headers, 'Sıradaki bölümün altyazı listesi alınamadı');
    if (!j || typeof j !== 'object') return;
    if (j.token) releaseSession(nextUrl, nid, j.token, headers);
    if (location.pathname !== page) return;
    const subs = usableSubs(collectSubs(j, 0));
    if (!subs.length) { note('Sıradaki bölümde altyazı bulunamadı'); return; }
    post({ type: 'nextjson', subs: subs.slice(0, LIMIT.subsPerList), nextId: nid });
  }

  // ================= yazısız (temiz) yayın — yalnızca cleanStream açıkken =================
  // 1) Manifest adresindeki base64 yük (ai/hl): aynı bölümün hl=clean manifesti öğrenilir.
  // 2) Yol biçimi: .../enus/cenc/dash/manifest.mpd → .../clean/cenc/dash/manifest.mpd (önce sınanır).
  const MANI_RE = /\/manifest\/[^./?#]+\.([^./?#]+)\./;
  const CLEAN_RE = /\/clean\/(?:cenc\/)?(?:dash\/manifest\.mpd|hls\/[^/?#]+\.m3u8)/i;
  const PATH_RE = /\/(?!clean\/|cenc\/|dash\/|hls\/)([a-z]{2}[a-z0-9]{2,4})\/((?:cenc\/)?(?:dash\/manifest\.mpd|hls\/[^/?#]+\.m3u8))/i;
  const cleanByAi = new Map();
  const cleanPaths = new Set();
  const probeOk = new Map();
  const probing = new Map();

  function decodeBase64Url(s) {
    let b = s.replace(/-/g, '+').replace(/_/g, '/');
    while (b.length % 4) b += '=';
    const bin = atob(b);
    try {
      return decodeURIComponent(Array.prototype.map.call(bin, (c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join(''));
    } catch (e) { return bin; }
  }
  function manifestPayload(u) {
    const m = MANI_RE.exec(String(u || ''));
    if (!m) return null;
    const fail = (why) => { if (record.maniFail.length < 6) record.maniFail.push({ why, shape: shapeOf(u) }); return null; };
    try {
      const o = JSON.parse(decodeBase64Url(m[1]));
      return o && typeof o === 'object' ? o : fail('JSON nesne değil');
    } catch (e) { return fail('çözülemedi len=' + m[1].length + ' ' + String(e.name)); }
  }
  const payloadField = (p, k) => String(p[k] != null ? p[k] : '?');
  function learnManifest(u) {
    const p = manifestPayload(u);
    if (!p) return null;
    const ai = payloadField(p, 'ai');
    const hl = payloadField(p, 'hl');
    if (!record.manifests.some((x) => x.ai === ai && x.hl === hl)) {
      pushCapped(record.manifests, { ai: ai.slice(-12), hl, keys: Object.keys(p).join(',') }, 30);
    }
    if (hl === 'clean' && !cleanByAi.has(ai)) {
      cleanByAi.set(ai, absUrl(u));
      note('Temiz (altyazısız) yayın adresi bulundu');
    }
    return p;
  }
  function cleanByPayload(u) {
    if (!swapAllowed()) return null;
    const p = manifestPayload(u);
    if (!p || String(p.hl) === 'clean') return null;
    return cleanByAi.get(payloadField(p, 'ai')) || null;
  }
  function pathClean(u) {
    return typeof u === 'string' && !CLEAN_RE.test(u) && PATH_RE.test(u) ? u.replace(PATH_RE, '/clean/$2') : null;
  }
  const pathKnownClean = (u) => probeOk.get(u) || cleanPaths.has(pathOf(u));

  function isApiEndpoint(u) {
    try {
      const x = new URL(String(u), location.href);
      return x.origin === location.origin ||
        (/(?:^|\.)crunchyroll\.com$/i.test(x.hostname) && /playback|play-service|cms/i.test(x.hostname + x.pathname));
    } catch (e) { return false; }
  }
  function probeModes(u) {
    const au = currentAuth();
    if (isApiEndpoint(u) && au) return [{ credentials: 'include', headers: { Authorization: au } }, { credentials: 'omit' }];
    return [{ credentials: 'omit' }, { credentials: 'include', headers: au ? { Authorization: au } : undefined }];
  }
  // Temiz adres gerçekten bir MPD/M3U8 döndürüyor mu? Sonuç adres başına bir kez hesaplanır.
  function probeClean(u) {
    if (!cleanOn()) return Promise.resolve(false);
    if (probeOk.has(u)) return Promise.resolve(probeOk.get(u));
    if (probing.has(u)) return probing.get(u);
    const pr = runProbe(u).then((ok) => {
      probeOk.set(u, ok);
      probing.delete(u);
      return ok;
    });
    probing.set(u, pr);
    return pr;
  }
  async function runProbe(u) {
    let lastStatus = 0;
    let lastErr = '';
    for (const opt of probeModes(u)) {
      try {
        const r = await pageFetch.call(window, u, opt);
        lastStatus = r.status;
        const head = r.ok ? (await r.text()).slice(0, 300) : '';
        const isMpd = /<MPD/i.test(head);
        const isHls = /^\s*#EXTM3U/im.test(head);
        if (r.ok && (isMpd || isHls)) {
          if (CLEAN_RE.test(u)) cleanPaths.add(pathOf(u));
          pushCapped(record.probe, { url: shapeOf(u), st: r.status, mpd: isMpd, hls: isHls }, 30);
          return true;
        }
        if (r.status !== 401 && r.status !== 403) break; // yetki sorunu değilse ikinci yolu deneme
      } catch (e) {
        lastErr = String(e).slice(0, 60);
      }
    }
    pushCapped(record.probe, lastStatus ? { url: shapeOf(u), st: lastStatus, mpd: false } : { url: shapeOf(u), err: lastErr || 'hata' }, 30);
    note(lastStatus ? 'Temiz yayın doğrulanamadı: HTTP ' + lastStatus : 'Temiz yayın sınaması başarısız');
    return false;
  }

  // İstek adresinin temiz yayın karşılığı; yoksa null. Sınanmamış yol adayı arka planda sınanır.
  function cleanRequestUrl(url, via) {
    let target = null;
    if (url.indexOf('/manifest/') >= 0) {
      learnManifest(url);
      target = cleanByPayload(url);
      if (target) { logSwap(via + ' istek'); noteOnce('swapreq', 'Manifest isteği temiz yayına yönlendirildi'); }
    }
    const cur = target || url;
    if (/manifest/i.test(cur)) recordManifestRequest(cur);
    const cand = swapAllowed() ? pathClean(cur) : null;
    if (cand) {
      if (pathKnownClean(cand)) {
        logSwap(via + ' istek yol');
        noteOnce('swapreq', 'Manifest isteği temiz yayına yönlendirildi');
        target = cand;
      } else probeClean(cand);
    }
    return target;
  }
  function recordManifestRequest(u) {
    const sh = shapeOf(u);
    if (record.maniReq.length < 8 && !record.maniReq.includes(sh)) record.maniReq.push(sh);
  }

  // ---------- JSON içindeki manifest adresleri ----------
  function eachString(o, cb, path, depth) {
    if (depth > 12 || o == null || typeof o !== 'object') return;
    for (const k of Object.keys(o)) {
      const v = o[k];
      const p = path ? path + '.' + k : k;
      if (typeof v === 'string') cb(o, k, v, p);
      else if (v && typeof v === 'object') eachString(v, cb, p, depth + 1);
    }
  }
  function pathCandidates(obj) {
    const out = [];
    eachString(obj, (parent, k, v) => { const c = pathClean(v); if (c) out.push([parent, k, c]); }, '', 0);
    return out;
  }
  const hasManifestHint = (t) => t.indexOf('/manifest/') >= 0 || t.indexOf('/cenc/dash/') >= 0 ||
    t.indexOf('/cenc/hls/') >= 0 || /\.(mpd|m3u8)/i.test(t);

  function noteManifestShapes(obj) {
    eachString(obj, (parent, k, v, p) => {
      if (v.indexOf('/manifest/') >= 0) learnManifest(v);
      if (!/manifest|\.(mpd|m3u8)/i.test(v) || record.maniShapes.length >= 14) return;
      const sh = shapeOf(v);
      const at = p.slice(-50);
      if (!record.maniShapes.some((x) => x.p === at && x.s === sh)) record.maniShapes.push({ p: at, s: sh });
    }, '', 0);
  }
  // Sunucunun JSON'da kendisinin verdiği temiz adresler
  function serverCleanUrls(obj) {
    const found = { dash: null, hls: null };
    eachString(obj, (parent, k, v) => {
      if (!CLEAN_RE.test(v) || !(/^(https?:)?\/\//.test(v) || v[0] === '/')) return;
      if (/\.m3u8/i.test(v)) found.hls = found.hls || v;
      else found.dash = found.dash || v;
      cleanPaths.add(pathOf(v));
    }, '', 0);
    return found.dash || found.hls ? found : null;
  }
  function swapPayloadUrls(obj) {
    let n = 0;
    eachString(obj, (parent, k, v) => {
      if (v.indexOf('/manifest/') < 0) return;
      const c = cleanByPayload(v);
      if (c && c !== v) { parent[k] = c; n++; }
    }, '', 0);
    return n;
  }
  function swapWithServerClean(obj, server) {
    let n = 0;
    for (const [parent, k, c] of pathCandidates(obj)) {
      const sc = /\.m3u8/i.test(c) ? server.hls : server.dash;
      if (sc) { parent[k] = sc; n++; }
    }
    if (n) noteOnce('servclean', 'Sunucunun kendi temiz yayın adresi kullanıldı');
    return n;
  }
  function swapProbedPaths(obj) {
    let n = 0;
    for (const [parent, k, c] of pathCandidates(obj)) {
      if (probeOk.get(c)) { parent[k] = c; n++; } else probeClean(c);
    }
    return n;
  }
  // JSON'daki gömülü yazılı yayın adreslerini (biliniyorsa) temiz olanla değiştirir; değişen sayıyı döner
  function rewriteJson(obj, srcUrl) {
    noteManifestShapes(obj);
    let n = swapPayloadUrls(obj);
    const server = serverCleanUrls(obj);
    if (swapAllowed()) {
      if (server) n += swapWithServerClean(obj, server);
      n += swapProbedPaths(obj);
    }
    if (n) {
      logSwap('json ' + shortUrl(srcUrl), n);
      noteOnce('swapjson', 'Gömülü altyazılı yayın → temiz yayın (' + n + ' adres değişti)');
    }
    return n;
  }
  // fetch yanıtı beklenebildiği için: tüm yol adayları sınanır, geçenler değiştirilir
  async function rewriteJsonProbed(obj, srcUrl) {
    let n = rewriteJson(obj, srcUrl);
    const cands = pathCandidates(obj);
    if (!cands.length || !swapAllowed()) return n;
    await Promise.all(Array.from(new Set(cands.map((x) => x[2]))).map(probeClean));
    let swapped = 0;
    for (const [parent, k, c] of cands) {
      if (probeOk.get(c)) { parent[k] = c; swapped++; }
    }
    if (swapped) {
      n += swapped;
      logSwap('json yol ' + shortUrl(srcUrl), swapped);
      noteOnce('swappath', 'Gömülü altyazılı yayın → temiz yayın (yol, ' + swapped + ' adres)');
    }
    return n;
  }

  // ================= fetch kancası =================
  function redirectFetchInput(input, target) {
    if (typeof input === 'string' || input instanceof URL) return target;
    if (input && input.url) return new Request(target, input);
    return input;
  }
  async function inspectJsonResponse(res, url, info) {
    const text = await res.clone().text();
    let obj = null;
    try { obj = JSON.parse(text); } catch (e) {}
    if (obj && typeof obj === 'object') {
      handleJson(obj, url);
      if (hasManifestHint(text)) {
        info.manifest = true;
        const n = await rewriteJsonProbed(obj, url);
        if (n) {
          info.swapped = n;
          logEvent('fetch', url, info);
          return syntheticResponse(JSON.stringify(obj), res, url);
        }
      }
    }
    logEvent('fetch', url, info);
    return res;
  }
  async function inspectOtherResponse(res, url, reqUrl, ct, len, info) {
    const knownSub = isSubUrl(url) || isSubUrl(reqUrl) || isSubContentType(ct);
    const skip = (!knownSub && !isTextish(ct, url)) ||
      (!knownSub && MEDIA_RE.test(url)) ||                       // video/ses parçası oynatıcıyı bekletmesin
      (len && len > (knownSub ? LIMIT.subBytes : LIMIT.guessBytes));
    if (skip) { logEvent('fetch', url, info); return res; }
    if (!knownSub && !len) {
      // Boyutu bilinmeyen genel yanıt: oynatıcıyı bekletmeden arkada oku
      res.clone().text().then((t) => { if (t.length < LIMIT.subBytes && isSubText(t)) reportText(t, url); }, () => {});
      logEvent('fetch', url, info);
      return res;
    }
    const text = await res.clone().text();
    if (!isSubText(text)) { logEvent('fetch', url, info); return res; }
    info.sub = subKindOf(text);
    info.lines = (text.match(/\nDialogue:|-->/g) || []).length;
    reportText(text, url);
    if (!blankOn() || !res.ok) { logEvent('fetch', url, info); return res; }
    info.blanked = true;
    logEvent('fetch', url, info);
    noteOnce('fetch', 'Oynatıcının altyazısı boşaltıldı (fetch): ' + pathOf(url).slice(-40));
    return syntheticResponse(blankOf(text), res, url);
  }
  async function inspectFetchResponse(res, reqUrl) {
    try {
      if (!res || res.type === 'opaque' || res.status === 204 || res.status === 304) {
        logEvent('fetch', reqUrl, { st: res ? res.type || res.status : '?' });
        return res;
      }
      const url = res.url || reqUrl;
      const ct = ((res.headers && res.headers.get('content-type')) || '').toLowerCase();
      const len = +(res.headers.get('content-length') || 0);
      const info = { st: res.status, ct: ct.split(';')[0] };
      if (ct.includes('json') && (!len || len < LIMIT.jsonBytes)) return await inspectJsonResponse(res, url, info);
      return await inspectOtherResponse(res, url, reqUrl, ct, len, info);
    } catch (e) { return res; }
  }
  function hookFetch() {
    if (typeof pageFetch !== 'function') return;
    const hooked = function (input, init) {
      const args = Array.prototype.slice.call(arguments);
      let reqUrl = requestUrlOf(input);
      try { captureFetchAuth(input, init); } catch (e) {}
      try {
        const target = cleanRequestUrl(reqUrl, 'fetch');
        if (target) { args[0] = redirectFetchInput(input, target); reqUrl = target; }
      } catch (e) {}
      return pageFetch.apply(this, args).then((res) => inspectFetchResponse(res, reqUrl));
    };
    try { Object.defineProperty(hooked, 'name', { value: 'fetch' }); } catch (e) {}
    window.fetch = hooked;
    record.hooks.fetch = true;
  }

  // ================= XMLHttpRequest kancası =================
  const XP = window.XMLHttpRequest && XMLHttpRequest.prototype;
  // Asıl yanıtı, örneğe tanımladığımız getter'ı atlayarak okumak için
  const XHR_TEXT = XP ? Object.getOwnPropertyDescriptor(XP, 'responseText') : null;
  const XHR_BODY = XP ? Object.getOwnPropertyDescriptor(XP, 'response') : null;

  function overrideXhrBody(xhr, text, body) {
    Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => text });
    Object.defineProperty(xhr, 'response', { configurable: true, get: () => body });
  }
  function resetXhrMarks(xhr) {
    xhr.__crtrDone = false;
    xhr.__crtrReported = false;
    xhr.__crtrJsonSeen = false;
    try { delete xhr.responseText; } catch (e) {}
    try { delete xhr.response; } catch (e) {}
  }
  function xhrContentType(xhr) {
    try { return (xhr.getResponseHeader('content-type') || '').toLowerCase(); } catch (e) { return ''; }
  }
  function onXhrJson(xhr, url, info) {
    const rtype = xhr.responseType;
    let obj = null;
    let text = null;
    try {
      if (rtype === 'json') { obj = XHR_BODY.get.call(xhr); text = obj ? JSON.stringify(obj) : ''; }
      else { text = XHR_TEXT.get.call(xhr); obj = JSON.parse(text); }
    } catch (e) {}
    if (obj && typeof obj === 'object') {
      try { handleJson(obj, url); } catch (e) {}
      xhr.__crtrJsonSeen = true;
      if (text && hasManifestHint(text)) {
        info.manifest = true;
        const n = rewriteJson(obj, url);
        if (n) {
          info.swapped = n;
          const out = JSON.stringify(obj);
          overrideXhrBody(xhr, out, rtype === 'json' ? obj : out);
        }
      }
    }
    logEvent('xhr', url, info);
  }
  function onXhrText(xhr, url, ct, info) {
    if (!isSubUrl(url) && !isTextish(ct, url)) { logEvent('xhr', url, info); return; }
    if (xhr.responseType !== '' && xhr.responseType !== 'text') return;
    const text = XHR_TEXT.get.call(xhr);
    if (!isSubText(text)) { logEvent('xhr', url, info); return; }
    info.sub = subKindOf(text);
    logEvent('xhr', url, info);
    reportText(text, url);
    xhr.__crtrReported = true;
    if (!blankOn()) return;
    noteOnce('xhr', 'Oynatıcının altyazısı boşaltıldı (XHR): ' + pathOf(url).slice(-40));
    const blank = blankOf(text);
    overrideXhrBody(xhr, blank, blank);
  }
  // readyState 4: yanıt oynatıcıya ulaşmadan önce (boşaltma ve yazısız yayın burada)
  function onXhrReady() {
    try {
      if (this.readyState !== 4 || this.__crtrDone) return;
      this.__crtrDone = true;
      const url = this.responseURL || this.__crtrUrl || '';
      const ct = xhrContentType(this);
      const info = { st: this.status, ct: ct.split(';')[0] };
      const rtype = this.responseType;
      if (ct.includes('json') && (rtype === '' || rtype === 'text' || rtype === 'json')) onXhrJson(this, url, info);
      else onXhrText(this, url, ct, info);
    } catch (e) {}
  }
  // load: ilk aşamada görülmeyen biçimler (arraybuffer, blob) için yalnızca yakalama
  function onXhrLoad() {
    if (this.__crtrReported || this.__crtrJsonSeen) return;
    try {
      const xhr = this;
      const url = xhr.responseURL || xhr.__crtrUrl || '';
      const ct = xhrContentType(xhr);
      const subLike = isSubUrl(url) || isSubContentType(ct);
      const jsonLike = ct.includes('json') && jsonUrlLike(url);
      const textLike = ct.startsWith('text/plain') || ct.includes('octet-stream');
      if (!subLike && !jsonLike && !textLike) return;
      const handle = (text) => {
        if (isSubText(text)) reportText(text, url);
        else if (jsonLike) { try { handleJson(JSON.parse(text), url); } catch (e) {} }
      };
      const rtype = xhr.responseType;
      if (rtype === '' || rtype === 'text') handle(xhr.responseText);
      else if (rtype === 'json') { if (jsonLike && xhr.response) handleJson(xhr.response, url); }
      else if (rtype === 'arraybuffer' && xhr.response) {
        const buf = xhr.response; // büyük ikili yanıtı (video parçası) ilk baytlarına bakarak ele
        if (!subLike && (MEDIA_RE.test(url) || buf.byteLength > LIMIT.guessBytes || !looksLikeSubBytes(buf))) return;
        handle(new TextDecoder('utf-8').decode(buf));
      } else if (rtype === 'blob' && xhr.response && xhr.response.text) xhr.response.text().then(handle, () => {});
    } catch (e) {}
  }
  function hookXhr() {
    if (!XP) return;
    const origOpen = XP.open;
    const origSend = XP.send;
    const origSetHeader = XP.setRequestHeader;
    XP.setRequestHeader = function (name, value) {
      try { if (authAllowed() && /^authorization$/i.test(name)) rememberAuth(value); } catch (e) {}
      return origSetHeader.apply(this, arguments);
    };
    XP.open = function (method, url) {
      const args = Array.prototype.slice.call(arguments);
      resetXhrMarks(this); // aynı örnek yeniden kullanılabilir
      let finalUrl = url;
      try {
        const target = cleanRequestUrl(String(url), 'xhr');
        if (target) { args[1] = target; finalUrl = target; }
      } catch (e) {}
      try { this.__crtrUrl = absUrl(finalUrl); } catch (e) {}
      if (!this.__crtrRS) { this.__crtrRS = true; this.addEventListener('readystatechange', onXhrReady); }
      return origOpen.apply(this, args);
    };
    XP.send = function () {
      if (!this.__crtrLD) { this.__crtrLD = true; this.addEventListener('load', onXhrLoad); }
      return origSend.apply(this, arguments);
    };
    record.hooks.xhr = true;
  }

  // ================= Worker kancası (libass/JASSUB altyazıyı worker'a verirse) =================
  function isPlainObject(m) {
    const proto = Object.getPrototypeOf(m);
    return proto === null || (proto.constructor && proto.constructor.name === 'Object' && Object.prototype.toString.call(m) === '[object Object]');
  }
  const isBinary = (m) => m instanceof ArrayBuffer || ArrayBuffer.isView(m) || (window.Blob && m instanceof Blob);
  function scanWorkerMessage(m, depth) {
    if (m == null || depth > 3) return;
    if (typeof m === 'string') {
      if (m.length > 200 && isSubText(m)) reportText(m, null);
      else if (m.length < 3000 && isSubUrl(m)) reportUrl(m, 'worker');
      return;
    }
    if (typeof m !== 'object' || isBinary(m)) return;
    let keys;
    try { keys = Object.keys(m); } catch (e) { return; }
    if (keys.length > 60) return;
    for (const k of keys) scanWorkerMessage(m[k], depth + 1);
  }
  // Altyazı metnini/adresini boş olanla değiştirir; değişiklik yoksa aynı nesneyi döner
  function blankWorkerMessage(m, depth) {
    if (m == null || depth > 3) return m;
    if (typeof m === 'string') {
      if (m.length > 200 && isSubText(m)) { noteOnce('workerc', 'Oynatıcının altyazısı boşaltıldı (worker içerik)'); return blankOf(m); }
      if (m.length < 3000 && isSubUrl(m)) {
        noteOnce('worker', 'Oynatıcının altyazısı boşaltıldı (worker)');
        return blankUrlFor(/\.vtt/i.test(m) ? 'vtt' : 'ass') || m;
      }
      return m;
    }
    if (typeof m !== 'object' || (Array.isArray(m) && m.length > 60) || isBinary(m)) return m;
    if (!Array.isArray(m) && !isPlainObject(m)) return m;
    let changed = false;
    const copy = Array.isArray(m) ? m.slice() : Object.assign({}, m);
    for (const k of Object.keys(copy)) {
      const v = blankWorkerMessage(copy[k], depth + 1);
      if (v !== copy[k]) { copy[k] = v; changed = true; }
    }
    return changed ? copy : m;
  }
  function hookWorker() {
    if (!window.Worker) return;
    try {
      const OrigWorker = window.Worker;
      const Wrapped = function (u, o) {
        try { pushCapped(record.workers, shortUrl(String(u)) + (o && o.type ? ' (' + o.type + ')' : ''), 15); } catch (e) {}
        return new OrigWorker(u, o);
      };
      Wrapped.prototype = OrigWorker.prototype;
      Object.setPrototypeOf(Wrapped, OrigWorker);
      window.Worker = Wrapped;
      record.hooks.worker = true;
    } catch (e) {}
    const proto = window.Worker.prototype;
    if (!proto || !proto.postMessage) return;
    const origPost = proto.postMessage;
    proto.postMessage = function (msg) {
      try { scanWorkerMessage(msg, 0); } catch (e) {}
      if (blankOn()) {
        try {
          const blanked = blankWorkerMessage(msg, 0);
          if (blanked !== msg) {
            const args = Array.prototype.slice.call(arguments);
            args[0] = blanked;
            return origPost.apply(this, args);
          }
        } catch (e) {}
      }
      return origPost.apply(this, arguments);
    };
  }

  // ================= kaynak zamanlaması (başka yoldan indirilen altyazı adresleri) =================
  function watchResources() {
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (isSubFileUrl(e.name)) reportUrl(e.name, 'perf');
      }).observe({ type: 'resource', buffered: true });
    } catch (e) {}
  }

  hookFetch();
  hookXhr();
  hookWorker();
  watchResources();
})();
