// names.js: bölümdeki özel adları bulur ve çeviride korur.
// Google "Hope" → "Umut" gibi isimleri çevirir, "Silver Hand" gibi çok kelimeli adları her satırda
// farklı çevirir ("Gümüş El", "Gümüş Elin"...). Bunlar bulunup satır gönderilirken korunur.
(function (root, nodeDeps) {
  'use strict';

  // Bağımlılıklar çağrı anında çözülür: lines.js (splitSpeakerLabel), tr-text.js (splitSentenceUnits, escapeRegExp)
  const dep = nodeDeps || root;
  const words = (list) => new Set(list.join(',').split(','));

  // ---------------- Tek kelimelik isimler ----------------

  // Büyük harfle yazılsa da isim sayılmayan sözcükler
  const NAME_STOP = words([
    // zamirler, kısaltmalar
    'I,Im,Ill,Ive,Id,OK,Okay,TV',
    // unvanlar, hitaplar
    'Mr,Mrs,Ms,Miss,Mister,Dr,Sir,Madam,Lady,Lord,King,Queen,Prince,Princess,Master,Teacher',
    'Sensei,Senpai,Captain,Commander,General,Sergeant,Doctor,Professor,Boss,Chief,Hero,Heroine,Demon,Devil,Saint,Holy',
    'Coach,Detective,Officer,Inspector,Principal,Nurse,Agent,Lieutenant,Colonel,Major,Mayor,President,Director,Manager,Judge,Chef',
    'Commissioner,Sheriff,Knight,Witch,Wizard,Maid,Butler,Madame,Señor,Señora,Señorita,Don,Doña',
    // aile
    'Mom,Mommy,Mother,Mama,Dad,Daddy,Father,Papa,Brother,Sister,Bro,Sis,Grandma,Grandpa,Granny,Grandmother,Grandfather',
    'Uncle,Auntie,Aunt',
    // inanç, yer, dil
    'God,Gods,Goddess,Heaven,Hell,Earth,Christmas,English,Japanese,Japan,America,American,Europe',
    'North,South,East,West,Guild,Academy,Kingdom,Empire,Church,Temple,Dungeon,Magic',
    // günler, aylar
    'Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday,January,February,March,April,May,June,July,August',
    'September,October,November,December',
    // ünlemler, selamlar
    'Yes,No,Oh,Hey,Well,What,Why,How,Who,Where,When,Please,Thanks,Thank,Sorry,Wait,Stop,Come,Look,Huh,Hmm',
    'Ah,Uh,Um,Wow,Damn,Jeez,Geez,Man,Dude,Goodbye,Hello,Hi,Bye,Morning,Night,Alright,Seriously,Really,Guys,Everyone,Everybody',
    // işlev sözcükleri
    'Big,Little,Old,Young,The,And,But,You,We,They,He,She,It,My,Your,Our,His,Her,Their,This,That,Leydi,Abi,Abla',
    'Can,Just,Let,Lets,Dont,Not,Maybe,Honestly,Actually,Then,So,If,Is,Are,Was,Were,Do,Does,Did,Will,Would,Should,Could',
    'Have,Has,Had,There,Here,Now,Still,Even,Also,All,Any,Some,Every,Never,Always,Only,One,Two'
  ]);
  // Önündeki sözcük bunlardan biriyse ("the Tower", "in Tokyo") kelime kişi adı değildir
  const NAME_ART_RE = /^(?:the|a|an|my|your|our|his|her|their|its|this|that|these|those|in|to|from|at|of|on|into|across|near|toward|towards|for)$/i;

  const isNameShaped = (t) => /^[A-Z][a-z]{2,}$/.test(t);
  const isCapWord = (t) => /^[A-Z][a-z]/.test(t) && t !== 'I';
  const skipsNames = (kind) => kind === 'sign' || kind === 'lyric';

  function lineBody(line) {
    const str = String(line || '');
    const lab = dep.splitSpeakerLabel(str);
    return lab ? lab.body : str; // "Yuki: Can you…" → etiketten sonraki ilk kelime isim sayılmasın
  }

  // Cümle ortasındaki tek başına büyük harfli kelimeleri sayar; komşusu da büyük harfliyse
  // (çok kelimeli ad) ya da önünde tanımlık varsa kelime yasaklanır
  function scanNameTokens(toks, cand, banned) {
    for (let j = 1; j < toks.length; j++) {
      const t = toks[j];
      if (!isNameShaped(t) || NAME_STOP.has(t)) continue;
      const capNeighbour = (j > 1 && isCapWord(toks[j - 1])) || (toks[j + 1] && isCapWord(toks[j + 1]));
      if (capNeighbour || NAME_ART_RE.test(toks[j - 1])) { banned.add(t); continue; }
      cand.set(t, (cand.get(t) || 0) + 1);
    }
  }

  // Dönüş: isimlerin Set'i; .counts (isim → sayı) ve .phrases (çok kelimeli adlar) alanlarıyla
  function detectEpisodeNames(uniq, kinds) {
    const cand = new Map();
    const banned = new Set();
    (uniq || []).forEach((line, i) => {
      if (skipsNames(kinds && kinds[i])) return;
      if (!/[a-z]/.test(String(line || ''))) return;
      for (const unit of dep.splitSentenceUnits(lineBody(line))) {
        scanNameTokens(unit.match(/[A-Za-z][A-Za-z'’]*/g) || [], cand, banned);
      }
    });
    const out = new Set();
    out.counts = new Map();
    for (const [t, n] of cand) {
      if (banned.has(t)) continue;
      out.add(t);
      out.counts.set(t, n);
    }
    out.phrases = detectEpisodePhrases(uniq, kinds);
    return out;
  }

  // ---------------- Çok kelimeli özel adlar ("Silver Hand", "Ashen Wastes") ----------------
  // Bölümde en az iki kez geçen, cümle ortasında da görülen 2–3 kelimelik adlar İngilizce bırakılır.

  const PHRASE_STOP = words([
    'I,Your,My,His,Her,Our,Their,The,A,An,And,Or,Of,Oh,Hey,Yes,No,OK,Okay,Highness,Majesty,Excellency,Grace,Honor',
    'Mr,Mrs,Ms,Miss,Dr,Sir,Madam,Lady,Lord,Big,Little,New,Year,Christmas,Eve,Halloween,Valentine,Happy,Merry,Good,Thank,Thanks',
    'Monday,Tuesday,Wednesday,Thursday,Friday,Saturday,Sunday,January,February,March,April,May,June,July,August',
    'September,October,November,December,God,Dear,Please,Long,Live,So,This,That,Is,Are,Was,Not,Do,Did,Can,Will,Just,Let'
  ]);
  // Genel yer ve zaman adları ("Faculty Room", "Main Gate" değil ama "Platform", "Day") ad sayılmaz
  const PHRASE_COMMON_TAIL = words([
    'Room,Floor,Hall,Station,Platform,Street,Avenue,Road,School,Hospital,Office,Club,Class,Library,Park,Shop,Store,Cafe',
    'Restaurant,Building,Entrance,Exit,Gym,Kitchen,Bathroom,Classroom,Infirmary,Rooftop,Corridor,Day,Night,Morning,Week',
    'Festival,Exam,Test,Team,Meeting,Council,Committee,Department,Area,Zone,Section,Level,Chapter,Episode,Part,Bus,Train,Line'
  ]);
  // Unvanla başlayan adlar ("Professor Okada", "Princess Aria") unvanıyla çevrilsin
  const PHRASE_TITLE_HEAD = words([
    'Professor,Detective,Princess,Prince,Doctor,General,Captain,Commander,Officer,Master,Teacher,King,Queen,Coach,Principal',
    'Headmaster,Sergeant,Lieutenant,Colonel,Major,Chief,Agent,Inspector,Mayor,President,Director,Judge,Sheriff,Saint,Brother',
    'Sister,Uncle,Aunt,Auntie,Grandma,Grandpa,Mister,Madame,Sensei,Senpai,Emperor,Empress,Duke,Duchess,Count,Countess,Baron,Knight',
    'Father,Mother'
  ]);
  const PHRASE_MIN_COUNT = 2;
  const PHRASE_MAX = 40;

  // Başlık biçimindeki satırlar ("The Boy Who Forged the Sky") ad sayımına katılmaz
  function isTitleCaseUnit(toks) {
    const big = toks.filter((t) => t.length >= 3);
    return big.length >= 3 && big.every((t) => /^[A-Z]/.test(t) || /^(?:the|and|for|from|with|into|over|under)$/.test(t));
  }

  const isPhraseWord = (t) => isNameShaped(t) && !PHRASE_STOP.has(t);

  // toks[j]'den başlayan 3 ya da 2 kelimelik ad; yoksa null
  function phraseAt(toks, j) {
    for (const n of [3, 2]) {
      const w = toks.slice(j, j + n);
      if (w.length < n || !w.every(isPhraseWord)) continue;
      if (PHRASE_COMMON_TAIL.has(w[n - 1]) || PHRASE_TITLE_HEAD.has(w[0])) continue;
      if (toks[j + n] && /^[A-Z][a-z]/.test(toks[j + n])) continue; // daha uzun bir adın parçası
      if (j > 0 && isPhraseWord(toks[j - 1])) continue;
      return w.join(' ');
    }
    return null;
  }

  function detectEpisodePhrases(uniq, kinds) {
    const cnt = new Map(), mid = new Set();
    (uniq || []).forEach((line, i) => {
      const kind = kinds && kinds[i];
      if (kind === 'lyric') return;
      for (const unit of lineBody(line).split(/(?<=[.!?…:;])\s+|\n|,\s*/)) {
        const toks = unit.match(/[A-Za-z][A-Za-z'’]*/g) || [];
        if (isTitleCaseUnit(toks)) continue;
        for (let j = 0; j < toks.length; j++) {
          const key = phraseAt(toks, j);
          if (!key) continue;
          cnt.set(key, (cnt.get(key) || 0) + 1);
          if (j > 0 || kind === 'sign') mid.add(key);
        }
      }
    });
    const out = [];
    for (const [k, n] of cnt) if (n >= PHRASE_MIN_COUNT && mid.has(k)) out.push(k);
    return out.sort((a, b) => b.length - a.length).slice(0, PHRASE_MAX);
  }

  // ---------------- Yer tutucular ----------------

  const PHRASE_PH_HEADS = ['Zorv', 'Kelt', 'Brax', 'Dovr', 'Quen', 'Vosk'];

  // Adın son hecesini taşıyan uydurma kelime: "Silver Hand" → "Zorvand"
  function phrasePlaceholder(phrase, k) {
    const last = phrase.split(' ').pop().toLowerCase();
    const m = last.match(/[aeiouy][^aeiouy]*$/);
    // sonu "s" olan yer tutucuyu Google çoğul sanıyor ("Zorves" → "Zorveler"), "s" atılır
    const tail = m ? m[0].replace(/^y/, 'i').replace(/s+$/, '') : 'a';
    return PHRASE_PH_HEADS[k % PHRASE_PH_HEADS.length] + (tail || 'a');
  }

  // Satırdaki adları yer tutucuyla değiştirir: { text, map: [[yer tutucu, ad]] } ya da null
  function protectPhrases(text, kind, phrases) {
    if (!phrases || !phrases.length || kind === 'lyric') return null;
    let s = String(text || '');
    const map = [];
    for (const p of phrases) {
      if (map.length >= PHRASE_PH_HEADS.length) break;
      // ardından Büyük Harfli kelime geliyorsa başlıktır ("The Ninth Seal Breaks"): dokunma
      const re = new RegExp('(?<![A-Za-z])' + dep.escapeRegExp(p) + '(?![A-Za-z])(?!\\s+[A-Z][a-z])', 'g');
      if (!re.test(s)) continue;
      const ph = phrasePlaceholder(p, map.length);
      s = s.replace(re, ph);
      map.push([ph, p]);
    }
    return map.length ? { text: s, map } : null;
  }

  // Yer tutucuları adla değiştirir, Türkçe eki kesme işaretiyle ayırır ("Zorvand'den" → "Silver Hand'den").
  // Bir yer tutucu çeviride kaybolduysa null (satır eski yolla çevrilir).
  function restorePhrases(tr, map) {
    let t = String(tr || '');
    for (const [ph, p] of map) {
      const esc = dep.escapeRegExp(ph);
      if (!new RegExp(esc, 'i').test(t)) return null;
      t = t.replace(new RegExp(esc + "(?:[’']?)(\\p{Ll}*)", 'giu'), (m, suf) => p + (suf ? "'" + suf : ''));
    }
    return t;
  }

  // ---------------- Satırdaki isimler ----------------

  const NAME_PH_HEADS = ['Zorv', 'Kelt', 'Brax', 'Dovr'];

  function namesInLine(text, names) {
    const found = [];
    if (!names || !names.size) return found;
    for (const t of String(text || '').match(/[A-Z][a-z]{2,}/g) || []) {
      if (names.has(t) && !found.includes(t)) found.push(t);
    }
    return found;
  }

  const api = {
    NAME_STOP, NAME_ART_RE, detectEpisodeNames, PHRASE_STOP, PHRASE_COMMON_TAIL, PHRASE_TITLE_HEAD, isTitleCaseUnit,
    detectEpisodePhrases, PHRASE_PH_HEADS, phrasePlaceholder, protectPhrases, restorePhrases, NAME_PH_HEADS, namesInLine
  };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(
  typeof globalThis !== 'undefined' ? globalThis : this,
  typeof module === 'object' && module && module.exports ? Object.assign({}, require('./lines.js'), require('./tr-text.js')) : null
);
