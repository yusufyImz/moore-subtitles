// tr-spell.js: çevirideki olası Türkçe yazım hatalarını bulur ("Tavandan" yerine "Tatandan" gibi).
// Model bazen var olmayan bir kelime yazar. Bunu yakalamak için sık kullanılan Türkçe kelimelerden bir
// sözlük (src/data/tr-words.txt) ve basit bir ek çözümleyici kullanılır. Bir kelime ancak şu üç koşul
// birlikte tutarsa işaretlenir: sözlükte yoksa, tek harf farkla sözlükte bir karşılığı varsa ve sözlükteki
// bir köke ek eklenerek açıklanamıyorsa. Bu kurallarla referans çevirilerde yanlış alarm satırların
// yüzde birinin altında kalır. Bulunan kelimeler yerelde düzeltilmez; yalnızca modele yeniden sorulur.
(function (root) {
  'use strict';

  let rank = null; // kelime -> sıklık sırası

  function setTrLexicon(text) {
    const m = new Map();
    let i = 0;
    for (const line of String(text || '').split('\n')) {
      const w = line.trim();
      if (w && !m.has(w)) m.set(w, i++);
    }
    rank = m.size ? m : null;
    return m.size;
  }

  function hasTrLexicon() { return !!rank; }

  function trLower(s) { return String(s).replace(/I/g, 'ı').replace(/İ/g, 'i').toLowerCase(); }

  const ALPHA = 'abcçdefgğhıijklmnoöprsştuüvyzâîû';

  function edits1(w) {
    const out = new Set();
    for (let i = 0; i <= w.length; i++) {
      const a = w.slice(0, i), b = w.slice(i);
      if (b) out.add(a + b.slice(1));
      if (b.length > 1) out.add(a + b[1] + b[0] + b.slice(2));
      for (const c of ALPHA) {
        if (b) out.add(a + c + b.slice(1));
        out.add(a + c + b);
      }
    }
    out.delete(w);
    return out;
  }

  // Türkçe ekler (uzundan kısaya denenir). Kök en az MIN_STEM harf olmalı; daha kısa kökler
  // "tatan+dan" gibi hataları gerçek kelime sanar. 3-4 harfli kök yalnızca sözlükte çekimli biçimleri de
  // varsa (kasmak, közler) kabul edilir.
  const SUFFIXES = [...new Set(('lar ler ları leri ın in un ün nın nin nun nün ı i u ü yı yi yu yü sı si su sü a e ya ye ' +
    'na ne da de ta te dan den tan ten ndan nden la le yla yle ca ce ça çe ki m n k ım im um üm ımız imiz umuz ümüz ' +
    'mız miz muz müz nız niz nuz nüz ınız iniz unuz ünüz z sın sin sun sün yor ıyor iyor uyor üyor du dı di dü tu tı ti tü dır dir dur ' +
    'dür tır tir tur tür mış miş muş müş acak ecek yacak yecek acağ eceğ yacağ yeceğ ar er ır ir ur ür r ma me mak ' +
    'mek mayı meyi dık dik duk dük tık tik tuk tük dığ diğ duğ düğ tığ tiğ tuğ tüğ an en yan yen sa se ken yken ip ' +
    'ıp up üp yip yıp yup yüp arak erek ince ınca unca ünce cı ci cu cü çı çi çu çü lık lik luk lük lı li lu lü sız ' +
    'siz suz süz mı mi mu mü ydı ydi ydu ydü ymış ymiş ymuş ymüş ysa yse').split(' '))].sort((a, b) => b.length - a.length);
  const MIN_STEM = 5;
  const VOWEL = /[aeıioöuüâîû]/;
  const SOFT = { ğ: 'k', b: 'p', c: 'ç', d: 't', g: 'k' };
  const BACK = /[aıouâû]/;
  // Ünlüsü kökün son ünlüsüne uymayan ek Türkçe değil ("ölüyor+m", "kilom+er"). Ödünç kelimelerde
  // ("saatler") uyum bozulur, ama onlar zaten sözlükte; burada yalnızca sözlükte olmayan biçimler çözülür.
  const INVARIANT = new Set(['yor', 'ken', 'yken', 'ki']);
  function harmonyOk(stem, s) {
    if (INVARIANT.has(s) || /yor$/.test(s)) {
      const v = (s.replace(/yor$/, '').match(VOWEL) || [])[0];
      if (!v) return true;
      s = v; // ıyor/iyor: dört yollu ünlü
    }
    const sv = (s.match(VOWEL) || [])[0];
    if (!sv) return VOWEL.test(stem.slice(-1)); // yalnız ünsüz ek (m, n, k, z, r) ünlüyle biten köke gelir
    const vs = stem.match(/[aeıioöuüâîû]/g);
    if (!vs) return false;
    const lv = vs[vs.length - 1];
    const back = BACK.test(lv);
    if (sv === 'a' || sv === 'e') return back === (sv === 'a');
    const round = /[oöuüû]/.test(lv);
    const want = back ? (round ? 'u' : 'ı') : (round ? 'ü' : 'i');
    return sv === want;
  }
  // Kısa kökler yalnızca türüne uyan ekle: fiil eki fiil köküne ("kas+ıyor", kasmak sözlükte),
  // ad eki ad köküne ("köz+ler", közü sözlükte). Böylece "kol+uyor", "kal+ı" gibi hatalar çözülmez.
  const VERBAL = new Set(('yor ıyor iyor uyor üyor du dı di dü tu tı ti tü mış miş muş müş acak ecek yacak yecek ' +
    'acağ eceğ yacağ yeceğ ar er ır ir ur ür ma me mak mek mayı meyi dık dik duk dük tık tik tuk tük dığ diğ duğ ' +
    'düğ tığ tiğ tuğ tüğ an en yan yen ken ip ıp up üp arak erek ince ınca unca ünce sın sin sun sün sa se').split(' '));
  const NOMINAL = new Set(('lar ler ları leri ın in un ün ı i u ü da de ta te dan den tan ten la le ca ce ça çe ' +
    'ım im um üm ımız imiz umuz ümüz ınız iniz unuz ünüz lık lik luk lük lı li lu lü sız siz suz süz cı ci cu cü ' +
    'çı çi çu çü').split(' '));
  // Yalnız fiile gelen ekler: bunların içinde ad eki olamaz ("kol+u+yor", "kalp+ı+yor" Türkçe değil).
  // Geçmiş zaman, -mış, -sa ve -ken ad soylu kelimeye de gelir ("evdi", "çocukken"), bu yüzden listede yok.
  const STRICT_VERBAL = new Set(('yor ıyor iyor uyor üyor acak ecek yacak yecek acağ eceğ yacağ yeceğ ar er ır ir ' +
    'ur ür ma me mak mek mayı meyi dık dik duk dük tık tik tuk tük dığ diğ duğ düğ tığ tiğ tuğ tüğ ip ıp up üp ' +
    'arak erek ince ınca unca ünce').split(' '));
  function stemOk(stem, s) {
    if (!rank.has(stem)) return false;
    if (stem.length >= MIN_STEM) return true;
    if (stem.length < 3 || !s) return false;
    const vs = stem.match(/[aeıioöuüâîû]/g);
    if (!vs) return false;
    const lv = vs[vs.length - 1], back = BACK.test(lv), round = /[oöuüû]/.test(lv);
    const i4 = back ? (round ? 'u' : 'ı') : (round ? 'ü' : 'i'), a2 = back ? 'a' : 'e';
    const hardEnd = /[çfhkpsşt]$/.test(stem);
    // sözlükte kökün başka bir çekimi var mı (fiil: kasmak, kastı; ad: şerden, közler)
    const isVerb = ['m' + a2 + 'k', (hardEnd ? 't' : 'd') + i4].some((x) => rank.has(stem + x));
    const isNoun = ['l' + a2 + 'r', (hardEnd ? 't' : 'd') + a2, (hardEnd ? 't' : 'd') + a2 + 'n'].some((x) => rank.has(stem + x));
    return (VERBAL.has(s) && isVerb) || (NOMINAL.has(s) && isNoun);
  }

  // s: w'den sonra soyulan ek (kısa kök denetimi için)
  function parses(w, depth, s0) {
    // Kısa kök yalnızca tek ekle ("kas+ıyor", "şer+de"); ek zinciri kısa kökte hatayı gizler ("tat+an+dan")
    if (depth ? stemOk(w, depth === 1 ? s0 : null) : (rank.has(w) && w.length >= 3)) return true;
    if (depth >= 4) return false;
    for (const s of SUFFIXES) {
      if (w.length - s.length < 3 || !w.endsWith(s)) continue;
      const stem = w.slice(0, -s.length);
      // Ünlüyle biten köke ünlüyle başlayan ek doğrudan gelmez ("buldu+a", "fikri+i" Türkçe değil)
      if (VOWEL.test(s[0]) && VOWEL.test(stem.slice(-1))) continue;
      // "ki" yalnızca -da/-de ya da tamlayan ekinden sonra gelir ("evdeki", "seninki")
      if (s === 'ki' && !/([dt][ae]|n)$/.test(stem)) continue;
      if (s0 && STRICT_VERBAL.has(s0) && NOMINAL.has(s)) continue;
      if (!harmonyOk(stem, s)) continue;
      if (parses(stem, depth + 1, s)) return true;
      const hard = SOFT[stem.slice(-1)];
      // Yumuşama yalnızca ünlüyle başlayan ekten önce olur ("kitab+ı" ama "katlı", "kadlı" değil)
      if (hard && VOWEL.test(s[0]) && parses(stem.slice(0, -1) + hard, depth + 1, s)) return true;
    }
    return false;
  }

  function suggestionsFor(w) {
    const out = [];
    for (const x of edits1(w)) if (rank.has(x)) out.push(x);
    return out.sort((a, b) => rank.get(a) - rank.get(b)).slice(0, 3);
  }

  // tr: Türkçe satır, src: kaynak (İngilizce) satır, opts.names: korunacak adlar.
  // Dönüş: [{ word, suggestions }] (word satırda yazıldığı gibi).
  function findTrTypos(tr, src, opts) {
    if (!rank || !tr) return [];
    const srcWords = new Set(trLower(src || '').match(/[a-zçğıöşüâîû]+/g) || []);
    const names = new Set(Array.from((opts && opts.names) || [], (n) => trLower(String(n))));
    const out = [];
    const re = /[A-Za-zÇĞİÖŞÜçğıöşüâîûÂÎÛ'’]+/g;
    let m;
    while ((m = re.exec(tr))) {
      const tok = m[0];
      if (/['’]/.test(tok)) continue; // özel ad + ek ("Tanjiro'ya")
      const low = trLower(tok);
      if (low.length < 3 || rank.has(low) || names.has(low) || srcWords.has(low)) continue;
      if (/^[A-ZÇĞİÖŞÜÂÎÛ]/.test(tok)) {
        const before = tr.slice(0, m.index).replace(/[\s"“”«»(\-–—♪*]+$/, '');
        if (before && !/[.!?…:]$/.test(before)) continue; // cümle içinde büyük harf: büyük olasılıkla ad
      }
      if (/^[A-ZÇĞİÖŞÜ]{2,}$/.test(tok) && tok.length <= 4) continue; // kısaltma
      const sug = suggestionsFor(low);
      if (!sug.length || parses(low, 0)) continue;
      out.push({ word: tok, suggestions: sug });
    }
    return out;
  }

  // Satırdaki kelimeler ve aralarındaki her şey (noktalama, boşluk) ayrı ayrı
  const WORD_RE = /[A-Za-zÇĞİÖŞÜçğıöşüâîûÂÎÛ]+/g;
  function trWordTokens(s) { return String(s || '').match(WORD_RE) || []; }
  function trSkeleton(s) { return String(s || '').replace(WORD_RE, 'w'); }

  function editDistance(a, b) {
    if (a === b) return 0;
    let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
    for (let i = 1; i <= a.length; i++) {
      const cur = [i];
      for (let j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[b.length];
  }

  const api = { setTrLexicon, hasTrLexicon, trLower, findTrTypos, trWordTokens, trSkeleton, editDistance };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
