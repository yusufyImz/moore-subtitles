// net.js: güvenli indirme. Sayfadan gelen adresler güvenilmezdir:
// yalnızca herkese açık http(s) adreslerine gidilir, çerez yalnızca Crunchyroll alanlarına.
'use strict';

const MAX_SUB_TEXT = 8 * 1024 * 1024;
const MAX_SUB_UNIQ = 5000;
const MAX_CANDS = 40;
const FETCH_TIMEOUT_MS = 20000;
const VIA_TAB_EXTRA_MS = 2000;

const LOCAL_SUFFIX_RE = /\.(?:localhost|local|internal|lan|home|corp)$/;
const COOKIE_HOST_RE = /(^|\.)(?:crunchyroll\.com|vrv\.co)$/;

function isPrivateIPv4(h) {
  const [a, b] = h.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) ||
    (a === 198 && (b === 18 || b === 19)); // 198.18.0.0/15 (ölçüm ağı)
}

// URL ayrıştırıcısı IPv6'yı sıkıştırılmış küçük harfle verir (::127.0.0.1 → ::7f00:1)
function isPrivateIPv6(h) {
  return h === '::' || h === '::1' ||
    /^f[cd]/.test(h) ||                          // fc00::/7 yerel
    /^fe[89a-f]/.test(h) ||                      // fe80::/10 bağlantı yerel, fec0::/10 eski site yerel
    h.startsWith('::ffff:') ||                   // IPv4 eşlemeli
    /^::[0-9a-f]{1,4}(?::[0-9a-f]{1,4})?$/.test(h) || // IPv4 uyumlu ::a.b.c.d (::/96)
    /^64:ff9b:/.test(h);                         // NAT64 (64:ff9b::/96, 64:ff9b:1::/48)
}

function isBlockedHost(h) {
  if (!h || h === 'localhost' || LOCAL_SUFFIX_RE.test(h)) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h)) return isPrivateIPv4(h);
  if (h.includes(':')) return isPrivateIPv6(h);
  return !h.includes('.'); // tek parçalı ad (ör. "router")
}

// Herkese açık bir http(s) adresiyse URL nesnesi, değilse null
function safeSubUrl(u) {
  let x;
  try { x = new URL(String(u || '')); } catch (e) { return null; }
  if (x.protocol !== 'https:' && x.protocol !== 'http:') return null;
  if (x.username || x.password) return null;
  if (x.port && x.port !== '443' && x.port !== '80') return null;
  // "localhost." ve "router." gibi sondaki nokta aynı adı gösterir
  const host = x.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
  return isBlockedHost(host) ? null : x;
}

function cookieHostOk(x) {
  return COOKIE_HOST_RE.test(x.hostname.toLowerCase());
}

// Zaman aşımlı fetch (testler bu adı yeniden atayabilir)
async function timedFetch(url, opts, ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms || FETCH_TIMEOUT_MS);
  try {
    return await fetch(url, Object.assign({}, opts || {}, { signal: ac.signal }));
  } finally {
    clearTimeout(t);
  }
}

// Önce doğrudan; izin dışı sunucudaysa videoyu oynatan Crunchyroll sayfası üzerinden
async function fetchText(url, tabId) {
  const text = await fetchTextDirect(url);
  if (text != null || tabId == null) return text;
  return fetchTextViaTab(tabId, url);
}

async function fetchTextDirect(url) {
  const x = safeSubUrl(url);
  if (!x) return null;
  const creds = cookieHostOk(x) ? ['omit', 'include'] : ['omit'];
  for (const cred of creds) {
    const res = await tryFetchSub(x, cred, cred === creds[creds.length - 1]);
    if (res.done) return res.text;
  }
  return null;
}

// Yönlendirme yanıtı: Crunchyroll dışı sunucularda izlenmez (hedefi önceden denetlenemez)
function isRedirectReply(r) {
  return r.type === 'opaqueredirect' || (r.status >= 300 && r.status < 400);
}

// done: sonuç kesin (metin ya da null); done false: çerezle yeniden denenebilir
async function tryFetchSub(x, cred, last) {
  const follow = cookieHostOk(x);
  try {
    const r = await timedFetch(x.href, { credentials: cred, redirect: follow ? 'follow' : 'manual' });
    if (!follow && isRedirectReply(r)) return { done: true, text: null };
    if (r.url && !safeSubUrl(r.url)) return { done: true, text: null }; // özel adrese yönlendirme
    if (r.ok) return { done: true, text: await readSubBody(r) };
    return { done: r.status !== 401 && r.status !== 403, text: null };
  } catch (e) {
    if (last) console.warn(LOG_PREFIX, 'indirme', x.host, e && e.name);
    return { done: false, text: null };
  }
}

async function readSubBody(r) {
  const len = parseInt(r.headers.get('content-length') || '0', 10);
  if (len > MAX_SUB_TEXT) return null;
  const text = await r.text();
  return text.length > MAX_SUB_TEXT ? null : text;
}

async function fetchTextViaTab(tabId, url) {
  const x = safeSubUrl(url);
  if (!x || x.protocol !== 'https:') return null;
  try {
    const r = await Promise.race([
      chrome.tabs.sendMessage(tabId, { cmd: 'ctl', action: 'fetchSub', url: x.href }),
      new Promise((res) => setTimeout(() => res(null), FETCH_TIMEOUT_MS + VIA_TAB_EXTRA_MS))
    ]);
    const text = r && r.ok && typeof r.text === 'string' ? r.text : null;
    if (!text || text.length > MAX_SUB_TEXT) return null;
    log(tabId, 'Altyazı Crunchyroll sayfası üzerinden indirildi (' + x.host + ')');
    return text;
  } catch (e) { return null; }
}

// Sayfadan gelen aday listesini süzer: güvenli adres, dil var, en fazla MAX_CANDS
function cleanCands(arr) {
  return (Array.isArray(arr) ? arr : [])
    .filter((x) => x && typeof x.url === 'string' && x.url && x.lang && x.lang !== 'none' && safeSubUrl(x.url))
    .slice(0, MAX_CANDS)
    .map((x) => ({ url: x.url, lang: String(x.lang).slice(0, 16), kind: x.kind ? String(x.kind).slice(0, 16) : '' }));
}

// Günlük için kısa adres
function shortUrl(u) {
  try {
    const x = new URL(u);
    return x.hostname.split('.').slice(-2).join('.') + '…' + x.pathname.slice(-28);
  } catch (e) {
    return String(u).slice(-40);
  }
}

function candPath(u) {
  try {
    return new URL(u).pathname;
  } catch (e) {
    return String(u || '').split('#')[0].split('?')[0];
  }
}
