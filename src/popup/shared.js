// shared.js: menü ve ayar sayfasının ortak yardımcıları (MooreUI).
// Ayar okuma/yazma, internetsiz model ayarı, biçimlendirme ve küçük DOM yardımcıları.
// Gemini anahtarı burada hiçbir yere yazılmaz; yalnızca arka plana mesajla gider.
'use strict';

(() => {
  // Görünüm ayarlarının sınırları ve döngüleri (menü ve ayar sayfası aynı değerleri kullanır)
  const LIMITS = {
    delay: [-15, 15], fontScale: [0.5, 2.5], position: [0, 60], bgOpacity: [0, 0.95],
    dualScale: [0.6, 1.0], dualOpacity: [0.4, 1.0], backdropBlur: [0, 12]
  };
  const ANCHORS = [['auto', 'Otomatik'], ['image', 'Görüntü üstü'], ['screen', 'Alt boşluk']];
  const BG_STEPS = [0, 0.35, 0.62, 0.85];
  const LOOK_KEYS = ['fontScale', 'position', 'bgOpacity', 'delay', 'color', 'font', 'anchor', 'dualScale', 'dualOpacity', 'dualColor', 'outline', 'backdropBlur', 'stylePreset', 'wordPause'];

  function byId(id) { return document.getElementById(id); }

  function setMsg(el, text, isErr) {
    if (!el) return;
    el.textContent = text || '';
    el.classList.toggle('err', !!isErr);
  }

  function bindContrastToggle(button) {
    if (!button || !document.body) return;
    const key = 'moore.ui.contrast';
    const render = (high) => {
      if (document.documentElement && document.documentElement.setAttribute) {
        document.documentElement.setAttribute('data-contrast', high ? 'high' : 'normal');
      }
      document.body.setAttribute('data-contrast', high ? 'high' : 'normal');
      button.setAttribute('aria-pressed', high ? 'true' : 'false');
      button.setAttribute('aria-label', high ? 'Yüksek kontrastı kapat' : 'Yüksek kontrastı aç');
      button.title = high ? 'Yüksek kontrastı kapat' : 'Yüksek kontrast';
    };
    let high = false;
    try { high = localStorage.getItem(key) === 'high'; } catch (e) {}
    render(high);
    button.addEventListener('click', () => {
      high = !high;
      render(high);
      try { localStorage.setItem(key, high ? 'high' : 'normal'); } catch (e) {}
    });
  }

  let toastTimer = 0;
  function toast(text, isErr) {
    const node = byId('optionsToast');
    if (!node) return;
    node.textContent = text || '';
    node.classList.toggle('error', !!isErr);
    node.classList.add('visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => node.classList.remove('visible'), 2200);
  }

  // role="switch" düğmesinin görünümü ve erişilebilirlik durumu birlikte
  function setSwitch(btn, on) {
    if (!btn) return;
    btn.classList.toggle('on', !!on);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
  }

  // Arka plana mesaj: hata ya da yanıtsızlık null döner, düğmeler takılmaz
  async function send(msg) {
    try {
      const r = await chrome.runtime.sendMessage(msg);
      return r == null ? null : r;
    } catch (e) {
      return null;
    }
  }

  // Bir sözü en çok ms bekler; süre dolunca yedek değer döner
  function withTimeout(promise, ms, fallback) {
    let timer = null;
    const late = new Promise((res) => { timer = setTimeout(() => res(fallback), ms); });
    return Promise.race([Promise.resolve(promise).catch(() => fallback), late]).finally(() => clearTimeout(timer));
  }

  function getBtnText(btn) {
    if (!btn) return '';
    const lbl = btn.querySelector && btn.querySelector('.btn-lbl');
    return lbl ? lbl.textContent : btn.textContent;
  }

  function setBtnText(btn, text) {
    if (!btn) return;
    const lbl = btn.querySelector && btn.querySelector('.btn-lbl');
    if (lbl) lbl.textContent = text;
    else btn.textContent = text;
  }

  // Düğmeyi iş sürerken kilitler ve simgeyi koruyarak geçici yazı gösterir
  async function busy(btn, label, job) {
    const old = getBtnText(btn);
    btn.disabled = true;
    if (btn.classList) btn.classList.add('is-busy');
    if (label) setBtnText(btn, label);
    try { return await job(); } finally {
      btn.disabled = false;
      if (btn.classList) btn.classList.remove('is-busy');
      if (label) setBtnText(btn, old);
    }
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const ICON_PATHS = {
    check: [['polyline', { points: '20 6 9 17 4 12' }]],
    zap: [['polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }]],
    trash: [['polyline', { points: '3 6 5 6 21 6' }], ['path', { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }], ['path', { d: 'M10 11v6' }], ['path', { d: 'M14 11v6' }]],
    refresh: [['polyline', { points: '23 4 23 10 17 10' }], ['path', { d: 'M20.49 15a9 9 0 1 1-2.12-9.36L23 10' }]],
    play: [['polygon', { points: '6 3 20 12 6 21 6 3' }]],
    key: [['path', { d: 'M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4' }]]
  };
  function svgIcon(name, size) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    const s = size || 14;
    svg.setAttribute('width', String(s));
    svg.setAttribute('height', String(s));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', 'ico');
    for (const [tag, attrs] of (ICON_PATHS[name] || [])) {
      const el = document.createElementNS(SVG_NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
      svg.appendChild(el);
    }
    return svg;
  }

  const SNAP_KEY = 'moore.ui.snap';
  const Snap = {
    load() {
      try {
        const raw = localStorage.getItem(SNAP_KEY);
        if (!raw) return null;
        const p = JSON.parse(raw);
        if (!p || !p.ts || Date.now() - p.ts > 24 * 3600 * 1000) return null;
        return p;
      } catch (e) { return null; }
    },
    save(data) {
      if (!data || typeof data !== 'object') return;
      try {
        const st = data.state;
        const safe = {
          ts: Date.now(),
          tabId: data.tabId,
          title: data.title || '',
          prefLang: data.prefLang || 'auto',
          vocabCount: data.vocabCount || 0,
          dailyOut: data.dailyOut || '',
          usage: data.usage || null,
          cache: data.cache || { count: 0, bytes: 0 },
          gem: data.gem || null,
          models: Array.isArray(data.models) ? data.models : [],
          state: st && typeof st.gen === 'number' && st.gen >= 0 ? {
            gen: st.gen, status: st.status, done: st.done, total: st.total,
            source: st.source, engine: st.engine, gstat: st.gstat || null,
            cands: st.cands || []
          } : null
        };
        localStorage.setItem(SNAP_KEY, JSON.stringify(safe));
      } catch (e) {}
    }
  };

  // ---- sayılar ----
  function round(v, digits) { const f = Math.pow(10, digits); return Math.round(Number(v) * f) / f; }
  function clamp(key, v) {
    const lim = LIMITS[key];
    const n = Number(v);
    if (!lim || !isFinite(n)) return n;
    return Math.max(lim[0], Math.min(lim[1], round(n, 2)));
  }
  function nextOf(list, cur) {
    const i = list.indexOf(cur);
    return list[(i + 1) % list.length];
  }
  function nextBg(cur) {
    const i = BG_STEPS.findIndex((x) => Math.abs(x - Number(cur)) < 0.01);
    return BG_STEPS[(i + 1) % BG_STEPS.length];
  }

  const fmt = {
    delay: (v) => { const d = Number(v) || 0; return (d > 0 ? '+' : '') + d.toFixed(1) + ' sn'; },
    pct: (v) => '%' + Math.round((Number(v) || 0) * 100),
    pos: (v) => '%' + Math.round(Number(v) || 0),
    px: (v) => Math.round(Number(v) || 0) + ' px',
    time: (sec) => {
      const s = Math.max(0, Math.floor(Number(sec) || 0));
      return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
    },
    kb: (bytes) => (Math.max(0, Number(bytes) || 0) / 1024).toFixed(1) + ' KB',
    tok: (n) => {
      const v = Math.max(0, Number(n) || 0);
      if (v >= 1000000) return (v / 1000000).toFixed(1) + 'M';
      if (v >= 1000) return Math.round(v / 1000) + 'K';
      return String(v);
    }
  };
  const anchorName = (v) => (ANCHORS.find((a) => a[0] === v) || ANCHORS[0])[1];
  const colorName = (v) => (CRTR_COLORS.find((c) => c[0] === v) || CRTR_COLORS[0])[1];
  const dualColorName = (v) => (typeof CRTR_DUAL_COLORS !== 'undefined' && (CRTR_DUAL_COLORS.find((c) => c[0] === v) || CRTR_DUAL_COLORS[0])[1]) || '';
  const fontOf = (v) => CRTR_FONTS.find((f) => f[0] === v) || CRTR_FONTS[0];

  // ---- settings: chrome.storage.local 'settings' ----
  const Settings = {
    async load() {
      try {
        const r = await chrome.storage.local.get('settings');
        return crtrMergeSettings(r && r.settings);
      } catch (e) {
        return crtrMergeSettings(null);
      }
    },
    // Başka bir sayfanın yazdığını ezmemek için önce taze okur, sonra yamar
    async save(patch) {
      const next = Object.assign(await Settings.load(), patch || {});
      await chrome.storage.local.set({ settings: next });
      return next;
    },
    onChange(cb) {
      try {
        chrome.storage.onChanged.addListener((changes, area) => {
          if (area === 'local' && changes.settings && changes.settings.newValue) cb(crtrMergeSettings(changes.settings.newValue));
        });
      } catch (e) {}
    },
    lookDefaults() {
      const out = {};
      LOOK_KEYS.forEach((k) => { out[k] = CRTR_DEFAULTS[k]; });
      return out;
    }
  };

  // ---- internetsiz model ayarı: chrome.storage.local 'off' ----
  const OFF_DEFAULT = { mode: 'off', ready: false, verified: false, lowPower: true };
  const OFF_MODES = [
    ['off', 'Kapalı', 'Her zaman Google Çeviri (anahtar varsa Gemini) kullanılır.'],
    ['backup', 'Yedek', 'Google Çeviri yanıt vermezse cihaz içi model devreye girer.'],
    ['main', 'Ana motor', 'Google yerine cihaz içi model çevirir (Gemini anahtarı varsa önce Gemini).']
  ];
  const Off = {
    MODES: OFF_MODES,
    async raw() {
      try { const r = await chrome.storage.local.get('off'); return (r && r.off) || {}; } catch (e) { return {}; }
    },
    async load() { return Object.assign({}, OFF_DEFAULT, await Off.raw()); },
    // Model sayfasının yazdığı alanları (variant, remap…) koruyarak yamar
    async save(patch) {
      const next = Object.assign(await Off.raw(), patch || {});
      await chrome.storage.local.set({ off: next });
      return Object.assign({}, OFF_DEFAULT, next);
    },
    modeName: (m) => (OFF_MODES.find((x) => x[0] === m) || OFF_MODES[0])[1],
    modeHelp: (m) => (OFF_MODES.find((x) => x[0] === m) || OFF_MODES[0])[2],
    usable: (o) => !!(o && o.ready && o.verified),
    modelLine(o) {
      if (Off.usable(o)) return 'Model indirilmiş ve doğrulanmış ✓';
      if (o && o.ready) return 'Model doğrulanmadı: model sayfasında sınayın. O zamana kadar kullanılmaz.';
      return 'Model indirilmedi (yaklaşık 530 MB, bir kez).';
    }
  };

  // ---- Gemini durumu: yalnızca GEMINFO alanları okunur, anahtarın kendisi hiç ----
  function gemState(gem, dailyOut) {
    const g = gem || {};
    if (!g.has) return { tone: '', badge: 'Google Çeviri', text: 'Anahtar kayıtlı değil. Şu an Google Çeviri kullanılıyor.' };
    if (g.paused) {
      const pool = g.keyCount > 1 ? ' (' + g.keyCount + ' anahtar hazır)' : '';
      return { tone: 'warn', badge: 'Duraklatıldı', text: 'Gemini duraklatıldı — şimdilik Google Çeviri kullanılıyor.' + pool };
    }
    if (g.bad) {
      return { tone: 'warn', badge: 'Anahtar sorunlu', text: 'Kayıtlı anahtarı Gemini kabul etmedi; Google Çeviri kullanılıyor. Yeni anahtar ekleyin ya da bağlantıyı deneyin.' };
    }
    const dOut = dailyOut || g.dailyOut || '';
    if (dOut && !g.model) {
      return { tone: 'warn', badge: 'Kota doldu', text: 'Bugünkü ücretsiz Gemini kotası tüm anahtarlarda doldu; gece yarısına (Pasifik saati) kadar Google Çeviri kullanılıyor.' };
    }
    const pool = g.keyCount > 1
      ? ' [' + (g.healthyKeys || 0) + '/' + g.keyCount + ' anahtar, aktif: ' + (g.keyLabel || g.keyMask || '?') + ']'
      : (g.keyLabel ? ' [' + g.keyLabel + ']' : '');
    const cool = g.coolingSec > 0 ? ' · Soğuma ' + g.coolingSec + 's (geçici olarak Google yedeği kullanılıyor).' : '';
    const quota = dOut ? ' ' + dOut + ' için bugünkü kota doldu, yedek kullanılıyor.' : '';
    const badge = g.coolingSec > 0 ? 'Soğuma ' + g.coolingSec + 's' : 'Gemini açık';
    const tone = g.coolingSec > 0 ? 'warn' : 'ok';
    return { tone, badge, text: 'Gemini açık: ' + (g.model || '?') + ' (' + (g.n || 0) + ' model)' + pool + '.' + cool + quota };
  }

  // Bölüm sekmesi üstündeki canlı motor özet çubuğu (yalnızca GEMINFO alanları; anahtarın kendisi hiç yok)
  function episodeSummary(gem, dailyOut, state) {
    const g = gem || {};
    const st = state || {};
    const dOut = g.dailyOut || dailyOut || '';
    const coolRaw = Number(g.coolingSec);
    const cool = Number.isFinite(coolRaw) ? Math.max(0, Math.floor(coolRaw)) : 0;
    const totalRaw = Number(g.keyCount);
    const total = Number.isFinite(totalRaw) ? Math.max(0, Math.floor(totalRaw)) : 0;
    const healthyRaw = Number(g.healthyKeys);
    const healthy = Math.min(total, Number.isFinite(healthyRaw) ? Math.max(0, Math.floor(healthyRaw)) : 0);
    const pool = total > 0 ? healthy + '/' + total : '';
    const keyTag = g.keyLabel || g.keyMask || '';
    const isOffline = !g.has && String(st.engine || '') === 'off';

    if (!g.has) {
      return {
        tone: '',
        badge: isOffline ? 'İnternetsiz' : 'Google',
        title: isOffline ? 'İnternetsiz (OPUS-MT)' : 'Google Çeviri',
        meta: 'Gemini anahtarı eklemek için dokun',
        coolingSec: 0,
        pool: '',
        ariaLabel: (isOffline ? 'İnternetsiz çeviri etkin.' : 'Google Çeviri etkin.') + ' Motor ayarlarını aç.'
      };
    }
    const keyPart = [keyTag, pool ? pool + ' sağlıklı' : ''].filter(Boolean).join(' · ') || 'Gemini';
    if (g.paused) {
      return {
        tone: 'warn',
        badge: 'Duraklatıldı',
        title: keyPart,
        meta: 'Google Çeviri yedeği',
        coolingSec: 0,
        pool,
        ariaLabel: keyPart + '. Gemini duraklatıldı, Google Çeviri kullanılıyor. Motor ayarlarını aç.'
      };
    }
    if (g.bad) {
      return {
        tone: 'bad',
        badge: 'Anahtar sorunlu',
        title: keyPart,
        meta: 'Google Çeviri yedeği',
        coolingSec: 0,
        pool,
        ariaLabel: keyPart + '. Anahtar sorunlu, Google Çeviri kullanılıyor. Motor ayarlarını aç.'
      };
    }
    if (dOut && !g.model) {
      return {
        tone: 'warn',
        badge: 'Kota doldu',
        title: keyPart,
        meta: dOut + ' · Google yedeği',
        coolingSec: 0,
        pool,
        ariaLabel: keyPart + '. Günlük kota doldu, Google Çeviri kullanılıyor. Motor ayarlarını aç.'
      };
    }
    if (!g.model) {
      return {
        tone: 'warn',
        badge: 'Model yok',
        title: keyPart,
        meta: 'Google Çeviri yedeği',
        coolingSec: 0,
        pool,
        ariaLabel: keyPart + '. Kullanılabilir model yok, Google Çeviri kullanılıyor. Motor ayarlarını aç.'
      };
    }
    const model = g.model;
    if (cool > 0) {
      return {
        tone: 'warn',
        badge: 'Soğuma ' + cool + 's',
        title: keyPart,
        meta: model + ' · Google yedeği',
        coolingSec: cool,
        pool,
        ariaLabel: keyPart + '. ' + model + ', soğuma ' + cool + ' saniye, geçici Google yedeği. Motor ayarlarını aç.'
      };
    }
    const metaParts = [model];
    if (dOut) metaParts.push('yedek');
    return {
      tone: 'ok',
      badge: g.quotaSaver ? 'Kota koruma' : 'Hazır',
      title: keyPart,
      meta: metaParts.join(' · '),
      coolingSec: 0,
      pool,
      ariaLabel: keyPart + '. Model ' + model + (g.quotaSaver ? ', kota koruma modu açık' : '') + (dOut ? ', yedek model etkin' : '') + '. Motor ayarlarını aç.'
    };
  }

  // Çoklu anahtar listesini verilen kutuya güvenli DOM düğümleriyle çizer
  function renderKeyList(box, gem, handlers) {
    if (!box) return;
    box.textContent = '';
    const keys = gem && Array.isArray(gem.keys) ? gem.keys : [];
    if (!keys.length) { box.hidden = true; return; }
    box.hidden = false;
    const h = handlers || {};
    for (const k of keys) {
      const row = document.createElement('div');
      row.className = 'key-item' + (k.id === gem.keyId ? ' active' : '');
      const meta = document.createElement('div');
      meta.className = 'key-meta';
      const title = document.createElement('div');
      title.className = 'key-name';
      title.textContent = (k.label || 'Anahtar') + ' ';
      const pill = document.createElement('span');
      let pTxt = 'Hazır', pCls = '';
      if (k.bad) { pTxt = 'Sorunlu'; pCls = 'warn'; }
      else if (k.dailyOut) { pTxt = 'Kota dolu'; pCls = 'warn'; }
      else if (k.cooling) { pTxt = 'Soğuma'; pCls = 'warn'; }
      else if (k.id === gem.keyId) { pTxt = 'Aktif'; pCls = 'ok'; }
      pill.className = 'pill' + (pCls ? ' ' + pCls : '');
      pill.textContent = pTxt;
      title.appendChild(pill);
      const sub = document.createElement('div');
      sub.className = 'key-sub';
      const base = (k.mask || '••••') + ' · ' + (k.n || 0) + ' model';
      const seconds = Number(k.coolingSec) || 0;
      sub.textContent = base + (seconds > 0 ? ' · Soğuma ' + seconds + 's' : '');
      if (seconds > 0) {
        sub.dataset.baseText = base;
        sub.dataset.cooldownUntil = String(Date.now() + seconds * 1000);
      }
      meta.append(title, sub);

      const acts = document.createElement('div');
      acts.className = 'key-acts';
      if (k.id !== gem.keyId && !k.bad && h.onSelect) {
        const bUse = document.createElement('button');
        bUse.type = 'button';
        bUse.className = 'small icon-btn';
        bUse.title = 'Etkin anahtar yap';
        const lbl = document.createElement('span');
        lbl.className = 'btn-lbl';
        lbl.textContent = 'Kullan';
        bUse.append(svgIcon('check', 13), lbl);
        bUse.addEventListener('click', () => h.onSelect(k.id, k.label));
        acts.appendChild(bUse);
      }
      if (h.onTest) {
        const bTest = document.createElement('button');
        bTest.type = 'button';
        bTest.className = 'small icon-btn';
        bTest.title = 'Bağlantıyı sına';
        const lbl = document.createElement('span');
        lbl.className = 'btn-lbl';
        lbl.textContent = 'Dene';
        bTest.append(svgIcon('zap', 13), lbl);
        bTest.addEventListener('click', () => h.onTest(k.id, k.label, bTest));
        acts.appendChild(bTest);
      }
      if (h.onRemove) {
        const bDel = document.createElement('button');
        bDel.type = 'button';
        bDel.className = 'small danger icon-btn';
        bDel.title = 'Anahtarı sil';
        bDel.setAttribute('aria-label', (k.label || 'Anahtarı') + ' sil');
        bDel.append(svgIcon('trash', 13));
        bDel.addEventListener('click', () => h.onRemove(k.id, k.label));
        acts.appendChild(bDel);
      }
      row.append(meta, acts);
      box.appendChild(row);
    }
  }

  // ---- günlük kota göstergesi: arka plandaki usageSummary özetinden cümle ----
  // Sayaç Pasifik saatiyle gece yarısı sıfırlanır; bu an cihazın saatine çevrilir (Türkiye'de 10.00 ya da 11.00)
  function usageResetClock(now) {
    const t0 = (now || new Date()).getTime();
    const day = (t) => {
      try { return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t)); } catch (e) { return ''; }
    };
    const d0 = day(t0);
    if (!d0) return '';
    for (let m = 15; m <= 25 * 60; m += 15) {
      if (day(t0 + m * 60000) !== d0) {
        // 15 dakikalık adımdan tam dakikaya in
        let t = t0 + (m - 15) * 60000;
        while (day(t) === d0) t += 60000;
        const dt = new Date(t);
        return String(dt.getHours()).padStart(2, '0') + '.' + String(dt.getMinutes()).padStart(2, '0');
      }
    }
    return '';
  }

  function usageText(u, now) {
    if (!u || !u.model) return '';
    const parts = [];
    const totalTok = (u.inTok || 0) + (u.outTok || 0) + (u.thinkTok || 0);
    const tokStr = totalTok > 0
      ? ' (~' + fmt.tok(totalTok) + ' token' + (u.thinkTok ? ', ' + fmt.tok(u.thinkTok) + ' düşünme' : '') + ')'
      : '';
    if (u.full) parts.push(u.model + ' için bugünkü ücretsiz kota doldu.' + tokStr);
    else if (!u.n) parts.push('Bugün ' + u.model + ' ile henüz istek gitmedi.');
    else parts.push('Bugün ' + u.model + ' ile ' + u.n + ' istek gitti' + tokStr + (u.limit ? ', günlük sınır ' + u.limit + '.' : '.'));
    if (u.perEp) {
      parts.push('Bir bölüm ortalama ' + u.perEp + ' istek tutuyor' + (!u.full && u.epsLeft != null ? ', kalan kota yaklaşık ' + u.epsLeft + ' bölüme yeter.' : '.'));
    }
    if (!u.limit && !u.full && u.n) parts.push('Günlük sınır, kota ilk dolduğunda öğrenilir.');
    for (const o of u.others || []) parts.push(o.model + ': ' + o.n + ' istek' + (o.full ? ' (kota dolu).' : '.'));
    const clk = usageResetClock(now);
    if (clk) parts.push('Sayaç her gün saat ' + clk + ' olunca sıfırlanır.');
    return parts.join(' ');
  }

  // "Bağlantıyı dene" yanıtını cümleye çevirir; typed: kutuda anahtar var mıydı
  function gemTestText(r, typed) {
    if (!r) return { err: true, text: 'Eklentiye ulaşılamadı.' };
    if (!r.ok) return { err: true, text: 'Olmadı: ' + (r.error || 'bilinmeyen hata') };
    const which = r.label ? r.label + (r.saved ? ' (kayıtlı)' : '') : (typed && !r.saved ? 'Kutudaki anahtar (henüz kaydedilmedi)' : 'Kayıtlı anahtar');
    if (r.quota) return { err: false, text: which + ' geçerli, ama ' + r.model + ' için bugünkü ücretsiz kota dolu. Yarın yeniden çalışır.' };
    const secs = ((Number(r.ms) || 0) / 1000).toFixed(1);
    return { err: false, text: which + ' çalışıyor: ' + r.model + ', ' + secs + ' sn. Deneme: "Why?!" → "' + (r.sample || '?') + '"' };
  }

  // ---- dosya indirme ----
  function download(text, filename, mime) {
    const url = URL.createObjectURL(new Blob([text], { type: mime }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) {} }, 5000);
  }

  function version() {
    try { return 'v' + chrome.runtime.getManifest().version; } catch (e) { return ''; }
  }

  async function copyText(text, fallbackArea) {
    try { await navigator.clipboard.writeText(text); return true; } catch (e) {}
    if (!fallbackArea) return false;
    try { fallbackArea.focus(); fallbackArea.select(); return document.execCommand('copy'); } catch (e) { return false; }
  }

  globalThis.MooreUI = {
    LIMITS, ANCHORS, BG_STEPS, byId, setMsg, setSwitch, send, withTimeout, getBtnText, setBtnText, busy, svgIcon,
    bindContrastToggle, toast, Snap, clamp, nextOf, nextBg,
    fmt, anchorName, colorName, dualColorName, fontOf, Settings, Off, gemState, episodeSummary, renderKeyList, usageText, usageResetClock, gemTestText, download, version, copyText
  };
})();
