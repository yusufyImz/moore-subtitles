// subtitles.js: ASS/SRT/WebVTT ayrıştırma, cümle birleştirme, SRT dışa aktarma ve küçük metin yardımcıları.
// Chrome API'si kullanmaz. Klasik betik olarak yüklenince adlar genel kapsama ve
// globalThis.CRSubtitleParser'a, Node'da module.exports'a konur.
(function (root) {
  'use strict';

  // ---------------- Ortak metin yardımcıları ----------------

  const ENTITY_CHARS = { apos: "'", quot: '"', lt: '<', gt: '>', nbsp: ' ', amp: '&', '#x27': "'", '#160': ' ' };

  // HTML varlıklarını tek geçişte çözer (&amp;lt; → &lt;, iki kez çözülmez)
  function decodeEntities(t) {
    const s = t == null ? '' : String(t);
    return s.replace(/&(#\d+|#x27|apos|quot|lt|gt|nbsp|amp);/gi, (all, name) => {
      const key = name.toLowerCase();
      if (key in ENTITY_CHARS) return ENTITY_CHARS[key];
      const code = Number(key.slice(1));
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
  }

  // Satırdaki fazla boşlukları teke indirir, boş satırları atar
  function tidyLines(lines) {
    return lines.map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  // Oranın en az %60'ı italikse satır italik sayılır
  const ITALIC_SHARE = 0.6;
  function mostlyItalic(italChars, totalChars) {
    return totalChars > 0 && italChars / totalChars >= ITALIC_SHARE;
  }
  function visibleLength(s) {
    return s.replace(/\s+/g, '').length;
  }

  // ---------------- ASS ----------------

  function assTime(s) {
    const m = /(\d+):(\d{1,2}):(\d{1,2}(?:[.,]\d+)?)/.exec(String(s || '').trim());
    if (!m) return NaN;
    return Number(m[1]) * 3600 + Number(m[2]) * 60 + parseFloat(m[3].replace(',', '.'));
  }

  const DRAWING_START_RE = /\{[^}]*\\p[1-9]\d*/;
  // {\p1}…{\p0} arasındaki (ya da satır sonuna kadar süren) vektör çizim verisini atar
  function stripAssDrawings(raw) {
    const s = String(raw || '');
    if (!DRAWING_START_RE.test(s)) return s;
    return s.replace(/\{[^}]*\\p[1-9]\d*[^}]*\}[\s\S]*?(?=\{[^}]*\\p0(?:[^\d]|$)|$)/g, '');
  }

  function assTagText(raw) {
    return (String(raw || '').match(/\{[^}]*\}/g) || []).join('');
  }

  // \pos(x,y) ya da \move(x1,y1,…) etiketindeki y değeri
  function assPosY(tags) {
    const m = /\\(?:pos|move)\(\s*[-+]?\d+(?:\.\d+)?\s*,\s*([-+]?\d+(?:\.\d+)?)/.exec(tags);
    return m ? parseFloat(m[1]) : NaN;
  }

  function detectAssPos(raw, style, playResY) {
    const tags = assTagText(raw);
    // gerçek ekran konumu hizalama etiketinden önceliklidir
    if (playResY > 0) {
      const y = assPosY(tags);
      if (!Number.isNaN(y)) {
        if (y < playResY * 0.52) return 'top';
        if (y > playResY * 0.6) return 'bot';
      }
    }
    if (/\\an[789]\b|\\a[567]\b/.test(tags)) return 'top';
    if (/\\an[123456]\b|\\a(?:1|2|3|9|10|11)\b/.test(tags)) return 'bot';
    if (/(?:^|[_\-\s])top(?:$|[_\-\s])/i.test(String(style || ''))) return 'top';
    return 'bot';
  }

  function detectAssItalic(raw, defaultItal) {
    const s = stripAssDrawings(raw);
    if (!defaultItal && !/\{[^}]*\\i1\b/.test(s)) return false;
    let inItal = !!defaultItal;
    let ital = 0, total = 0;
    for (const part of s.split(/(\{[^}]*\})/)) {
      if (!part) continue;
      if (part.startsWith('{') && part.endsWith('}')) {
        if (/\\r\b/.test(part)) inItal = !!defaultItal; // \r stili sıfırlar
        const flags = part.match(/\\i([01])\b/g);
        if (flags) inItal = flags[flags.length - 1].endsWith('1');
        continue;
      }
      const n = visibleLength(part.replace(/\\N|\\n|\\h/g, ''));
      total += n;
      if (inItal) ital += n;
    }
    return mostlyItalic(ital, total);
  }

  // SRT/VTT'deki <i>/<em> etiketlerine göre italik
  function detectMarkupItalic(raw) {
    const s = String(raw || '');
    if (!/<(?:i|em)(?:\s|>)/i.test(s)) return false;
    let depth = 0, ital = 0, total = 0;
    for (const part of s.split(/(<\/?(?:i|em)(?:\s[^>]*)?>)/i)) {
      if (!part) continue;
      if (/^<(?:i|em)(?:\s[^>]*)?>$/i.test(part)) { depth++; continue; }
      if (/^<\/(?:i|em)\s*>$/i.test(part)) { depth = Math.max(0, depth - 1); continue; }
      const n = visibleLength(part.replace(/\{\\[^}]*\}/g, '').replace(/<[^>]+>/g, ''));
      total += n;
      if (depth > 0) ital += n;
    }
    return mostlyItalic(ital, total);
  }

  function cleanSpeakerName(name) {
    const s = String(name || '').replace(/\s+/g, ' ').trim();
    if (!s || /^\d+$/.test(s) || /^(?:default|none|ntp)$/i.test(s)) return '';
    return s.slice(0, 40);
  }

  function cleanAss(t) {
    const text = stripAssDrawings(t)
      .replace(/\{[^}]*\}/g, '') // stil etiketleri
      .replace(/\\N/g, '\n')     // sert satır sonu
      .replace(/\\n/g, ' ')      // yumuşak satır sonu
      .replace(/\\h/g, ' ');     // sabit boşluk
    return text.split('\n').map((x) => x.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n');
  }

  const SIGN_STYLE_RE = /\b(sign|signs|title|titles|note|notes|caption|captions|op|ed|song|lyric|lyrics|board|screen|typeset|ts|overlay|card|status|hud|insert|eyecatch|credits?)\b/i;
  function isNonDialogueStyle(style) {
    return SIGN_STYLE_RE.test(String(style || ''));
  }
  // Açılış/kapanış ve ara şarkı stilleri (ör. "OP", "ED_Romaji", "Song - JP", "Karaoke"): satırlar şarkı sözüdür.
  // Yalnızca stil adına bakılır (ASS'te "stil|konuşan" biçiminde gelir); konuşan adı sayılmaz.
  const SONG_STYLE_RE = /(?:^|[^a-z0-9])(?:op|ed|opening|ending|songs?|lyrics?|karaoke|insert)(?:[^a-z0-9]|$)/i;
  function styleNameOf(style) {
    return String(style || '').split('|')[0].trim();
  }
  function isSongStyle(style) {
    return SONG_STYLE_RE.test(styleNameOf(style));
  }

  const DEFAULT_EVENT_FORMAT = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];

  function formatFields(line) {
    return line.slice(line.indexOf(':') + 1).split(',').map((s) => s.trim().toLowerCase());
  }

  // "Dialogue:" satırını biçim alanlarına böler; son alan (metin) virgül içerebilir
  function splitDialogue(line, fmt) {
    let rest = line.slice(line.indexOf(':') + 1).replace(/^\s+/, '');
    const parts = [];
    for (let i = 0; i < fmt.length - 1; i++) {
      const c = rest.indexOf(',');
      if (c < 0) return null;
      parts.push(rest.slice(0, c));
      rest = rest.slice(c + 1);
    }
    parts.push(rest);
    return (name) => { const i = fmt.indexOf(name); return i < 0 ? '' : parts[i]; };
  }

  // Yazı tipi tanımında Italic=1 (ya da -1) olan stil adları
  function readItalicStyle(line, styleFmt, italicStyles) {
    const vals = line.slice(line.indexOf(':') + 1).split(',');
    const ni = styleFmt.indexOf('name');
    const ii = styleFmt.indexOf('italic');
    if (ni >= 0 && ii >= 0 && vals[ni] && /^-?1$/.test(String(vals[ii] || '').trim())) {
      italicStyles.add(vals[ni].trim().toLowerCase());
    }
  }

  function assColorCss(value) {
    const m = /^&H([0-9A-Fa-f]{6,8})$/.exec(String(value || '').trim());
    if (!m) return '';
    const hex = m[1].slice(-6);
    const rr = parseInt(hex.slice(4, 6), 16);
    const gg = parseInt(hex.slice(2, 4), 16);
    const bb = parseInt(hex.slice(0, 2), 16);
    return 'rgb(' + rr + ',' + gg + ',' + bb + ')';
  }

  function readAssStyle(line, styleFmt, styles) {
    const vals = line.slice(line.indexOf(':') + 1).split(',');
    const ni = styleFmt.indexOf('name');
    const ci = styleFmt.indexOf('primarycolour');
    if (ni < 0 || ci < 0) return;
    const name = String(vals[ni] || '').trim();
    const color = assColorCss(vals[ci]);
    if (name && color) styles.set(name.toLowerCase(), color);
  }

  function assEvent(field, doc) {
    const s = assTime(field('start'));
    const e = assTime(field('end'));
    if (!(e > s)) return null;
    const rawText = field('text');
    const text = cleanAss(rawText);
    if (!text) return null;
    const styleName = field('style');
    const tags = assTagText(rawText);
    const hasPos = /\\(?:pos|move)\(/.test(tags);
    const posY = assPosY(tags);
    // konumlandırılmış ve ekranın alt kısmında olmayan satırlar tabeladır
    const positionedSign = hasPos && (!(doc.playResY > 0) || Number.isNaN(posY) || posY <= doc.playResY * 0.72);
    const styleItal = doc.italicStyles.has(String(styleName || '').trim().toLowerCase());
    return {
      s, e, text,
      style: styleName + '|' + field('name'),
      speaker: cleanSpeakerName(field('name')),
      styleColor: doc.styles.get(String(styleName || '').trim().toLowerCase()) || '',
      italic: detectAssItalic(rawText, styleItal),
      pos: detectAssPos(rawText, styleName, doc.playResY),
      isSign: isNonDialogueStyle(styleName) || positionedSign,
      hasPos
    };
  }

  function parseAss(text) {
    const out = [];
    const doc = { playResY: 0, italicStyles: new Set(), styles: new Map() };
    let section = '';
    let eventFmt = null;
    let styleFmt = null;
    for (const rawLine of String(text || '').replace(/^﻿/, '').split(/\r?\n/)) {
      const l = rawLine.trim();
      if (/^\[.*\]$/.test(l)) { section = l.toLowerCase(); continue; }
      if (section === '[script info]') {
        const pm = /^PlayResY\s*:\s*(\d+)/i.exec(l);
        if (pm) doc.playResY = parseInt(pm[1], 10) || doc.playResY;
      } else if (/^\[v4\+? styles\]$/.test(section)) {
        if (/^format\s*:/i.test(l)) styleFmt = formatFields(l);
        else if (/^style\s*:/i.test(l) && styleFmt) {
          readItalicStyle(l, styleFmt, doc.italicStyles);
          readAssStyle(l, styleFmt, doc.styles);
        }
      } else if (section === '[events]') {
        if (/^format\s*:/i.test(l)) { eventFmt = formatFields(l); continue; }
        if (!/^dialogue\s*:/i.test(l)) continue;
        const field = splitDialogue(l, eventFmt || DEFAULT_EVENT_FORMAT);
        const ev = field && assEvent(field, doc);
        if (ev) out.push(ev);
      }
    }
    return out;
  }

  // ---------------- SRT / WebVTT ----------------

  function vttTime(s) {
    const p = String(s || '').trim().split(':').map((x) => parseFloat(x.replace(',', '.')));
    if (p.length < 2 || p.length > 3 || p.some(isNaN)) return NaN;
    return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1];
  }

  // "-->" satırı olan blokları zamanlarıyla döndürür
  function timedBlocks(text, trimLines) {
    const out = [];
    const src = String(text || '').replace(/^﻿/, '').replace(/\r/g, '');
    for (const block of src.split(/\n{2,}/)) {
      const lines = block.split('\n').map((x) => (trimLines ? x.trimEnd() : x));
      const i = lines.findIndex((x) => x.includes('-->'));
      if (i < 0) continue;
      const [a, b] = lines[i].split('-->');
      const endParts = (b || '').trim().split(/\s+/);
      const s = vttTime(a);
      const e = vttTime(endParts[0]);
      if (!(e > s)) continue;
      const body = lines.slice(i + 1);
      out.push({ s, e, settings: endParts.slice(1).join(' '), body, rawBody: body.join('\n') });
    }
    return out;
  }

  function markupText(lines, stripAssTags) {
    return lines
      .map((x) => decodeEntities((stripAssTags ? x.replace(/\{\\[^}]*\}/g, '') : x).replace(/<[^>]+>/g, '')).trim())
      .filter(Boolean)
      .join('\n');
  }

  // WebVTT konuşan etiketi: <v Ad> ya da <v.sınıf Ad>. Bir ipucunda iki ayrı konuşan varsa boş.
  function vttSpeaker(raw) {
    const names = new Set();
    const re = /<v(?:\.[^\s>]*)?\s+([^>]+)>/gi;
    let m;
    while ((m = re.exec(String(raw || '')))) names.add(cleanSpeakerName(decodeEntities(m[1])));
    return names.size === 1 ? Array.from(names)[0] : '';
  }

  function parseVtt(text) {
    const out = [];
    for (const b of timedBlocks(text, false)) {
      const lineM = /\bline:(\d+(?:\.\d+)?)%/i.exec(b.settings);
      const pos = lineM && parseFloat(lineM[1]) < 35 ? 'top' : 'bot';
      const t = markupText(b.body, false);
      if (!t || /\.(jpg|jpeg|png|webp)(#|\?|$)/i.test(t)) continue; // resim kartları
      out.push({ s: b.s, e: b.e, text: t, style: 'vtt', speaker: vttSpeaker(b.rawBody), italic: detectMarkupItalic(b.rawBody), pos });
    }
    return out;
  }

  function parseSrt(text) {
    const out = [];
    for (const b of timedBlocks(text, true)) {
      const pos = /\{\\an[789]\}/.test(b.rawBody) ? 'top' : 'bot';
      const t = markupText(b.body, true);
      if (t) out.push({ s: b.s, e: b.e, text: t, style: 'srt', speaker: '', italic: detectMarkupItalic(b.rawBody), pos });
    }
    return out;
  }

  // ---------------- Cümle birleştirme ----------------

  const JOIN = {
    gap: 0.45,          // sn: olağan ardışık devam
    contGap: 0.95,      // sn: açık devam işareti (küçük harf / ...) varsa
    ellipsisGap: 1.4,   // sn: "..." ile biten ve "..." ile başlayan çift
    overlap: 0.25,      // sn: önceki satırla izin verilen çakışma
    maxParts: 4,        // bir cümlede en fazla satır
    maxChars: 240,
    maxSpan: 12         // sn
  };
  const ELLIPSIS_END_RE = /(\.\.\.|…)$/;
  const TRAILING_CLOSERS_RE = /[\s"'”’»)\]}]+$/;

  function endsSentence(t) {
    const x = String(t || '').replace(/[\s"'”’»)\]}♪]+$/, '');
    if (/(\.\.\.|…|-|–|—)$/.test(x)) return false; // yarım kalan cümle
    return /[.!?。！？]$/.test(x);
  }

  function startsContinuation(t) {
    const x = String(t || '').replace(/^[\s"'“‘«(\[♪-]+/, '');
    return /^(\.\.\.|…)/.test(x) || /^[a-zçğıöşü]/.test(x);
  }

  function sameText(a, b) {
    return String(a || '').replace(/\s+/g, ' ').trim() === String(b || '').replace(/\s+/g, ' ').trim();
  }

  function startsSeparateTurn(t) {
    return /^[-–—]\s+\S/.test(String(t || '').trim());
  }

  function hasMultiSpeakerLines(t) {
    const lines = String(t || '').split('\n').map((x) => x.trim()).filter(Boolean);
    return lines.length >= 2 && lines.filter((l) => /^[-–—]\s*\S/.test(l)).length >= 2;
  }

  function isLyricText(t) {
    return /^♪/.test(String(t || '').trim());
  }

  // Tabela, şarkı ve iki konuşmacılı satırlar satır sonlarını korur
  function flattenCueText(t, keepBreaks) {
    if (keepBreaks || hasMultiSpeakerLines(t)) return tidyLines(String(t).split('\n'));
    return String(t).replace(/\n/g, ' ');
  }

  function looksContinuationPair(prevText, nextText) {
    const prev = String(prevText || '').trim();
    const next = String(nextText || '').trim();
    if (!prev || !next) return false;
    if (startsContinuation(next) || /[,;:\-–—]$/.test(prev)) return true;
    // "I'm going to" + "Shibuya": küçük harfle biten satırın devamı özel ad olabilir
    return /[a-zçğıöşü]$/.test(prev) && !/^[A-Z0-9\s\W]{3,}$/.test(prev);
  }

  // Aynı satır animasyon için kare kare tekrarlanıyorsa tek satır sayılır
  function isSameAnimFrame(g, c) {
    return sameText(g.lastText, c.text) && c.s >= g.s - 0.05 && c.s <= g.lastE + 0.15 && c.e - g.s <= 30;
  }

  function allowedGap(g, c) {
    if (ELLIPSIS_END_RE.test(g.lastText.trim()) && /^\s*(\.\.\.|…)/.test(c.text)) return JOIN.ellipsisGap;
    return startsContinuation(c.text) ? JOIN.contGap : JOIN.gap;
  }

  // "you mean—" sonraki satır tire ya da küçük harfle başlamıyorsa kesik kalır
  function brokenByDash(g, c) {
    return /[-–—]$/.test(g.lastText.replace(TRAILING_CLOSERS_RE, '')) && !/^\s*(?:[-–—]|[a-zçğıöşü])/.test(c.text);
  }

  function sameVoice(g, c) {
    return g.italic === !!c.italic && (!g.speaker || !c.speaker || g.speaker === c.speaker);
  }

  function fitsInGroup(g, c, flatText) {
    const gap = c.s - g.lastE;
    return c.s >= g.lastE - JOIN.overlap &&
      gap <= allowedGap(g, c) &&
      g.parts < JOIN.maxParts &&
      g.text.length + flatText.length < JOIN.maxChars &&
      c.e - g.s <= JOIN.maxSpan;
  }

  function sentenceOpen(g, c) {
    return !endsSentence(g.lastText) || (ELLIPSIS_END_RE.test(g.lastText) && startsContinuation(c.text));
  }

  function canJoin(g, c, flatText, nonDialogue) {
    if (!g || nonDialogue) return false;
    if (isLyricText(g.lastText) && isLyricText(c.text)) return false;
    if (!sameVoice(g, c)) return false;
    if (hasMultiSpeakerLines(g.lastText) || hasMultiSpeakerLines(c.text) || startsSeparateTurn(c.text)) return false;
    if (brokenByDash(g, c)) return false;
    return fitsInGroup(g, c, flatText) && sentenceOpen(g, c) && looksContinuationPair(g.lastText, c.text);
  }

  function newGroup(c, flatText, pos, nonDialogue) {
    return {
      s: c.s, e: c.e, lastE: c.e, text: flatText, lastText: c.text, parts: 1, pos,
      speaker: c.speaker || '',
      styleColor: c.styleColor || '',
      italic: !!c.italic,
      kind: isSongStyle(c.style) || isLyricText(flatText) ? 'lyric' : (nonDialogue ? 'sign' : 'line')
    };
  }

  function extendGroup(g, c, flatText) {
    g.text += ' ' + flatText;
    g.e = Math.max(g.e, c.e);
    g.lastE = Math.max(g.lastE, c.e);
    g.lastText = c.text;
    if (!g.speaker && c.speaker) g.speaker = c.speaker;
    if (!g.styleColor && c.styleColor) g.styleColor = c.styleColor;
    g.parts++;
  }

  // Birleşen satırlarda "... ..." tekrarlarını temizler
  function tidyGroupText(text) {
    return text.split('\n')
      .map((line) => line.replace(/\s+/g, ' ')
        .replace(/^\s*(\.\.\.|…)\s*(\.\.\.|…)\s*/, '$1')
        .replace(/(\.\.\.|…)\s*(\.\.\.|…)/g, ' ')
        .trim())
      .filter(Boolean)
      .join('\n');
  }

  function groupSentences(list) {
    const out = [];
    const open = new Map(); // stil|konum → açık grup
    for (const c of list) {
      const pos = c.pos === 'top' ? 'top' : 'bot';
      const nonDialogue = pos === 'top' || !!c.isSign || isNonDialogueStyle(c.style);
      const key = (c.style || '') + '|' + pos;
      const g = open.get(key);
      if (g && isSameAnimFrame(g, c)) {
        g.e = Math.max(g.e, c.e);
        g.lastE = Math.max(g.lastE, c.e);
        continue;
      }
      const flatText = flattenCueText(c.text, nonDialogue || !!c.hasPos || isLyricText(c.text));
      if (canJoin(g, c, flatText, nonDialogue)) {
        extendGroup(g, c, flatText);
      } else {
        const ng = newGroup(c, flatText, pos, nonDialogue);
        out.push(ng);
        open.set(key, ng);
      }
    }
    for (const g of out) g.text = tidyGroupText(g.text);
    return out;
  }

  // ---------------- parseSubtitle ----------------

  const SRT_TIMING_RE = /\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{3}/;

  function parseByFormat(clean) {
    if (/\[Events\]/i.test(clean) && /Dialogue\s*:/i.test(clean)) return parseAss(clean);
    if (/^\s*WEBVTT/.test(clean)) return parseVtt(clean);
    if (SRT_TIMING_RE.test(clean)) return parseSrt(clean);
    return null;
  }

  // Aynı anda aynı metni taşıyan kopyaları (katman/gölge) atar
  function dropDuplicateCues(raw) {
    const seen = new Set();
    return raw.filter((c) => {
      const k = c.s.toFixed(2) + '|' + c.e.toFixed(2) + '|' + (c.pos || 'bot') + '|' + c.text;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  const roundMs = (x) => Math.round(x * 1000) / 1000;

  // Benzersiz cümle tablosu (uniq/kinds/speakers/italics) ve zaman çizelgesi (cues)
  function buildTables(groups) {
    const t = { uniq: [], kinds: [], speakers: [], italics: [], styleColors: [], cues: [] };
    const index = new Map();
    const seenCue = new Set();
    for (const g of groups) {
      if (!g.text) continue;
      const top = g.pos === 'top' ? 1 : 0;
      const kind = g.kind || 'line';
      const spk = g.speaker || '';
      const ital = !!g.italic;
      const styleColor = g.styleColor || '';
      const key = kind + '|' + top + '|' + (ital ? '1' : '0') + '|' + spk.toLowerCase() + '|' + g.text;
      let u = index.get(key);
      if (u === undefined) {
        u = t.uniq.length;
        t.uniq.push(g.text);
        t.kinds.push(kind);
        t.speakers.push(spk);
        t.italics.push(ital);
        t.styleColors.push(styleColor);
        index.set(key, u);
      }
      const s = roundMs(g.s), e = roundMs(g.e);
      const cueKey = s + '|' + e + '|' + u + '|' + top;
      if (seenCue.has(cueKey)) continue;
      seenCue.add(cueKey);
      t.cues.push(top ? [s, e, u, 1] : [s, e, u]);
    }
    return t;
  }

  function parseSubtitle(text) {
    if (typeof text !== 'string') return null;
    const raw = parseByFormat(text.replace(/^﻿/, ''));
    if (!raw || !raw.length) return null;
    raw.sort((a, b) => a.s - b.s || a.e - b.e);
    const t = buildTables(groupSentences(dropDuplicateCues(raw)));
    if (!t.cues.length) return null;
    return { uniq: t.uniq, kinds: t.kinds, speakers: t.speakers, italics: t.italics, styleColors: t.styleColors, cues: t.cues, rawCount: raw.length, styles: styleCounts(raw) };
  }

  // Tanı raporu için: stil adı → satır sayısı ve nasıl sayıldığı (en çok 12 stil)
  function styleCounts(raw) {
    const m = new Map();
    for (const c of raw) {
      const name = styleNameOf(c.style).slice(0, 30) || '-';
      m.set(name, (m.get(name) || 0) + 1);
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
      .map(([name, n]) => [name, n, isSongStyle(name) ? 'şarkı' : isNonDialogueStyle(name) ? 'tabela' : '']);
  }

  // ---------------- Paketleme ve özet ----------------

  // FNV-1a özeti + uzunluk (önbellek anahtarlarında kullanılır; değiştirme)
  function hashStr(s) {
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
    return (h >>> 0).toString(36) + '_' + s.length.toString(36);
  }

  function makeBatches(texts, startTimes, maxLines, maxChars) {
    const lineCap = maxLines || 25;
    const charCap = maxChars || 1800;
    const batches = [];
    let cur = [];
    let chars = 0;
    const flush = () => {
      if (!cur.length) return;
      batches.push({ idx: cur, t0: startTimes[cur[0]], t1: startTimes[cur[cur.length - 1]], taken: false });
      cur = [];
      chars = 0;
    };
    texts.forEach((t, i) => {
      const len = String(t).length + 1;
      if (cur.length && (cur.length >= lineCap || chars + len > charCap)) flush();
      cur.push(i);
      chars += len;
    });
    flush();
    return batches;
  }

  // Oynatma konumuna (3 sn geriye kadar) yetişen ilk paket; yoksa en baştaki alınmamış paket
  function nextBatch(batches, pos) {
    const free = batches.filter((b) => !b.taken);
    const best = free.find((b) => b.t1 >= pos - 3) || free[0] || null;
    if (best) best.taken = true;
    return best;
  }

  // ---------------- SRT dışa aktarma ----------------

  function formatSrtTime(sec) {
    const totalMs = Math.max(0, Math.round((Number(sec) || 0) * 1000));
    const pad = (n, w) => String(n).padStart(w, '0');
    const ms = totalMs % 1000;
    const totalS = Math.floor(totalMs / 1000);
    const h = Math.floor(totalS / 3600);
    const m = Math.floor(totalS / 60) % 60;
    return pad(h, 2) + ':' + pad(m, 2) + ':' + pad(totalS % 60, 2) + ',' + pad(ms, 3);
  }

  function cueBody(orig, translated, dual) {
    if (dual && translated && orig && translated !== orig) return translated + '\n' + orig;
    return translated || orig;
  }

  function exportSrt(cues, uniq, tr, opts) {
    if (!Array.isArray(cues) || !cues.length || !Array.isArray(uniq)) return '';
    const o = opts || {};
    const delay = Number(o.delay) || 0;
    const blocks = [];
    for (const [s, e, u, topFlag] of cues) {
      const orig = String(uniq[u] || '').trim();
      const translated = tr && typeof tr[u] === 'string' ? tr[u].trim() : '';
      let body = cueBody(orig, translated, !!o.dual);
      if (!body) continue;
      if (topFlag === 1) body = '{\\an8}' + body;
      const ns = Math.max(0, s + delay);
      const ne = Math.max(ns + 0.05, e + delay);
      blocks.push((blocks.length + 1) + '\n' + formatSrtTime(ns) + ' --> ' + formatSrtTime(ne) + '\n' + body);
    }
    return blocks.length ? blocks.join('\n\n') + '\n' : '';
  }

  function formatAssTime(sec) {
    const totalCs = Math.max(0, Math.round((Number(sec) || 0) * 100));
    const cs = totalCs % 100;
    const totalS = Math.floor(totalCs / 100);
    const h = Math.floor(totalS / 3600);
    const m = Math.floor(totalS / 60) % 60;
    const s = totalS % 60;
    const p = (n) => String(n).padStart(2, '0');
    return h + ':' + p(m) + ':' + p(s) + '.' + p(cs);
  }

  function assHeaderAndMeta(rawText) {
    const clean = String(rawText || '').replace(/^﻿/, '');
    const isAssSrc = /\[Events\]/i.test(clean) && /Dialogue\s*:/i.test(clean);
    if (!isAssSrc) {
      return {
        header: '[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\nWrapStyle: 0\n\n' +
          '[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, ' +
          'Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, ' +
          'MarginL, MarginR, MarginV, Encoding\n' +
          'Style: Default,Arial,58,&H00FFFFFF,&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,0,0,1,2.6,1.2,2,40,40,48,1\n\n' +
          '[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n',
        meta: []
      };
    }
    const headerLines = [];
    const meta = [];
    let section = '';
    let fmt = null;
    for (const rawLine of clean.split(/\r?\n/)) {
      const l = rawLine.trim();
      if (/^\[.*\]$/.test(l)) {
        section = l.toLowerCase();
        headerLines.push(rawLine);
        continue;
      }
      if (section !== '[events]') {
        headerLines.push(rawLine);
        continue;
      }
      if (/^format\s*:/i.test(l)) {
        fmt = formatFields(l);
        headerLines.push('Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text');
        continue;
      }
      if (/^dialogue\s*:/i.test(l)) {
        const field = splitDialogue(l, fmt || DEFAULT_EVENT_FORMAT);
        if (!field) continue;
        const s = assTime(field('start'));
        const e = assTime(field('end'));
        if (!(e > s)) continue;
        const tags = (field('text').match(/\{[^}]*\\(?:pos|move|an|a|fad|fade|fs|fn|c|1c)[^}]*\}/g) || []).join('');
        meta.push({
          s, e,
          layer: field('layer') || '0',
          style: field('style') || 'Default',
          name: field('name') || '',
          marginL: field('marginl') || '0',
          marginR: field('marginr') || '0',
          marginV: field('marginv') || '0',
          effect: field('effect') || '',
          tags
        });
      }
    }
    return { header: headerLines.join('\n').replace(/\n*$/, '\n'), meta };
  }

  function exportAss(rawText, cues, uniq, tr, opts) {
    if (!Array.isArray(cues) || !cues.length || !Array.isArray(uniq)) return '';
    const o = opts || {};
    const delay = Number(o.delay) || 0;
    const { header, meta } = assHeaderAndMeta(rawText);
    const lines = [];
    for (const [s, e, u, topFlag] of cues) {
      const orig = String(uniq[u] || '').trim();
      const translated = tr && typeof tr[u] === 'string' ? tr[u].trim() : '';
      const body = cueBody(orig, translated, !!o.dual);
      if (!body) continue;
      const m = meta.find((x) => Math.abs(x.s - s) < 0.2 && x.e >= s && x.s <= e) || null;
      const ns = Math.max(0, s + delay);
      const ne = Math.max(ns + 0.05, e + delay);
      const escaped = body.replace(/\r/g, '').replace(/\n/g, '\\N');
      const prefix = m && m.tags ? m.tags : (topFlag === 1 ? '{\\an8}' : '');
      const cols = m
        ? [m.layer, formatAssTime(ns), formatAssTime(ne), m.style, m.name, m.marginL, m.marginR, m.marginV, m.effect, prefix + escaped]
        : ['0', formatAssTime(ns), formatAssTime(ne), 'Default', '', '0', '0', '0', '', prefix + escaped];
      lines.push('Dialogue: ' + cols.join(','));
    }
    return lines.length ? header + lines.join('\n') + '\n' : '';
  }

  function sanitizeFilename(name, fallback) {
    const clean = String(name || '')
      .replace(/[\\/:*?"<>|\x00-\x1f]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    return clean || fallback || 'moore-altyazi';
  }

  // ---------------- Dil ve seri adı ----------------

  const EN_HINT_RE = /\b(the|you|your|what|that|this|have|are|with|from|don't|i'm|it's|they|were|was|would|can't|didn't|there|here|just|know|think|going|hello|please|sorry|let's|where|when|why|who)\b/i;
  const LANG_SAMPLE = 30;

  function looksEnglish(texts) {
    if (!Array.isArray(texts) || !texts.length) return false;
    const step = Math.max(1, Math.floor(texts.length / LANG_SAMPLE));
    let sampled = 0, enHits = 0, nonAscii = 0;
    for (let i = 0; i < texts.length && sampled < LANG_SAMPLE; i += step) {
      const s = String(texts[i] || '');
      if (!s) continue;
      sampled++;
      if (EN_HINT_RE.test(s)) enHits++;
      if (/[^\x00-\x7f♪…]/.test(s)) nonAscii++;
    }
    if (!sampled) return false;
    const minHits = sampled < 6 ? 1 : Math.max(2, Math.ceil(sampled * 0.15));
    return enHits >= minHits && nonAscii <= sampled * 0.25;
  }

  // "Watch Frieren Season 2 Episode 5 - Crunchyroll" → "frieren"
  function extractSeriesKey(title) {
    const s = String(title || '')
      .replace(/\s*[-–|]\s*(?:Watch on )?Crunchyroll.*$/i, '')
      .replace(/^Watch\s+/i, '')
      .trim();
    if (!s) return '';
    return s
      .replace(/\s*(?:[-–|]\s*)?(?:Season|Sezon|Part|Cour)\s*\d+.*$/i, '')
      .replace(/\s*(?:[-–|]\s*)?(?:S\d+\s*)?(?<![a-zçğıöşü])(?:Episode|Bölüm|Ep\.?|E)\s*\d+.*$/i, '')
      .replace(/\s*[-–|]\s*$/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase()
      .slice(0, 80);
  }

  // ---------------- Konuşma dili İngilizcesi ----------------

  // Örnek büyük harfle başlıyorsa yerine geçenin de ilk harfini büyütür
  function matchLeadCase(sample, replacement) {
    if (!sample || !replacement) return replacement;
    const ch = sample.charAt(0);
    return ch >= 'A' && ch <= 'Z' ? replacement.charAt(0).toUpperCase() + replacement.slice(1) : replacement;
  }

  const wordRule = (re, plain) => [re, (m) => matchLeadCase(m, plain)];

  // Sıra önemli: "have gotta" → "have got to", sonra tek başına "gotta" → "have to"
  const COLLOQUIAL_RULES = [
    [/\b(have|'ve|has|'s|had|'d)\s+(gotta)\b/gi, (_, aux, g) => aux + ' ' + matchLeadCase(g, 'got to')],
    wordRule(/\bgotta\b/gi, 'have to'),
    wordRule(/\bgonna\b/gi, 'going to'),
    wordRule(/\bwanna\b/gi, 'want to'),
    wordRule(/\bdunno\b/gi, "don't know"),
    wordRule(/\blemme\b/gi, 'let me'),
    wordRule(/\bgimme\b/gi, 'give me'),
    wordRule(/\boutta\b/gi, 'out of'),
    wordRule(/\bkinda\b/gi, 'kind of'),
    wordRule(/\bsorta\b/gi, 'sort of'),
    wordRule(/\btryna\b/gi, 'trying to'),
    wordRule(/\boughta\b/gi, 'ought to'),
    wordRule(/\bshoulda\b/gi, 'should have'),
    wordRule(/\bcoulda\b/gi, 'could have'),
    wordRule(/\bwoulda\b/gi, 'would have'),
    wordRule(/\bmusta\b/gi, 'must have'),
    wordRule(/\blotta\b/gi, 'lot of'),
    wordRule(/\blotsa\b/gi, 'lots of'),
    wordRule(/\bc['’]mon\b/gi, 'come on'),
    [/(^|[\s"'(\[—–-])(['’]cause)\b/gi, (_, p, word) => p + matchLeadCase(word.slice(1), 'because')],
    wordRule(/\bcuz\b/gi, 'because'),
    [/(\s)['’]em\b/gi, (_, sp) => sp + 'them'],
    [/\bwhatcha\s+(do|say|think|mean|want|need|got)\b/gi, (m, v) => matchLeadCase(m, 'what do you') + ' ' + v],
    wordRule(/\bwhatcha\b/gi, 'what are you'),
    // "nothin'" → "nothing": yalnızca bilinen fiil kökleri (gövde + "ing")
    [
      /\b(do|go|com|try|say|look|wait|talk|walk|runn|fight|kidd|mak|tak|giv|gett|liv|dy|cry|ly|fly|play|stay|work|think|feel|see|be|eat|sleep|watch|listen|laugh|smil|shout|yell|scream|kill|sav|mov|leav|hid|rid|driv|writ|read|learn|teach|help|hold|stand|sitt|fall|break|chang|turn|start|stop|keep|bring|send|ask|tell|show|mean|know|seem|noth|someth|anyth|everyth)in['’](?=$|[^a-zA-Z])/gi,
      (_, stem) => stem + 'ing'
    ]
  ];

  function expandColloquialEnglish(s) {
    const text = String(s || '');
    if (!text) return '';
    return COLLOQUIAL_RULES.reduce((acc, [re, repl]) => acc.replace(re, repl), text);
  }

  // ---------------- Sözlük terim çiftleri ----------------

  const GRAMMAR_WORDS = 'erkek|kadın|kız|adam|çocuk|sen|siz|samimi|resmi|saygılı|kaba|çoğul|tekil|tarafsız|kibar';
  // "Yuki = kız, samimi" gibi dilbilgisi notları çeviri terimi değildir
  const GLOSSARY_GRAMMAR_RE = new RegExp('^(?:' + GRAMMAR_WORDS + ')(?:\\s*,\\s*(?:' + GRAMMAR_WORDS + '))*$', 'i');

  function isGrammarNote(dst) {
    // "sen hitabı", "Siz diye hitap" gibi hitap notları da terim değildir (Google satırına girerse
    // "Sen (kardeş) is with Siz hitabı" gibi bozuk satır çıkar)
    return GLOSSARY_GRAMMAR_RE.test(dst) || /hitab|hitap/i.test(dst) ||
      (/,/.test(dst) && /\b(?:erkek|kadın|kız|sen|siz|samimi|resmi)\b/i.test(dst));
  }

  // "Kaynak = Hedef" satırlarını uzun kaynak önce olacak biçimde döndürür
  function parseGlossaryTermPairs(glossaryText) {
    const pairs = [];
    const seen = new Set();
    for (const raw of String(glossaryText || '').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;
      const m = line.match(/^(.+?)\s*(?:=>|->|=)\s*(.+)$/);
      if (!m) continue;
      const src = m[1].trim();
      const dst = m[2].trim();
      if (src.length < 2 || !dst || isGrammarNote(dst)) continue;
      const key = src.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ src, dst });
    }
    return pairs.sort((a, b) => b.src.length - a.src.length);
  }

  const api = {
    assTime,
    stripAssDrawings,
    detectAssPos,
    detectAssItalic,
    detectMarkupItalic,
    cleanAss,
    parseAss,
    vttTime,
    parseVtt,
    vttSpeaker,
    parseSrt,
    endsSentence,
    startsContinuation,
    groupSentences,
    parseSubtitle,
    hashStr,
    decodeEntities,
    makeBatches,
    nextBatch,
    formatSrtTime,
    exportSrt,
    formatAssTime,
    exportAss,
    sanitizeFilename,
    looksEnglish,
    extractSeriesKey,
    isSongStyle,
    expandColloquialEnglish,
    parseGlossaryTermPairs
  };

  root.CRSubtitleParser = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
