// popup-qa.js: satır denetçisi. Olası sorunlu satırları listeler; düzelt, yeniden çevir, oynat.
'use strict';

(() => {
  const UI = MooreUI;
  const P = MoorePopup;
  const $ = UI.byId;
  const MAX_ROWS = 35;
  const EN_HINT = /\b(?:the|what|this|that|you|are|don't|didn't|won't|would|could|should|never|always|because|please)\b/i;
  let open = false;
  let mode = 'issues';
  let state = null;

  // Satırda göze batan bir sorun varsa kısa adını döner
  function issueOf(src, tr) {
    const s = String(src || '').trim();
    const t = String(tr || '').trim();
    if (!t) return 'Eksik';
    if (/context_before|context_after|\{"i"\s*:/.test(t)) return 'Sızıntı';
    if (/[​-‍﻿]/.test(t)) return 'Gizli karakter';
    const words = s.split(/\s+/).filter((w) => /[a-zA-Z]{2,}/.test(w));
    if (words.length >= 3 && t.toLowerCase() === s.toLowerCase()) return 'Çevrilmedi';
    if (t.length >= 14 && !/[çğıöşüÇĞİÖŞÜ]/.test(t) && EN_HINT.test(t)) return 'İngilizce kalmış olabilir';
    if (s.length >= 6 && t.length > Math.max(100, s.length * 2.4)) return 'Çok uzun';
    return '';
  }

  // Her cümlenin ekranda ilk göründüğü saniye
  function firstTimes(st) {
    const times = new Array(st.uniq.length).fill(0);
    const seen = new Set();
    for (const c of st.cues || []) {
      if (seen.has(c[2])) continue;
      seen.add(c[2]);
      times[c[2]] = c[0];
    }
    return times;
  }

  let cachedRows = null;
  let cachedRowsKey = '';
  let idleScanT = 0;

  function trSigOf(tr) {
    if (!Array.isArray(tr)) return '0';
    let h = 2166136261;
    for (let i = 0; i < tr.length; i++) {
      const s = tr[i];
      if (!s) continue;
      h = Math.imul(h ^ i, 16777619);
      h = Math.imul(h ^ s.length, 16777619);
      h = Math.imul(h ^ s.charCodeAt(0), 16777619);
      h = Math.imul(h ^ s.charCodeAt(s.length - 1), 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function rows(st) {
    const key = st.gen + ':' + (st.done || 0) + ':' + (st.status || '') + ':' + (st.uniq ? st.uniq.length : 0) + ':' + trSigOf(st.tr);
    if (cachedRows && cachedRowsKey === key) return cachedRows;
    const times = firstTimes(st);
    const order = st.uniq.map((_, i) => i).sort((a, b) => times[a] - times[b]);
    cachedRows = order.map((u) => ({
      u, time: times[u], src: st.uniq[u] || '', tr: (st.tr && st.tr[u]) || '', tag: issueOf(st.uniq[u], st.tr && st.tr[u])
    }));
    cachedRowsKey = key;
    return cachedRows;
  }

  function matches(row, q) {
    if (mode === 'issues' && !row.tag) return false;
    if (mode === 'missing' && row.tr) return false;
    return !q || row.src.toLowerCase().includes(q) || row.tr.toLowerCase().includes(q);
  }

  function button(label, cls, iconName, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    if (iconName) b.appendChild(UI.svgIcon(iconName, 12));
    const sp = document.createElement('span');
    sp.className = 'btn-lbl';
    sp.textContent = label;
    b.appendChild(sp);
    b.addEventListener('click', onClick);
    return b;
  }

  function itemOf(row) {
    const wrap = document.createElement('div');
    wrap.className = 'qa-item';
    const rowGen = state.gen;
    const meta = document.createElement('div');
    meta.className = 'qa-meta';
    const extra = [state.speakers && state.speakers[row.u], state.italics && state.italics[row.u] ? 'İtalik' : '', row.tag ? '[' + row.tag + ']' : ''];
    meta.textContent = ['#' + (row.u + 1), UI.fmt.time(row.time)].concat(extra.filter(Boolean)).join(' • ');
    const src = document.createElement('div');
    src.className = 'qa-src';
    src.textContent = row.src;
    // Salt okunur: elle düzeltme özelliği yok (kullanıcı kararı); satır yalnızca yeniden çevrilebilir
    const tr = document.createElement('div');
    tr.className = 'qa-tr';
    tr.textContent = row.tr;
    tr.setAttribute('aria-label', '#' + (row.u + 1) + ' Türkçe');
    const acts = document.createElement('div');
    acts.className = 'row';
    acts.append(
      button('Düzenle', 'small', null, (e) => edit(row, tr, acts, e.currentTarget, rowGen)),
      button('Yeniden çevir', 'small', 'refresh', (e) => retranslate(row, tr, e.currentTarget, rowGen)),
      button('Oynat', 'small', 'play', () => P.toTab({ cmd: 'jumpCue', time: row.time }))
    );
    wrap.append(meta, src, tr, acts);
    return wrap;
  }

  function edit(row, tr, acts, btn, rowGen) {
    const area = document.createElement('textarea');
    area.className = 'qa-edit';
    area.maxLength = 500;
    area.rows = 2;
    area.value = row.tr;
    area.setAttribute('aria-label', '#' + (row.u + 1) + ' Türkçe düzeltmesi');
    tr.replaceWith(area);
    acts.textContent = '';
    const save = button('Kaydet', 'small primary', null, () => {});
    const cancel = button('Vazgeç', 'small', null, () => {});
    save.addEventListener('click', () => UI.busy(save, 'Kaydediliyor…', async () => {
      const r = await P.ask('editCue', { uIdx: row.u, gen: rowGen, tr: area.value });
      if (r && r.ok) {
        cachedRowsKey = '';
        UI.setMsg($('qaMsg'), '#' + (row.u + 1) + ' düzeltildi ve önbelleğe kaydedildi ✓', false);
        await P.refresh();
      } else {
        UI.setMsg($('qaMsg'), (r && r.error) || 'Düzeltme kaydedilemedi.', true);
      }
    }));
    cancel.addEventListener('click', render);
    acts.append(save, cancel);
    area.focus();
  }

  function retranslate(row, tr, btn, rowGen) {
    return UI.busy(btn, 'Çevriliyor…', async () => {
      const r = await P.ask('retranslateCue', { uIdx: row.u, gen: rowGen });
      if (r && r.ok) {
        tr.textContent = r.tr || '';
        cachedRowsKey = '';
        UI.setMsg($('qaMsg'), '#' + (row.u + 1) + ' yeniden çevrildi ✓', false);
        await P.refresh();
      } else {
        UI.setMsg($('qaMsg'), (r && r.error) || 'Yeniden çevrilemedi.', true);
      }
    });
  }

  function paintQaContent(st) {
    const all = rows(st);
    const issues = all.filter((r) => r.tag).length;
    $('qaSummary').textContent = issues
      ? issues + ' olası sorunlu satır (toplam ' + all.length + ' cümle)'
      : 'Bütün ' + all.length + ' satır temiz görünüyor ✓';
    UI.setBtnText($('btnQaToggle'), open ? 'Denetçiyi gizle' : 'Denetçiyi aç' + (issues ? ' (' + issues + ')' : ''));
    $('btnQaToggle').setAttribute('aria-expanded', open ? 'true' : 'false');
    $('qaWrap').hidden = !open;
    document.querySelectorAll('#qaFilters [data-mode]').forEach((b) => {
      b.classList.toggle('on', b.dataset.mode === mode);
      b.setAttribute('aria-pressed', b.dataset.mode === mode ? 'true' : 'false');
    });
    if (!open) return;
    const q = $('qaSearch').value.trim().toLowerCase();
    const list = $('qaList');
    list.textContent = '';
    const shown = all.filter((r) => matches(r, q)).slice(0, MAX_ROWS);
    if (!shown.length) {
      const empty = document.createElement('div');
      empty.className = 'hint';
      empty.textContent = 'Bu filtreye uyan satır yok.';
      list.appendChild(empty);
      return;
    }
    const frag = document.createDocumentFragment();
    shown.forEach((r) => frag.appendChild(itemOf(r)));
    list.appendChild(frag);
  }

  function render() {
    const st = state;
    const card = $('qaCard');
    if (!P.hasEpisode(st) || !Array.isArray(st.uniq) || !st.uniq.length) { card.hidden = true; return; }
    card.hidden = false;
    if (!open) {
      if (!$('qaSummary').textContent) $('qaSummary').textContent = st.uniq.length + ' cümle taranıyor…';
      clearTimeout(idleScanT);
      idleScanT = setTimeout(() => { if (state === st) paintQaContent(st); }, 25);
      return;
    }
    paintQaContent(st);
  }

  $('btnQaToggle').addEventListener('click', () => { open = !open; render(); });
  document.querySelectorAll('#qaFilters [data-mode]').forEach((b) => b.addEventListener('click', () => { mode = b.dataset.mode; render(); }));
  $('qaSearch').addEventListener('input', render);

  // Yazı yazılırken listeyi yeniden çizme (düzenleme kaybolmasın)
  P.register({
    render(data) {
      state = data.state;
      const typing = document.activeElement && document.activeElement.classList.contains('qa-edit');
      if (!typing) render();
    }
  });
})();
