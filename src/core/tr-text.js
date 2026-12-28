// tr-text.js: Google Çeviri'ye giden İngilizcenin ön işlemesi ve gelen Türkçenin son işlemesi.
// Google'ın bilinen hataları (DSÖ, "Kuyu", tek başına mastar, kelimesi kelimesine deyim çevirisi)
// burada düzeltilir. Ayrıca Gemini'nin kullandığı saf sözlük ve sağlamlık yardımcıları.
(function (root, nodeDeps) {
  'use strict';

  // Bağımlılıklar çağrı anında çözülür: subtitles.js (decodeEntities, expandColloquialEnglish),
  // short-lines.js (shortLineTr), idioms.js (paraphraseIdioms)
  const dep = nodeDeps || root;

  const TR = 'tr';
  const isTextKind = (kind) => kind !== 'sign' && kind !== 'lyric';
  const leadingSpace = (s) => (/^\s*/.exec(s) || [''])[0];
  const trailingSpace = (s) => (/\s*$/.exec(s) || [''])[0];

  function escapeRegExp(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  // Satırı cümlelere böler; noktalama ve satır sonu cümlede kalır
  function splitSentenceUnits(str) {
    return String(str || '').match(/[^.!?\n]+(?:[.!?]+|\n|$)/g) || [];
  }

  // ---------------- Ön işleme: büyük harf İngilizce ----------------

  function isAllCapsEnglish(s) {
    const letters = String(s || '').replace(/[^a-zA-Z]/g, '');
    if (letters.length < 6 || /[a-z]/.test(letters)) return false;
    return /\s/.test(String(s).trim()) || letters.length >= 7;
  }

  // "WHAT ARE YOU DOING" → "What are you doing" (Google büyük harfi özel ad sanıyor)
  function sentenceCaseEnglish(line) {
    return line
      .toLowerCase()
      .replace(/^([^a-z]*[a-z])/, (m) => m.toUpperCase())
      .replace(/(^|\s)i(['’](?:m|ll|ve|d)|(?=\s|$|[.!?]))/g, (_, a, b) => a + 'I' + b);
  }

  function normalizeAllCapsEnglish(s) {
    return String(s || '').split('\n').map((line) => (isAllCapsEnglish(line) ? sentenceCaseEnglish(line) : line)).join('\n');
  }

  // ---------------- Ön işleme: sözlük ----------------

  const isAsciiUpper = (c) => c >= 'A' && c <= 'Z';
  const isAsciiLower = (c) => c >= 'a' && c <= 'z';

  // Sözlükteki kaynak terimleri hedefle değiştirir (tam kelime, büyük/küçük harf duyarsız)
  function applyGlossaryToSource(text, termPairs) {
    if (!text || !Array.isArray(termPairs) || !termPairs.length) return String(text || '');
    const dstByKey = new Map();
    const alts = [];
    for (const p of termPairs) {
      if (!p || !p.src || !p.dst) continue;
      const key = p.src.toLowerCase();
      if (dstByKey.has(key)) continue;
      dstByKey.set(key, p.dst);
      alts.push(escapeRegExp(p.src));
    }
    if (!alts.length) return String(text || '');
    const re = new RegExp('(?<![\\p{L}\\p{N}_])(?:' + alts.join('|') + ')(?![\\p{L}\\p{N}_])', 'giu');
    return String(text).replace(re, (m) => {
      const dst = dstByKey.get(m.toLowerCase());
      if (!dst) return m;
      // "Big Bro" cümle başında → "Abi"
      return isAsciiUpper(m.charAt(0)) && isAsciiLower(dst.charAt(0)) ? dst.charAt(0).toLocaleUpperCase(TR) + dst.slice(1) : dst;
    });
  }

  // Varsayılan hitaplar: kullanıcının sözlüğündeki aynı terim her zaman önceliklidir
  const DEFAULT_TERM_PAIRS = [
    { src: 'Big Brother', dst: 'abi' },
    { src: 'Big Bro', dst: 'abi' },
    { src: 'Big Sister', dst: 'abla' },
    { src: 'Big Sis', dst: 'abla' }
  ];
  const mergedPairsCache = new WeakMap();

  function withDefaultTermPairs(termPairs) {
    const user = Array.isArray(termPairs) ? termPairs : [];
    if (mergedPairsCache.has(user)) return mergedPairsCache.get(user);
    const taken = new Set(user.filter((p) => p && p.src).map((p) => p.src.toLowerCase()));
    const merged = user.concat(DEFAULT_TERM_PAIRS.filter((p) => !taken.has(p.src.toLowerCase())));
    mergedPairsCache.set(user, merged);
    return merged;
  }

  // ---------------- Ön işleme: Google'a gidecek metin ----------------

  const ALREADY_NON_SOSOON_RE = /\b(?:have|has|had|morning|night|noon|time|giving\s+up|quitting)\b/i;

  // "You done already?" → "You done so soon?" (Google "zaten" diyor)
  function alreadyToSoSoon(s) {
    return s.replace(/(^|[.!?\n]\s*)([^.!?\n]{2,42}?)\s+already(\?+)/gi, (full, lead, body, qm) => {
      const clean = body.trim();
      if (!clean || ALREADY_NON_SOSOON_RE.test(clean) || clean.split(/\s+/).length > 5) return full;
      return lead + clean + ' so soon' + qm;
    });
  }

  // "subquest" → "sub-quest" (Google bölemiyor)
  function splitSubquest(s) {
    return s.replace(/\bsubquests?\b/gi, (m) => {
      const stem = m.toLowerCase().endsWith('s') ? 'sub-quests' : 'sub-quest';
      if (m === m.toUpperCase()) return stem.toUpperCase();
      return isAsciiUpper(m.charAt(0)) ? stem.charAt(0).toUpperCase() + stem.slice(1) : stem;
    });
  }

  // Cümle sonunda kesilen söz ("wait—") Google'da üç noktaya dönsün
  function cutOffToEllipsis(s) {
    return s.replace(/([a-zA-Z0-9])(?:--?|—)$/gm, '$1...').replace(/\s+—$/gm, '...');
  }

  function preprocessForGtx(text, termPairs) {
    let s = normalizeAllCapsEnglish(String(text || ''));
    s = dep.expandColloquialEnglish(s);
    if (typeof dep.paraphraseIdioms === 'function') s = dep.paraphraseIdioms(s);
    s = alreadyToSoSoon(s);
    s = splitSubquest(s);
    s = applyGlossaryToSource(s, withDefaultTermPairs(termPairs || []));
    s = s.replace(/\bLady (?=\p{Lu}\p{Ll})/gu, 'Leydi ');
    return cutOffToEllipsis(s).trim();
  }

  // ---------------- Mastar → emir ("Beklemek!" → "Bekle!") ----------------

  // Tek kelimelik satırda emir sayılmayan İngilizce sözcükler
  const EN_NON_IMP_NOUN_RE = /^(?:oh|ah|uh|um|no|yes|hey|hi|bye|ok|okay|god|what|why|how|who|where|when|here|there|asleep|awake|alive|alone|ready|done|gone|home|dead|safe|sure|true|nothing|everything|again|later|now|today|tonight|tomorrow|possible|impossible|perfect|exactly|probably|maybe|correct|wrong|enough|both|never|always|food|bread|meal|dinner|lunch|breakfast|lighter|cream|river|finger|mallet|yarn|club|stick|palate|clan|tribe|step|fire|water|help|mine|yours|please|thanks|sorry)$/i;
  // -mak/-mek ile biten ama mastar olmayan Türkçe isimler
  const TR_INF_NOUN_RE = /^(?:ekmek|çakmak|kaymak|ırmak|parmak|tokmak|yumak|çomak|damak|oymak|basamak|kaçamak|yakacak|oturak)$/i;
  // [İngilizce emir, Google'ın yanlış mastarı, doğru emir]
  const GTX_IMP_SEG_OVERRIDES = [
    [/^move\b/i, /^taşınmak$/i, 'Hareket et'],
    [/^hide\b/i, /^saklamak$/i, 'Saklan'],
    [/^hold\s+on\b/i, /^(?:devam etmek|tutunmak)$/i, 'Bir dakika'],
    [/^hang\s+on\b/i, /^(?:hatta beklemek|beklemek|tutunmak)$/i, 'Bir dakika'],
    [/^shoot\b/i, /^film çekmek$/i, 'Lanet olsun'],
    [/^deal\b/i, /^anlaşmak$/i, 'Anlaştık'],
    [/^coming\b/i, /^gelen$/i, 'Geliyorum'],
    [/^go\s+ahead\b/i, /^devam etmek$/i, 'Devam et'],
    [/^eat\b/i, /^yemek$/i, 'Ye']
  ];
  const PARTICLE_RE = /^(?:up|down|out|off|away|back|on|still|in|ahead)$/i;
  const PHRASAL_IMPERATIVE_RE = /^(?:go\s+ahead|hold\s+on|hang\s+on|wake\s+up|sit\s+down|stand\s+up|calm\s+down|slow\s+down|come\s+back|go\s+back|look\s+out|watch\s+out)$/i;
  const ING_NOT_GERUND_RE = /^(?:sing|ring|bring|swing|cling|fling|sting|wring)$/i;

  // "Wait!", "Calm down.", "Get out!" gibi en fazla 3 kelimelik çıplak emir mi?
  function isBareEnglishImperative(enSeg) {
    const m = /^([^.!?\n]+?)([!.]+)$/.exec(String(enSeg || '').trim());
    if (!m) return false;
    const body = m[1].trim();
    if (/^to\s+/i.test(body)) return false;
    const ws = body.split(/\s+/);
    if (ws.length > 3) return false;
    if (ws.length === 1) {
      const w = ws[0];
      if (!/^[A-Za-z]{2,}$/.test(w)) return false;
      if (/ing$/i.test(w) && !ING_NOT_GERUND_RE.test(w)) return false;
      return !EN_NON_IMP_NOUN_RE.test(w);
    }
    if (m[2].includes('!')) return ws.length === 2 && /^[A-Za-z]{2,}$/.test(ws[0]) && PARTICLE_RE.test(ws[1]);
    return PHRASAL_IMPERATIVE_RE.test(body);
  }

  function fixImperativeInfinitiveSeg(enSeg, trSeg) {
    if (!isBareEnglishImperative(enSeg)) return trSeg;
    const lead = leadingSpace(String(trSeg || ''));
    const tm = /^([^.!?\n]+?)([!.]+)$/.exec(String(trSeg || '').trim());
    if (!tm) return trSeg;
    const trBody = tm[1].trim();
    const trPunc = tm[2];
    const trLc = trBody.toLocaleLowerCase(TR);
    const en = String(enSeg).trim();
    const override = GTX_IMP_SEG_OVERRIDES.find(([enRe, trRe]) => enRe.test(en) && trRe.test(trLc));
    if (override) return lead + override[2] + trPunc;
    const ws = trBody.split(/\s+/);
    if (ws.length > 3) return trSeg;
    const lastLc = ws[ws.length - 1].toLocaleLowerCase(TR);
    if (TR_INF_NOUN_RE.test(lastLc) || (ws.length === 1 && lastLc === 'yemek')) return trSeg;
    const inf = /^(.{2,}?)(mak|mek)$/i.exec(ws[ws.length - 1]);
    if (!inf) return trSeg;
    ws[ws.length - 1] = inf[1];
    return lead + ws.join(' ') + trPunc;
  }

  // ---------------- Kalıp kurtarmaları ----------------

  // [İngilizce kalıp, Google'ın yanlış Türkçesi (küçük harfle aranır), doğru karşılık ya da (orijinal, çeviri) → metin, yalnızca diyalogda]
  const GTX_PHRASE_RESCUES = [
    [/^no way[.!?]*$/i, /yol yok/i, (o) => (/\?$/.test(o) ? 'Yok artık?' : 'Yok artık!')],
    [/^(?:you'?ve\s+)?(?:got to|gotta) be kidding(?:\s+me)?[.!?]*$/i, /^(?!.*(?:şaka|dalga)).*$/i, 'Şaka yapıyor olmalısın!'],
    [/^give me a break[.!?]*$/i, /\b(?:mola|ara)\b/i, 'Yapma ama!'],
    [/^piece of cake[.!?]*$/i, /\b(?:kek|pasta)\b/i, 'Çocuk oyuncağı!'],
    [/^(?:it can'?t be helped|there'?s no helping it)[.!?]*$/i, /(?:yardım edilemez|hiçbir yardım yok)/i, 'Çaresi yok.'],
    [/^hold on[.!?]*$/i, /^(?!.*(?:bekle|dur)).*(?:\b(?:tutun|dayan)\b|devam etmek)/i, 'Bir dakika!', true],
    [/^hang on[.!?]*$/i, /hatta|beklemek|\btutun\b/i, 'Bir dakika!', true],
    [/^right\??$/i, /^sağ[.!?]*$/i, (o) => (/\?$/.test(o) ? 'Öyle mi?' : 'Haklısın.'), true],
    [/^what the[.…!?]*$/i, /^(?:ne|neler)[.…!?]*$/i, 'Bu da ne...'],
    [/^take it easy[.!?]*$/i, /kolay al/i, 'Sakin ol.'],
    [/^(?:i'?m\s+)?counting on you[.!?]*$/i, /sayıyorum/i, 'Sana güveniyorum.'],
    [/^(?:i'?m|i am)\s+home[.!?]*$/i, /evdeyim/i, (o) => (/\?$/.test(o) ? 'Ben geldim mi?' : 'Ben geldim!')],
    [/^look out[.!?]*$/i, /dışarı bak/i, 'Dikkat et!'],
    [/^you bet[.!?]*$/i, /bahis|bahse/i, 'Elbette!'],
    [/^you got it[.!?]*$/i, /sen aldın/i, 'Tamamdır!'],
    [/^my bad[.!?]*$/i, /kötü/i, 'Benim hatam.'],
    [/^what (?:the hell|the heck|on earth|in the world)[?!.]*$/i, /cehennem|dünyada/i, (o) => (/\?/.test(o) ? 'Neler oluyor?!' : 'Bu da ne böyle!')],
    [/^for real[?!.]*$/i, /gerçek için/i, 'Cidden mi?'],
    [/^long time no see[.!?]*$/i, /^(?!.*görüşmeyeli).*$/i, 'Görüşmeyeli uzun zaman oldu.'],
    [/^(?:please\s+)?(?:take care of me|look after me)(?:\s+(?:from now on|going forward))?[.!]*$/i, /(?:bakımım|benimle ilgilen|bana bak)/i, 'İyi anlaşalım.'],
    [/^(?:good|great) work today[.!]*$/i, /iyi (?:iş|çalışma)/i, 'Bugün iyi iş çıkardın.'],
    [/^i see\.$/i, /^görüyorum\.?$/i, 'Anlıyorum.', true],
    [/^incoming[.!?\s]*$/i, /^gelen[.!?\s]*$/i, (o) => (/\?/.test(o) ? 'Geliyor mu?' : 'Geliyor!'), true],
    [/^coming!+$/i, /^gelen!+$/i, 'Geliyorum!', true],
    [/^duck!+$/i, /^ördek!+$/i, 'Eğil!', true],
    [/^shoot!+$/i, /^film çekmek!+$/i, 'Lanet olsun!', true],
    [/^attack!+$/i, /^saldırı!+$/i, 'Saldır!', true],
    [/^charge!+$/i, /^şarj!+$/i, 'Hücum!', true],
    [/^focus!+$/i, /^odak!+$/i, 'Odaklan!', true],
    [/^answer!+$/i, /^cevap!+$/i, 'Cevap ver!', true],
    [/^guard!+$/i, /^koruma!+$/i, 'Korun!', true],
    [/^punch!+$/i, /^yumruk!+$/i, 'Yumruk at!', true],
    [/^open!+$/i, /^açık!+$/i, 'Aç!', true],
    [/^sure\?+$/i, /^elbette\?+$/i, 'Emin misin?', true],
    [/^awake\?+$/i, /^uyanmak\?+$/i, 'Uyanık mısın?', true],
    [/^hurt\?+$/i, /^acıtmak\?+$/i, 'Yaralandın mı?', true],
    [/^deal!+$/i, /^anlaşmak!+$/i, 'Anlaştık!', true],
    [/^already\?+$/i, /^çoktan\?+$/i, 'Şimdiden mi?', true],
    [/^come on already[!.]*$/i, /zaten/i, 'Hadi ama!'],
    [/^beats me[.!?]*$/i, /yener|döver/i, 'Ne bileyim.', true],
    [/^figures[.!]*$/i, /^(?:rakamlar|şekiller)/i, 'Tahmin etmiştim.', true],
    [/^suit yourself[.!]*$/i, /kendinize uygun|kendine uygun|kendine göre/i, 'Sen bilirsin.', true],
    [/^hang in there[.!]*$/i, /orada kal/i, 'Dayan!', true],
    [/^give it a rest[.!]*$/i, /biraz dinlen|dinlenme ver/i, 'Yeter artık!', true],
    [/^good grief[.!]*$/i, /iyi keder|iyi yas/i, 'Aman Tanrım.', true],
    [/^what a pain[.!]*$/i, /^ne acı[.!]*$/i, 'Ne baş belası.', true],
    [/^you'?re on[!.]*$/i, /^başladın/i, 'Varım!', true],
    [/^have at you[!.]*$/i, /elinizde olsun/i, 'Al bakalım!', true],
    [/^here goes[!.]*$/i, /işte gidiyor/i, 'Hadi bakalım!', true],
    [/^here goes nothing[!.]*$/i, /hiçbir şey gitmiyor/i, 'Hadi hayırlısı!', true],
    [/^no kidding[!.]*$/i, /^şaka değil[!.]*$/i, (o) => (/\?/.test(o) ? 'Cidden mi?' : 'Hadi canım!'), true],
    [/^you don'?t say[?!.]*$/i, /^söylemiyorsun/i, 'Yapma ya!', true],
    [/^speak of the devil[.!]*$/i, /şeytandan bahset/i, 'İyi insan lafının üstüne gelir.', true],
    [/^better safe than sorry[.!]*$/i, /üzgün olmaktansa güvende/i, 'Tedbirli olmakta fayda var.', true],
    [/^i'?m beat[.!]*$/i, /^yenildim[.!]*$/i, 'Çok yorgunum.', true],
    [/^bottoms up[!.]*$/i, /aşağıdan yukarıya/i, 'Şerefe!', true],
    [/^what gives\?*$/i, /ne verir/i, 'Neler oluyor?', true],
    [/^for crying out loud[!.]*$/i, /yüksek sesle ağladığın/i, 'Yeter artık be!', true],
    [/^oh boy[.!]*$/i, /^ah oğlum/i, 'Eyvah.', true],
    [/^goodness[.!]*$/i, /^iyilik[.!]*$/i, 'Aman Tanrım.', true],
    [/^my word[.!]*$/i, /^benim sözüm[.!]*$/i, 'Aman Tanrım!', true],
    [/^come again\?+$/i, /tekrar mı geldin/i, 'Efendim?', true],
    [/^say what\?+$/i, /^ne dersiniz\?+$/i, 'Ne dedin?', true],
    [/^how (?:should|would) i know\?*$/i, /nasıl bilmeliyim/i, 'Nereden bileyim?', true],
    [/^have you lost it\?*$/i, /onu kaybettin mi/i, 'Delirdin mi?', true],
    [/^over my dead body[!.]*$/i, /cesedimin üstünde/i, 'Ancak cesedimi çiğnersen!', true],
    [/^not on your life[!.]*$/i, /hayatında değil/i, 'Asla!', true],
    [/^you bet your life[!.]*$/i, /hayatına bahse girdin/i, 'Kesinlikle!', true],
    [/^knock yourself out[.!]*$/i, /nakavt et/i, 'Keyfine bak.', true],
    [/^serves you right[!.]*$/i, /hizmet ediyor/i, 'Oh olsun!', true],
    [/^get a grip[!.]*$/i, /^tutun[!.]*$/i, 'Kendine gel!', true],
    [/^keep it down[!.]*$/i, /yerde tut/i, 'Sessiz ol!', true],
    [/^pipe down[!.]*$/i, /bastırın/i, 'Sesini kes!', true],
    [/^that does it[!.]*$/i, /bu işe yarıyor/i, 'Yeter artık!', true],
    [/^i'?ve had it[!.]*$/i, /^ben yaşadım/i, 'Canıma tak etti!', true],
    [/^hold your horses[.!]*$/i, /atlarınızı tutun/i, 'Acele etme, dur bakalım.', true],
    [/^mark my words[.!]*$/i, /sözlerimi işaretle/i, 'Sözümü unutma.', true],
    [/^take a hike[!.]*$/i, /yürüyüşe çıkın/i, 'Bas git!', true],
    [/^buzz off[!.]*$/i, /^vızıltı/i, 'Defol git!', true],
    [/^no sweat[.!]*$/i, /^ter yok/i, 'Sorun değil.', true],
    [/^on my way[!.]*$/i, /yolumun üzerinde/i, 'Yoldayım!', true],
    [/^hold everything[!.]*$/i, /her\s*şeyi tutun/i, 'Her şeyi durdurun!', true],
    [/^butt out[!.]*$/i, /dışarı çık/i, 'Burnunu sokma!', true],
    [/^are we there yet\?+$/i, /henüz orada mıyız/i, 'Daha varmadık mı?', true],
    [/^fat chance[!.]*$/i, /büyük şans/i, 'Çok beklersin!', true],
    [/^take it from me[.!]*$/i, /onu benden al/i, 'Bana güven.', true],
    [/^don'?t push it[.!]*$/i, /^itme[.!]*$/i, 'Zorlama.', true],
    [/^don'?t get ahead of yourself[.!]*$/i, /önüne geçme/i, 'Kendini fazla kaptırma.', true],
    [/^keep your guard up[.!]*$/i, /korumanızı yüksek/i, 'Gardını düşürme.', true],
    [/^(?:stop|quit) messing around[!.]*$/i, /ortalığı karıştırmayı bırak/i, 'Dalga geçmeyi bırak!', true],
    [/^(?:good|fair) point[.!]*$/i, /(?:iyi bir|adil) nokta/i, 'Haklısın.', true],
    [/^i'?m off[.!]*$/i, /^ben izinliyim[.!]*$/i, 'Ben çıkıyorum.', true],
    [/^is that so[?!.…]*$/i, /^böylece/i, (o) => (/(?:\.\.\.|…)$/.test(o) ? 'Öyle mi...' : 'Öyle mi?'), true],
    [/^is that right\?+$/i, /^bu doğru mu\?+$/i, 'Öyle mi?', true],
    [/^come at me[!.]*$/i, /bana gel/i, 'Gelsene bakalım!', true],
    [/^welcome back[.!]*$/i, /tekrar hoş ?geldin/i, (o) => (/!$/.test(o) ? 'Hoş geldin!' : 'Hoş geldin.'), true],
    [/^don'?t you dare[!.]*$/i, /cesaret etme/i, 'Sakın ha!', true],
    [/^not on my watch[!.]*$/i, /(?:gözetimimde|nöbetimde|saatimde)/i, 'Ben buradayken olmaz!', true],
    [/^fine by me[.!]*$/i, /bana göre (?:iyi|sorun|tamam)/i, 'Bana uyar.', true],
    [/^leave me alone[!.]*$/i, /yalnız bırak/i, (o) => (/!$/.test(o) ? 'Beni rahat bırak!' : 'Beni rahat bırak.'), true],
    [/^shut it[!.]*$/i, /kapat/i, 'Kes sesini!', true],
    [/^seriously\?+$/i, /^cidden\?+$/i, 'Cidden mi?', true],
    [/^seriously!+$/i, /^cidden!+$/i, 'Yok artık!', true],
    [/^leave it to me[!.]*$/i, /^onu bana bırak/i, (o) => (/!$/.test(o) ? 'Bana bırak!' : 'Bana bırak.'), true],
    [/^let'?s do this[!.]*$/i, /^ha?ydi bunu yapalım/i, 'Hadi yapalım şunu!', true],
    [/^yeah,? right[.!]*$/i, /^evet,? (?:doğru|tamam)/i, 'Hadi canım.', true],
    [/^thanks? (?:you )?for the (?:food|meal)[.!]*$/i, /(?:yemek|yemeğ)\S* için teşekkür/i, 'Eline sağlık!', true],
    [/^i'?m counting on you(?:,)? guys[.!]*$/i, /güveniyorum/i, 'Size güveniyorum.', true],
    // v3.0.6: 266 satırlık örnekte bulunan kalıp hataları
    [/^don'?t tell me[.…]+$/i, /^bana söyleme/i, 'Yoksa...', true],
    [/^you'?re going down[!.]*$/i, /aşağı gidiyorsun/i, 'İşin bitti!', true],
    [/^just you wait[!.]*$/i, /^sadece bekle/i, 'Görürsün sen!', true],
    [/^not so fast[!.]*$/i, /o kadar hızlı değil/i, 'Dur bakalım!', true],
    [/^is that all you'?ve got\?*$/i, /sahip olduğun/i, 'Tüm gücün bu mu?', true],
    [/^give me a break[.!]*$/i, /zaman ver|mola|\bara\b/i, 'Yapma ama!', true],
    [/^count me in[!.]*$/i, /dahil e/i, 'Ben de varım!', true],
    [/^i'?m out[.!]*$/i, /dışarıdayım/i, 'Ben yokum.', true],
    [/^sounds like a plan[.!]*$/i, /plana benziyor/i, 'Anlaştık.', true],
    [/^i'?ve got this[.!]*$/i, /bende var/i, 'Ben hallederim.', true],
    [/^i'?m on it[.!]*$/i, /üzerindeyim/i, 'Hemen hallediyorum.', true],
    [/^on it[!.]*$/i, /^işte[!.]*$/i, 'Hemen!', true],
    [/^roger(?: that)?[.!]*$/i, /^roger/i, 'Anlaşıldı.', true],
    [/^very well[.!]*$/i, /^çok iyi[.!]*$/i, 'Pekâlâ.', true],
    [/^oh,? well[.!]*$/i, /^oh,? iyi/i, 'Neyse.', true],
    [/^(?:this|that|it)(?:'s| is) (?:such )?a pain[.!]*$/i, /bir acı/i, 'Ne baş belası.', true],
    [/^nice one[!.]*$/i, /^güzel bir[!.]*$/i, 'Güzel!', true],
    [/^good job,? (?:everyone|everybody|guys)[.!]*$/i, /^herkese/i, 'Hepiniz iyi iş çıkardınız.', true],
    [/^don'?t die on me[!.]*$/i, /yüzümden ölme/i, 'Sakın ölme!', true],
    [/^hands off[!.]*$/i, /ellerinizi çekin/i, 'Çek ellerini!', true],
    [/^how dare you[!?.]*$/i, /nasıl cesaret/i, 'Bu ne cüret!', true],
    [/^don'?t get cocky[!.]*$/i, /beğenmişlik/i, 'Kendini bir şey sanma!', true],
    [/^take it easy[.!]*$/i, /^boş ?ver/i, 'Sakin ol.', true],
    [/^count on me[!.]*$/i, /^bana güvenin/i, 'Bana güven!', true],
    [/^that was close[.!]*$/i, /yakındı/i, 'Kıl payı kurtulduk.', true],
    [/^phew[.!]*$/i, /^vay be/i, 'Oh be.', true],
    [/^crap[!.]*$/i, /^saçmalık/i, 'Kahretsin!', true],
    [/^uh-oh[.!]*$/i, /^ah-ah/i, 'Eyvah.', true],
    [/^oops[.!]*$/i, /^hata[.!]*$/i, 'Hay aksi.', true],
    [/^pardon\?+$/i, /^bağışla/i, 'Efendim?', true],
    [/^excuse me\?+$/i, /^affedersin\?+$/i, 'Efendim?', true],
    [/^hold it[!.]*$/i, /^tut şunu/i, 'Dur!', true],
    [/^freeze[!.]*$/i, /^don[!.]*$/i, 'Kımıldama!', true],
    [/^come out[!.]*$/i, /^(?:dışarı )?çık(?:mak)?[!.]*$/i, 'Çık dışarı!', true],
    [/^it'?s just me[.!]*$/i, /sadece ben varım/i, 'Benim, sadece ben.', true],
    [/^come to think of it[.…]*$/i, /^gel bir düşün/i, 'Şimdi düşünüyorum da...', true],
    [/^so that'?s how it is[.!…]*$/i, /^işte böyle/i, 'Demek öyle.', true],
    [/^so that'?s what it was[.!…]*$/i, /^işte öyleydi/i, 'Demek buymuş.', true],
    [/^that explains it[.!]*$/i, /onu açıklıyor/i, 'Bu her şeyi açıklıyor.', true],
    [/^obviously[.!]*$/i, /^açıkça[.!]*$/i, 'Belli ki.', true],
    [/^not at all[.!]*$/i, /^hiç de bile/i, 'Hiç de değil.', true],
    [/^no way in hell[!.]*$/i, /cehennemde/i, 'Asla olmaz!', true],
    [/^fine[!.]+$/i, /^iyi[!.]+$/i, (o) => (/!/.test(o) ? 'Peki!' : 'Peki.'), true],
    [/^it'?s up to you[.!]*$/i, /size kalmış/i, 'Sana kalmış.', true],
    [/^your call[.!]*$/i, /^aramanız/i, 'Karar senin.', true],
    [/^none of your business[.!]*$/i, /^sizi ilgilendirmez/i, 'Seni ilgilendirmez.', true],
    [/^get down[!.]*$/i, /^aşağı in/i, 'Yere yat!', true],
    [/^say something[!.]*$/i, /söylemek/i, 'Bir şey söyle!', true],
    [/^break a leg[.!]*$/i, /bacağ/i, 'Bol şans!'],
    [/^laugh it up\b/i, /güle güle/i, (o, t) => t.replace(/^güle güle\b/i, 'Gül bakalım')],
    [/^what a steal[!.]*$/i, /hırsızlık/i, 'Ne kelepir!'],
    [/^don'?t rain on my parade[!.]*$/i, /yağmur/i, 'Keyfimi kaçırma!'],
    [/^what'?s the tea[?!.]*$/i, /çay/i, 'Ne var ne yok?'],
    [/^(?:it'?s\s+)?(?:gonna|going to) be lit[!.]*$/i, /aydınlat/i, 'Efsane olacak!'],
    [/^chop[- ]+chop[!.]*$/i, /doğra/i, 'Çabuk çabuk!'],
    [/^don'?t let it go to your head[!.]*$/i, /^(?!.*şımar).*$/i, 'Sakın şımarma.'],
    [/^you'?re up[.!]*$/i, /^(?!.*sıra).*$/i, 'Sıra sende.', true],
    [/^come on,\s*move it[!.]*$/i, /^(?!.*kıpırda).*$/i, 'Hadi, kıpırdayın!', true],
    [/^go to bed[.!]*$/i, /^yatmak/i, 'Yat artık.', true],
    [/^[Cc]all me ([A-Z][a-z]+)[.!]*$/, /çağır/i, (o) => 'Bana ' + /^call me ([A-Z][a-z]+)/i.exec(o)[1] + ' de.', true]
  ];

  // ---------------- Genel Google hataları ----------------

  // Kaynakta büyük harf yokken çıkan bağırma kelimeleri
  const TR_SHOUT_WORDS = new Set(['HAYIR', 'MERHABA', 'BEN', 'EVET', 'TAMAM', 'SEN', 'BİZ', 'NE', 'KİM', 'SELAM', 'OLMAZ', 'ASLA', 'DUR', 'BEKLE']);
  // Tek başına kalsa da mastar olmayan (isim) sözcükler
  const TR_LONE_INF_KEEP = /^(?:yemek|demek|ekmek|çakmak|kaymak|ırmak|parmak|kıymık|damak|yamak|toprak|yaprak|kulak|bıçak|ayak|yatak|tabak|kaşık|ekmek)$/i;
  // İki kelimeli "X etmek" kalıplarında emre çevrilebilen ilk kelimeler
  const TR_LIGHT_VERB_HEAD_RE = /^(?:devam|dikkat|acele|sabır|kontrol|yardım|teslim|sessiz|rahat|sakin)$/i;

  // Çok satırlı çeviride düzeltme satır satır yapılır; satır sayısı tutmazsa dokunulmaz.
  // (splitSentenceUnits "?\n" sonrasındaki satır sonunu yutar; iki konuşmacılı satır bozulmasın.)
  function perLine(o, out, fn) {
    const el = String(o).split('\n'), tl = String(out).split('\n');
    return el.length === tl.length ? tl.map((t, i) => fn(el[i], t)).join('\n') : out;
  }

  function trCapFirst(w) {
    return w.charAt(0).toLocaleUpperCase(TR) + w.slice(1).toLocaleLowerCase(TR);
  }

  // "Kenji?" → "Kenji mi?" olmasın: seslenme soru eki almaz
  function fixNameCall(e0, trU) {
    const nq = /^(?:(?:um|uh|hey|oh),?\s+)?(\p{Lu}\p{Ll}+(?:-\p{Ll}+)?)\?$/iu.exec(e0);
    if (!nq) return null;
    const re = new RegExp('^(\\s*)' + escapeRegExp(nq[1]) + "(?:['’]\\p{L}+)?\\s+m[ıiuü]\\?(\\s*)$", 'u');
    return re.test(trU) ? trU.replace(re, '$1' + nq[1] + '?$2') : null;
  }

  // Cümle kısa satır tablosunda varsa onun karşılığı (boşluklar korunur)
  function fromShortTable(e0, trU) {
    if (typeof dep.shortLineTr !== 'function' || !e0) return null;
    const hit = dep.shortLineTr(e0, /[¡¿ñáéíóú]/i.test(e0) ? 'es' : 'en', 'line');
    return hit ? leadingSpace(trU) + hit + trailingSpace(trU) : null;
  }

  // Tek başına kalan mastar ("Yatmak.", "Devam etmek.") → emir kipi ("Yat.", "Devam et.")
  function fixLoneInfinitive(enU, trU) {
    const e0 = String(enU || '').trim();
    const named = fixNameCall(e0, trU);
    if (named != null) return named;
    const table = fromShortTable(e0, trU);
    if (table != null) return table;
    const m = /^(\s*)([^.!?…\n]+?)([.!…]+\s*)$/.exec(trU);
    if (!m) return trU;
    const ws = m[2].trim().split(/\s+/);
    if (ws.length > 2) return trU;
    if (/^to\s/i.test(e0) || /^[¡¿]?[a-záéíóúñ]+(?:ar|er|ir)[?.]*$/i.test(e0)) return trU; // İngilizce "to …" ya da İspanyolca mastar
    const last = ws[ws.length - 1];
    const im = /^(\p{L}{2,}?)(mak|mek)$/u.exec(last);
    if (!im || TR_LONE_INF_KEEP.test(last) || TR_INF_NOUN_RE.test(last.toLocaleLowerCase(TR))) return trU;
    if (ws.length === 2 && !TR_LIGHT_VERB_HEAD_RE.test(ws[0])) return trU;
    ws[ws.length - 1] = im[1];
    return m[1] + ws.join(' ') + m[3];
  }

  // Her düzeltici (kaynak, çeviri, tür) → çeviri; sıra önemlidir
  const GENERAL_FIXES = [
    // "Yes, Captain!" → "Evet Kaptan!": hitaptan önceki virgül Türkçede de kalmalı
    function keepAddressComma(o, out) {
      if (!/^(?:yes|no|okay|ok|right|sure|thanks|thank you|sorry|hey|hi|morning|good morning|welcome)\s*,\s*\p{Lu}/iu.test(o)) return out;
      return out.replace(/^(Evet|Hayır|Tamam|Peki|Tabii|Doğru|Sağ ol|Teşekkürler|Teşekkür ederim|Özür dilerim|Üzgünüm|Hey|Merhaba|Selam|Günaydın|Hoş geldin|Hoş geldiniz) (?=\p{Lu})/u, '$1, ');
    },
    // "Who?" → "DSÖ?" (Dünya Sağlık Örgütü)
    function fixWhoAcronym(o, out) {
      return /\bDSÖ\b/.test(out) && !/\bWHO\b/.test(o) ? out.replace(/\bDSÖ\b/g, 'Kim') : out;
    },
    // kaynakta bağırma yokken "HAYIR", "MERHABA"
    function unshout(o, out) {
      if (/\b[A-ZÁÉÍÓÚÑ]{2,}\b/.test(o.replace(/\bOK\b/g, ''))) return out;
      return out.replace(/(^|[.!?…]\s+|\s)(\p{Lu}{2,})(?=$|[\s.,!?…])/gu, (all, pre, w) => {
        if (!TR_SHOUT_WORDS.has(w)) return all;
        const sentenceStart = pre === '' || /[.!?…]/.test(pre);
        return pre + (sentenceStart ? trCapFirst(w) : w.toLocaleLowerCase(TR));
      });
    },
    // "Well..." → "Kuyu..."
    function fixWellAsKuyu(o, out) {
      if (!/\bwell\b/i.test(o) || /\b(?:water|dig|bottom|deep|bucket|wells)\b/i.test(o)) return out;
      return out.replace(/(?<!\p{L})Kuyu(?!\p{L})(\s*)([?!.,…]*)/gu, (_, sp, p) => (p.includes('?') ? 'Eee' : p.includes('!') ? 'Peki' : 'Şey') + sp + p);
    },
    function joinHicbir(o, out) {
      return out.replace(/(?<!\p{L})([Hh])iç bir şey(?!\p{L})/gu, '$1içbir şey');
    },
    // "You there?" → "Oradasın?" (soru eki düşüyor) → "Orada mısın?"
    function restoreQuestionParticle(o, out) {
      if (!/\b(?:you|ya)\s+(?:there|here)\b/i.test(o)) return out;
      if (/^\W*(?:why|what|where|when|who|how)\b/i.test(o)) return out; // "Why are you here?" sorusu zaten soru
      return out.replace(/(?<!\p{L})(Orada|Burada|orada|burada)sın\?/gu, '$1 mısın?');
    },
    // "Can you help me?" → resmî "yardımcı olabilir misiniz?" yerine konuşma dili
    function casualHelp(o, out) {
      if (!/\bcan you help\b/i.test(o) || /\b(?:you guys|you all|y'all|everyone|sir|ma'am)\b/i.test(o)) return out;
      return out.replace(/yardımcı olabilir misiniz\?/g, 'yardım eder misin?');
    },
    // kaynaktaki isim yazımı korunur ("Marta" → "Martha", "Lucía" → "Lucia" olmasın)
    function keepSourceNameSpelling(o, out) {
      const norm = (w) => w.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/h/gi, '').toLowerCase();
      const srcNames = new Map();
      for (const w of o.match(/(?<!\p{L})\p{Lu}\p{Ll}{2,}(?!\p{L})/gu) || []) srcNames.set(norm(w), w);
      if (!srcNames.size) return out;
      return out.replace(/(?<!\p{L})\p{Lu}\p{Ll}{2,}(?!\p{L})/gu, (w) => {
        const n = norm(w);
        const src = srcNames.get(n);
        return src && src !== w && n.length >= 3 && !/[ıİşŞğĞçÇöÖüÜ]/.test(w) ? src : w;
      });
    },
    // İspanyolca "¿Por qué...?" → "Çünkü?" yerine "Neden?"
    function fixPorQue(o, out) {
      if (!/por\s+qu[eé]/i.test(o) || !/\?/.test(o)) return out;
      return out.replace(/(?<!\p{L})([Çç])ünkü(?!\p{L})/gu, (_, c) => (c === 'Ç' ? 'Neden' : 'neden'));
    },
    // "3.." gibi çift nokta (üç nokta değil)
    function fixDoubleDot(o, out) {
      return out.replace(/(?<![.\d]\.)(\d|\p{L})\.\.(?!\.)/gu, '$1.');
    },
    // "12:47 a.m." → "00:47"
    function fixMidnight(o, out) {
      const am = /\b12:(\d\d)\s*a\.?m\.?/i.exec(o);
      return am ? out.replace(new RegExp('\\b12:' + am[1] + '\\b'), '00:' + am[1]) : out;
    },
    // tek harfli baş harf ("Signed, C." → "Ç." olmasın)
    function keepInitial(o, out) {
      const ini = /(?:^|[\s,])([A-Z])\.\s*$/.exec(o);
      if (!ini) return out;
      return out.replace(/((?:^|[\s,]))(\p{Lu})\.(\s*)$/u, (all, pre, l, sp) => (l === ini[1] ? all : pre + ini[1] + '.' + sp));
    },
    function fixLoneInfinitives(o, out, kind) {
      if (!isTextKind(kind)) return out;
      if (out.includes('\n')) return perLine(o, out, (e, t) => GENERAL_FIXES_BY_NAME.fixLoneInfinitives(e, t, kind));
      const enU = splitSentenceUnits(o), trU = splitSentenceUnits(out);
      if (trU.length && enU.length === trU.length) return trU.map((u, i) => fixLoneInfinitive(enU[i], u)).join('');
      return trU.length === 1 ? fixLoneInfinitive(o, out) : out;
    }
  ];
  const GENERAL_FIXES_BY_NAME = Object.fromEntries(GENERAL_FIXES.map((f) => [f.name, f]));

  function fixGeneralGtx(o, out, kind) {
    return GENERAL_FIXES.reduce((acc, fix) => fix(o, acc, kind), out);
  }

  // Kalıp ve kelime düzeltmeleri (genel düzeltmelerden sonra, kurtarmalardan önce)
  const SPECIFIC_FIXES = [
    // "Okay" → "Tamam aşkım"
    function dropTamamAskim(o, out) {
      if (!/\bokay\b/i.test(o) || /\b(?:love|honey|babe|baby|darling|sweetheart|dear)\b/i.test(o) || !/\btamam\s+aşkım\b/i.test(out)) return out;
      return out.replace(/\b(t)amam\s+aşkım\b/gi, (_, t) => (t === 'T' ? 'Tamam' : 'tamam'));
    },
    // "Bring it on!" → "Onu getirmek!"
    function fixBringItOn(o, out) {
      if (!/\bbring it on\b/i.test(o) || !/\bonu getirmek\b/i.test(out)) return out;
      return out.replace(/(^|[.!?\n]\s*)onu getirmek([!.]*)/gi, (_, pre, punc) => pre + (punc.includes('?') ? 'Gelsin mi?' : 'Gelsin bakalım!'));
    },
    // "...already?" sorusu → "Zaten ... mı?" yerine "Şimdiden"
    function alreadyAsSoon(o, out) {
      if (!/\balready\b/i.test(o) || !/\?/.test(o) || !/^zaten\b/i.test(out)) return out;
      if (!/\b(?:mı|mi|mu|mü)(?:s[ıiuü]n(?:[ıiuü]z)?|y[ıiuü][mz]|yd[ıiuü]|lar|ler)?\b/i.test(out)) return out;
      return out.replace(/^Zaten\b/, 'Şimdiden').replace(/^zaten\b/, 'şimdiden');
    },
    // "abi/abla" Türkçe kelime: kesme işareti almaz (Abla'yı → Ablayı)
    function dropAbiApostrophe(o, out) {
      return out.replace(/(?<!\p{L})([Aa]bi|[Aa]bla)['’](?=\p{Ll})/gu, '$1');
    },
    // "you guys" → "beyler" yerine "çocuklar"
    function guysAsCocuklar(o, out) {
      if (!/\bguys\b/i.test(o) || /\b(?:gentlemen|boys|men|sirs?)\b/i.test(o)) return out;
      return out.replace(/\bbeyler\b/g, 'çocuklar').replace(/\bBeyler\b/g, 'Çocuklar');
    },
    // tek kişiye "Don't ...": "-mayın/-meyin, Kendinizi" → "-ma/-me, Kendini"
    function singularDont(o, out, kind) {
      if (kind === 'sign' || !/^don'?t\b/i.test(o) || /\b(?:guys|everyone|everybody|all|y'?all|both|you two|people|men|ladies|gentlemen)\b/i.test(o)) return out;
      return out
        .replace(/(\p{L}+?)(ma|me)y[ıi]n(?=[\s.!?,…]|$)/gu, '$1$2')
        .replace(/(?<!\p{L})([Kk])endinizi(?!\p{L})/gu, '$1endini')
        .replace(/(?<!\p{L})([Kk])endinize(?!\p{L})/gu, '$1endine');
    },
    // çevrilmeden kalan "moron"
    function translateMoron(o, out) {
      if (!/\bmorons?\b/i.test(o)) return out;
      return out.replace(/\b([Mm])oron(lar)?\b/g, (_, m, l) => (m === 'M' ? 'Salak' : 'salak') + (l || ''));
    }
  ];
  const SPECIFIC_FIXES_BY_NAME = Object.fromEntries(SPECIFIC_FIXES.map((f) => [f.name, f]));

  // Bilinen kalıbın yanlış çevirisi bulunursa doğru karşılık; yoksa null
  function phraseRescue(o, out, kind) {
    const outLc = out.toLocaleLowerCase(TR);
    for (const [enRe, trRe, repl, dialogueOnly] of GTX_PHRASE_RESCUES) {
      if (dialogueOnly && kind === 'sign') continue;
      if (enRe.test(o) && trRe.test(outLc)) return typeof repl === 'function' ? repl(o, out) : repl;
    }
    return null;
  }

  function fixImperatives(o, out, kind) {
    if (kind === 'sign') return out;
    if (out.includes('\n')) return perLine(o, out, (e, t) => fixImperatives(e, t, kind));
    const enUnits = splitSentenceUnits(o);
    const trUnits = splitSentenceUnits(out);
    if (enUnits.length > 0 && enUnits.length === trUnits.length) {
      return trUnits.map((seg, i) => fixImperativeInfinitiveSeg(enUnits[i], seg)).join('');
    }
    return enUnits.length === 1 ? fixImperativeInfinitiveSeg(o, out) : out;
  }

  function fixKnownGtxBlunders(orig, tr, kind) {
    const o = String(orig || '').trim();
    if (!o || !tr) return tr;
    let out = fixGeneralGtx(o, String(tr), kind);
    out = SPECIFIC_FIXES.reduce((acc, fix) => fix(o, acc, kind), out);
    const rescued = phraseRescue(o, out, kind);
    return rescued != null ? rescued : fixImperatives(o, out, kind);
  }

  // Google çıktısını temizler; orig verilmişse (ve bağlam satırı değilse) bilinen hataları düzeltir
  // opts.gemini: Gemini çıktısı. Google için yazılmış bağlamsız düzeltmeler doğru Türkçeyi bozar
  // ("Emin misin?" → "Tabii?", "Endişelenmeyin" → "Endişelenme"); yalnızca biçim düzeltmeleri uygulanır.
  function postprocessTr(text, keepNewlines, orig, kind, opts) {
    let s = dep.decodeEntities(text)
      .replace(/[​-‍﻿]/g, '')
      .replace(/\r/g, '')
      .replace(/[ \t]+([,!?;:])/g, '$1')
      .replace(/([^\d.\s])\s+\./g, '$1.')
      .replace(/♪\s*/g, '♪ ');
    s = keepNewlines
      ? s.split('\n').map((x) => x.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n')
      : s.replace(/\s+/g, ' ').trim();
    if (orig && /^♪/.test(String(orig).trim()) && s && !/^♪/.test(s)) s = '♪ ' + s;
    if (orig && kind !== 'ctx') s = opts && opts.gemini ? fixGeminiSafe(String(orig).trim(), s) : fixKnownGtxBlunders(orig, s, kind);
    return s;
  }

  function fixGeminiSafe(o, out) {
    const f = Object.assign({}, GENERAL_FIXES_BY_NAME, SPECIFIC_FIXES_BY_NAME);
    return [f.fixWhoAcronym, f.fixWellAsKuyu, f.joinHicbir, f.fixPorQue, f.fixDoubleDot, f.dropAbiApostrophe]
      .reduce((acc, fix) => fix(o, acc), out);
  }

  // ---------------- Gemini: sözlük ve sağlamlık ----------------

  const GLOSSARY_LINE_MAX = 120;
  const GLOSSARY_MAX_CHARS = 3000;

  // "Kaynak = Hedef" satırının küçük harfli sol tarafı
  function glossaryLhs(line) {
    const m = /^(.+?)\s*(?:=>|->|=)/.exec(String(line || '').trim());
    return (m ? m[1] : String(line || '')).trim().toLowerCase();
  }

  // Eski sözlüğe yalnızca yeni terimleri ekler; aynı terimde eski satır kazanır
  function mergeGlossaryText(oldText, freshText) {
    const oldLines = String(oldText || '').split(/\r?\n/).map((x) => x.replace(/\s+$/, '')).filter((x) => x.trim());
    if (!oldLines.length) return String(freshText || '');
    const have = new Set(oldLines.map(glossaryLhs).filter(Boolean));
    const add = [];
    for (const line of String(freshText || '').split(/\r?\n/)) {
      const t = line.trim();
      const k = t && glossaryLhs(t);
      if (!k || have.has(k)) continue;
      have.add(k);
      add.push(t);
    }
    return oldLines.concat(add).join('\n');
  }

  // Yazı aileleri ayrı ayrı denetlenir: kaynakta Kiril olması çıktıdaki Çince karakteri aklamaz
  const FOREIGN_SCRIPTS = [
    /[\u0370-\u03FF\u1F00-\u1FFF]/u,                                   // Yunan
    /[\u0400-\u04FF\u0500-\u052F]/u,                                   // Kiril
    /[\u0590-\u05FF]/u,                                                // İbrani
    /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/u,          // Arap
    /[\u0900-\u097F]/u,                                                // Devanagari
    /[\u0E00-\u0E7F]/u,                                                // Tay
    /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]/u,                       // Hangul
    /[\u3000-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\uFF00-\uFFEF\u{20000}-\u{2FFFF}]/u // Çince/Japonca, tam genişlik
  ];
  const newForeignScript = (o, t) => FOREIGN_SCRIPTS.some((re) => re.test(t) && !re.test(o));

  // Gemini yanıtı bozuk görünüyorsa true (boş, JSON sızıntısı, aşırı uzun, çevrilmemiş, konuşmacılar birleşmiş)
  const SAME_IN_TR = new Set(('hey oh ah aah ahh ha haha hah huh hmm hm wow ok okay yay ugh eh uh um uhh umm whoa ooh ow ' +
    'ouch yo yeah yep nope bye hi').split(' '));
  function isSuspiciousTranslation(orig, tr) {
    const o = String(orig || '').trim();
    const t = String(tr || '').trim();
    if (!o || !t) return true;
    if (/context_before|context_after|\{"i"\s*:/.test(t)) return true;
    // Gemini bazen ı/ş/ğ yerine Çince ya da başka yazıdan bir karakter koyar ("bakı嗎yorum");
    // kaynakta o yazı yoksa satır bozuk sayılır ve yeniden sorulur
    if (newForeignScript(o, t)) return true;
    if (/\uFFFD/.test(t) && !/\uFFFD/.test(o)) return true;
    if (o.length >= 4 && t.length > Math.max(160, o.length * 4)) return true;
    // Kaynakla aynı çeviri: ünlem olmayan en az 3 İngilizce kelime varsa çevrilmemiş sayılır.
    // "Hey, hey, hey!" ya da "Oh, wow, Hina!" Türkçede de aynı yazılır; bunları reddetmek boşuna istek harcar.
    const enWords = (o.toLowerCase().match(/[a-z']{2,}/g) || []).filter((w) => !SAME_IN_TR.has(w));
    if (enWords.length >= 3 && t.toLowerCase() === o.toLowerCase()) return true;
    const speakerLines = o.split('\n').filter((l) => /^[-–—]\s*\S/.test(l.trim())).length;
    return speakerLines >= 2 && !t.includes('\n');
  }

  // Paket kayması: Gemini bazen bir satırı atlayıp ya da ikisini birleştirip sonraki çevirileri bir satır
  // kaydırır ve numaraları yine doğru yazar ("Neyi?" bir önceki soruya düşer). Satır başına ucuz işaretler
  // (soru, ünlem, sayılar, uzunluk) yerinde ve bir satır kaymış hâlde karşılaştırılır; paketin bir
  // bölümünde kaymış hâl açıkça daha iyi uyuyorsa puan döner. Referans çevirilerde (1453 pencere)
  // yanlış alarm 0, kaymış pencerelerin %97'si yakalandı (eşik 3).
  const ALIGN_SUSPECT = 3;
  function alignMismatch(en, tr) {
    if (tr == null || tr === '') return 0;
    let m = 0;
    if (/\?\s*["”»)\]]*$/.test(en) !== /\?/.test(tr)) m += 1;
    if (/!\s*["”»)\]]*$/.test(en) !== /!/.test(tr)) m += 0.5;
    if ((en.match(/\d+/g) || []).join(',') !== (tr.match(/\d+/g) || []).join(',')) m += 1.5;
    const r = (tr.length + 5) / (en.length + 5);
    if (r < 0.45 || r > 2.2) m += 1;
    return m;
  }
  function alignSuspect(enArr, trArr) {
    const n = enArr.length;
    if (n < 6) return 0;
    const en = enArr.map((x) => String(x || ''));
    const tr = trArr.map((x) => (x == null ? null : String(x)));
    const c0 = en.map((e, k) => alignMismatch(e, tr[k]));
    let best = 0;
    for (const s of [1, -1]) {
      // Kayma paketin sonuna (k azalan) ya da başına (k artan) kadar sürebilir
      for (const order of [-1, 1]) {
        let gain = 0, bad = 0;
        for (let step = 0; step < n; step++) {
          const k = order < 0 ? n - 1 - step : step;
          const j = k - s;
          if (j < 0 || j >= n || tr[k] == null || tr[j] == null) continue;
          gain += c0[k] - alignMismatch(en[k], tr[j]);
          if (c0[k] > 0) bad++;
          if (gain > best && bad >= 3) best = gain;
        }
      }
    }
    return best;
  }

  const api = {
    isAllCapsEnglish, normalizeAllCapsEnglish, escapeRegExp, applyGlossaryToSource, DEFAULT_TERM_PAIRS, withDefaultTermPairs,
    preprocessForGtx, isBareEnglishImperative, fixImperativeInfinitiveSeg, splitSentenceUnits, GTX_PHRASE_RESCUES, TR_SHOUT_WORDS,
    TR_LONE_INF_KEEP, trCapFirst, fixLoneInfinitive, fixGeneralGtx, fixKnownGtxBlunders, postprocessTr,
    glossaryLhs, mergeGlossaryText, isSuspiciousTranslation, alignSuspect, ALIGN_SUSPECT, GLOSSARY_LINE_MAX, GLOSSARY_MAX_CHARS
  };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(
  typeof globalThis !== 'undefined' ? globalThis : this,
  typeof module === 'object' && module && module.exports
    ? Object.assign({}, require('./subtitles.js'), require('./short-lines.js'), require('./idioms.js'))
    : null
);
