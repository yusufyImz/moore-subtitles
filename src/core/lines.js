// lines.js: çeviriden önce ayrılıp sonra geri birleştirilen satır biçimleri:
// iki konuşmacılı satırlar, "İsim: cümle" etiketleri ve kekeleme ("Y-you").
(function (root) {
  'use strict';

  // ---------------- İki konuşmacı ("- A\n- B") ----------------
  // Google satır sonunu yutuyor ("- O kimdi?- Önemli mi?"); konuşmacılar ayrı tutulur.

  const DUAL_LINE_RE = /^\s*[-–—]\s*\S/;

  function splitDualLines(t) {
    const lines = String(t || '').split('\n').map((x) => x.trim()).filter(Boolean);
    if (lines.length < 2 || !lines.every((x) => DUAL_LINE_RE.test(x))) return null;
    return lines.map((x) => {
      const m = /^([-–—])\s*(.*)$/.exec(x);
      return { dash: m[1], body: m[2] };
    });
  }

  // Çeviriyi konuşmacı sayısı kadar satıra yeniden böler; bölünemezse null
  function reflowDualLines(tr, parts) {
    const t = String(tr || '').trim();
    if (!t) return null;
    if (t.split('\n').length === parts.length) return t;
    const segs = t.replace(/^\s*[-–—]\s*/, '').split(/(?<=[.!?…"»])\s*[-–—]\s*(?=\S)/);
    if (segs.length !== parts.length) return null;
    return segs.map((x, k) => parts[k].dash + ' ' + x.trim()).join('\n');
  }

  // ---------------- Konuşmacı etiketi ("Riku: Can you help me?") ----------------
  // Google etiketi cümleye karıştırıyor ("Riku: Can bu konuda..."); yalnızca cümle gönderilir.

  const SPEAKER_LABEL_RE = /^((?:\p{Lu}[\p{L}'’.-]{1,20})(?: \p{Lu}[\p{L}'’.-]{1,20})?(?:-(?:san|kun|chan|sama|senpai|sensei|dono))?):\s+(?=\S)([\s\S]+)$/u;
  // "Note: ...", "Episode: ..." gibi başlıklar konuşmacı değildir
  const NOT_SPEAKER_RE = /^(?:Note|Warning|Chapter|Episode|Day|Next|Part|Step|Rule|Level|Room|Floor|Version|Score|Speed|Re|Fwd|Subject|To|From|Remember|Listen|Look|Wait|Time|Location|Place|Date|Answer|Question|Hint|Reminder|Result|Results|Status|Mission|Objective|Goal|Target|Name|Age|Rank|Class|Type|Title|Notice|Update|Translation|Lyrics)$/i;

  function splitSpeakerLabel(t) {
    const m = SPEAKER_LABEL_RE.exec(String(t || ''));
    if (!m || NOT_SPEAKER_RE.test(m[1])) return null;
    return { label: m[1], body: m[2] };
  }

  // ---------------- Kekeleme ("Y-you saw that?!") ----------------
  // Google kekelemeyi yutuyor ya da yanlış harfle yazıyor ("H-kimse"). Gönderilmeden çıkarılır,
  // Türkçe çevirinin ilk kelimesine geri eklenir ("S-sen").

  const STUTTER_RE = /^(\s*[-–—]?\s*)([A-Za-z])-(?=\2)/i;
  const REPEAT_RE = /^([A-Za-z])-(?=\1)/i;

  function splitStutter(t) {
    const s = String(t || '');
    if (s.includes('\n')) return null;
    const m = STUTTER_RE.exec(s);
    if (!m) return null;
    let rest = s.slice(m[0].length);
    while (REPEAT_RE.test(rest)) rest = rest.slice(2); // "T-T-Takumi"
    return { body: m[1] + rest.charAt(0).toUpperCase() + rest.slice(1) };
  }

  function addStutterTr(tr) {
    // Google kendi kekelemesini koyduysa önce onu çıkar ("H-kimse" → "kimse")
    const t = String(tr).replace(/^(\P{L}*)\p{L}{1,2}-(?=\p{L})/u, '$1');
    return t.replace(/^(\P{L}*)(\p{L})/u, (m, pre, ch) => pre + ch.toLocaleUpperCase('tr') + '-' + ch.toLocaleLowerCase('tr'));
  }

  const api = { DUAL_LINE_RE, splitDualLines, reflowDualLines, SPEAKER_LABEL_RE, splitSpeakerLabel, STUTTER_RE, splitStutter, addStutterTr };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
