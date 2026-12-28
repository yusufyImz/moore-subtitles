// short-lines.js: sık geçen kısa satırlar ve ünlemler için hazır Türkçe karşılıklar.
// Google bu satırları bağlamsız yanlış çevirir ("Right!" → "Sağ!", "Who?" → "DSÖ?",
// "¿Por qué?" → "Çünkü?"), bu yüzden satırın tamamı tabloda varsa motora hiç gitmez.
// Tabela ve şarkı satırlarına dokunulmaz.
(function (root) {
  'use strict';

  // Değer: düz metin ya da noktalamaya göre { e: ünlem, d: nokta/yok/üç nokta, q: soru }.
  // Anahtarlar küçük harf; aksanlı yazılmış satırlar aksansız da aranır ("Touché" → "touche").
  const SHORT_EN = {
    // onay, ret, cevap
    'right': { e: 'Tamam', d: 'Doğru', q: 'Değil mi' },
    'all right': { e: 'Tamam', d: 'Tamam', q: 'Tamam mı' },
    'alright': { e: 'Tamam', d: 'Tamam', q: 'Tamam mı' },
    'okay': { e: 'Tamam', d: 'Tamam', q: 'Tamam mı' },
    'ok': { e: 'Tamam', d: 'Tamam', q: 'Tamam mı' },
    'yes': { e: 'Evet', d: 'Evet', q: 'Efendim' },
    'yeah': { e: 'Evet', d: 'Evet', q: 'Efendim' },
    'yep': 'Evet',
    'no': { e: 'Hayır', d: 'Hayır', q: 'Hayır mı' },
    'nope': 'Yok',
    'fine': 'Peki',
    'sure': { d: 'Tabii', e: 'Tabii', q: 'Emin misin' },
    'sure thing': 'Tabii ki',
    'of course': 'Elbette',
    'exactly': 'Aynen',
    'indeed': 'Aynen',
    'deal': { e: 'Anlaştık', d: 'Anlaştık', q: 'Anlaştık mı' },
    'possible': 'Olabilir',
    'positive': { d: 'Kesinlikle', e: 'Kesinlikle', q: 'Emin misin' },
    'not yet': 'Henüz değil',
    'not really': 'Pek sayılmaz',
    'sort of': 'Sayılır',
    'kind of': 'Sayılır',
    'kinda': 'Sayılır',
    'me too': 'Ben de',
    'mine': 'Benim',
    'barely': 'Zar zor',
    'no way': { e: 'Olamaz', d: 'Olmaz', q: 'Yok artık' },
    'not a chance': 'İmkânı yok',
    'as if': 'Çok beklersin',
    'in your dreams': 'Rüyanda görürsün',
    'yeah, right': 'Tabii, tabii',
    'yeah right': 'Tabii, tabii',
    'sure, jan': 'Tabii, inandım',
    'mm-hmm': 'Hı-hı',
    'mhm': 'Hı-hı',
    'uh-huh': 'Hı-hı',
    'nuh-uh': 'Iıh',
    'uh-uh': 'Iıh',

    // anlama, emir alma
    'gotcha': { e: 'Yakaladım', d: 'Anladım', q: 'Anladın mı' },
    'got it': { e: 'Anladım', d: 'Anladım', q: 'Anladın mı' },
    'understood': { e: 'Anlaşıldı', d: 'Anlaşıldı', q: 'Anlaşıldı mı' },
    'i see': 'Anladım',
    'roger': 'Anlaşıldı',
    'roger that': 'Anlaşıldı',
    'copy': 'Anlaşıldı',
    'copy that': 'Anlaşıldı',
    'yes, sir': 'Emredersiniz',
    'yes sir': 'Emredersiniz',
    'on it': 'Hallediyorum',
    'say less': 'Anladım, fazla söze gerek yok',

    // soru sözcükleri
    'what': 'Ne',
    'who': 'Kim',
    'why': 'Neden',
    'where': 'Nerede',
    'how': 'Nasıl',
    'when': 'Ne zaman',
    'why not': 'Neden olmasın',
    'what is it': 'Ne oldu',
    "what's wrong": 'Ne oldu',
    'what happened': 'Ne oldu',
    'says who': 'Kim demiş',
    'so what': 'Ne olmuş yani',
    'and': { q: 'Ee' },
    'so': { q: 'Ee' },
    'now': { q: 'Şimdi mi' },
    'you': { q: 'Sen mi' },
    'me': { q: 'Ben mi' },
    'you there': { q: 'Orada mısın' },
    'are you there': { q: 'Orada mısın' },
    'anyone': { d: 'Herhangi biri', e: 'Herhangi biri', q: 'Kimse yok mu' },
    'anybody': { d: 'Herhangi biri', e: 'Herhangi biri', q: 'Kimse yok mu' },
    'nothing': { d: 'Bir şey yok', e: 'Hiçbir şey', q: 'Hiçbir şey mi' },
    'really': { e: 'Gerçekten', d: 'Gerçekten', q: 'Gerçekten mi' },
    'seriously': { e: 'Cidden', d: 'Cidden', q: 'Cidden mi' },
    'are you okay': 'İyi misin',
    'you okay': 'İyi misin',
    'are you all right': 'İyi misin',

    // durum sözcükleri
    'asleep': { e: 'Uyuyordum', d: 'Uyuyordum', q: 'Uyuyor mu' },
    'ready': { e: 'Hazırım', d: 'Hazırım', q: 'Hazır mısın' },
    'born ready': 'Doğuştan hazırım',
    'nervous': { e: 'Heyecanlıyım', d: 'Heyecanlıyım', q: 'Heyecanlı mısın' },
    'alive': { e: 'Yaşıyor', d: 'Yaşıyor', q: 'Yaşıyor mu' },
    'hungry': { q: 'Acıktın mı', d: 'Acıktım', e: 'Acıktım' },
    'totally fine': 'Gayet iyiyim',
    'just thinking': 'Sadece düşünüyorum',

    // ünlemler ve sesler
    'huh': 'Ha',
    'eh': 'Ha',
    'hey': 'Hey',
    'hey, hey': 'Hey, hey',
    'hey, hey, hey': 'Hey, hey, hey',
    'hmm': 'Hmm',
    'hm': 'Hı',
    'mm': 'Hı',
    'hmph': 'Hıh',
    'uh': { d: 'Şey', q: 'Ha', e: 'Ha' },
    'um': { d: 'Şey', q: 'Ha' },
    'er': 'Şey',
    'well': { e: 'Peki', d: 'Şey', q: 'Eee' },
    'whoa': 'Vay',
    'whoa, whoa': 'Dur, dur',
    'whoa, whoa, whoa': 'Dur, dur, dur',
    'ow': 'Ah',
    'ouch': 'Ah',
    'achoo': 'Hapşu',
    'boo': 'Bö',
    'tch': 'Cık',
    'meh': 'Eh işte',
    'pfft': 'Püf',
    'phew': 'Oh be',
    'oh man': 'Of ya',
    'geez': 'Of ya',
    'jeez': 'Of ya',
    'ugh': 'Of',
    'ew': 'Iyy',
    'eww': 'Iyy',
    'gross': 'İğrenç',
    'yikes': 'Eyvah',
    'big yikes': 'Eyvah eyvah',
    'yay': 'Yaşasın',
    'hooray': 'Yaşasın',
    'oh no': 'Olamaz',
    'oh great': 'Al işte',
    'shit': 'Kahretsin',
    'damn': 'Kahretsin',
    'damn it': 'Kahretsin',
    'dammit': 'Kahretsin',
    'crap': 'Hay aksi',
    'shoot': { d: 'Tüh', e: 'Tüh' },
    'jackpot': 'Turnayı gözünden vurduk',

    // değerlendirme
    'cool': { e: 'Süper', d: 'Güzel', q: 'Güzel mi' },
    'nice': 'Güzel',
    'great': 'Harika',
    'awesome': 'Harika',
    'lame': 'Çok sıkıcı',
    'big deal': { e: 'Çok da önemliydi', d: 'Çok da önemliydi', q: 'Ne olmuş yani' },
    'nice try': 'İyi denemeydi',
    'nice going': 'Aferin sana',
    'nice going, genius': 'Aferin sana, dâhi',
    'way to go, genius': 'Aferin sana, dâhi',
    'real smooth': 'Aferin, çok ustaca',
    'smooth': { d: 'Çok ustaca', e: 'Çok ustaca' },
    'good job': 'Aferin',
    'well done': 'Aferin',
    'congrats': 'Tebrikler',
    'show-off': 'Gösterişçi',
    'touche': 'Haklısın',
    'truth hurts': 'Gerçekler acıtır',
    'that was close': 'Kıl payıydı',
    'close one': 'Kıl payıydı',
    'my bad': 'Benim hatam',
    'not helping': 'Hiç yardımcı olmuyorsun',
    'thanks for nothing': 'Sağ ol, hiç işe yaramadın',
    "you're a lifesaver": 'Hayatımı kurtardın',
    'lifesaver': 'Hayatımı kurtardın',
    "you're extra today": 'Bugün biraz abartıyorsun',
    'called it': 'Demiştim',
    'knew it': 'Biliyordum',
    'i knew it': 'Biliyordum',
    'told you': 'Sana söylemiştim',
    'i told you so': 'Sana söylemiştim',
    'caught you': 'Yakaladım seni',

    // emirler ve uyarılar
    'wait': 'Bekle',
    'hold on': 'Bir dakika',
    'hang on': 'Bir dakika',
    'hold it': 'Dur bakalım',
    'hurry': 'Acele et',
    'stop': 'Dur',
    'run': 'Koş',
    'look': 'Bak',
    'listen': 'Dinle',
    'see': { e: 'Gördün mü', d: 'Gördün mü', q: 'Gördün mü' },
    'move': 'Çekil',
    'pass': 'Pas ver',
    'freeze': 'Kımıldama',
    'help': 'İmdat',
    'watch out': 'Dikkat et',
    'look out': 'Dikkat et',
    'get down': 'Eğil',
    'behind you': 'Arkanda',
    'come on': 'Hadi',
    'chop chop': 'Çabuk çabuk',
    "let's go": 'Hadi gidelim',
    'here we go': 'İşte başlıyoruz',
    'here we go again': 'Yine başladık',
    'here i go': 'İşte başlıyorum',
    'here goes': 'Hadi bakalım',
    'coming': 'Geliyorum',
    'shut up': 'Kapa çeneni',
    'language': 'Ağzına dikkat et',
    'go to bed': 'Yat artık',
    'forget it': 'Boş ver',
    'never mind': 'Boş ver',
    'get over it': 'Artık takılma buna',
    'save it': 'Boşuna konuşma',
    'bite me': 'Hadi oradan',
    'break a leg': 'Bol şans',

    // selamlaşma ve nezaket
    'hello': { q: 'Beni duyuyor musun', d: 'Merhaba', e: 'Merhaba' },
    'morning': 'Günaydın',
    'good morning': 'Günaydın',
    'good night': 'İyi geceler',
    'night': 'İyi geceler',
    'nighty night': 'İyi geceler',
    'later': 'Sonra görüşürüz',
    'see you': 'Görüşürüz',
    'see ya': 'Görüşürüz',
    'bye': 'Hoşça kal',
    'take care': 'Kendine iyi bak',
    "i'm home": 'Ben geldim',
    'welcome back': 'Hoş geldin',
    'thanks': 'Sağ ol',
    'thank you': 'Teşekkürler',
    "you're welcome": 'Rica ederim',
    'my pleasure': 'Ne demek',
    'no problem': 'Sorun değil',
    'sorry': 'Özür dilerim',
    'please': 'Lütfen',
    'bless you': 'Çok yaşa',

    // hakaret
    'idiot': 'Aptal',
    'moron': 'Salak',

    // Japonca kalıplar (altyazıda olduğu gibi bırakılmış olabilir)
    'itadakimasu': 'Afiyet olsun',
    'gochisousama': 'Eline sağlık',
    'kanpai': 'Şerefe',
    'tadaima': 'Ben geldim',
    'okaeri': 'Hoş geldin',
    'ittekimasu': 'Ben çıkıyorum',
    'itterasshai': 'Güle güle',
    'arigato': 'Teşekkürler',
    'arigatou': 'Teşekkürler',
    'baka': 'Aptal',
    'yatta': 'Başardım'
  };

  // Satır sonundaki hitaplar: "Yes, Officer!" → "Evet, Memur!"
  const ADDRESS_TR = {
    // unvanlar
    commander: 'Komutan', officer: 'Memur', headmaster: 'Müdür', principal: 'Müdür', coach: 'Koç', captain: 'Kaptan',
    doctor: 'Doktor', teacher: 'Öğretmenim', master: 'Usta', sir: 'Efendim', "ma'am": 'Hanımefendi', madam: 'Hanımefendi',
    general: 'General', sergeant: 'Çavuş', lieutenant: 'Teğmen', detective: 'Dedektif', professor: 'Hocam', boss: 'Patron',
    // aile ve arkadaşlar
    mom: 'anne', dad: 'baba', mother: 'anne', father: 'baba', guys: 'millet', everyone: 'millet', everybody: 'millet',
    dude: 'dostum', man: 'dostum', bro: 'kardeşim', kid: 'evlat', sis: 'abla'
  };

  // İspanyolca: anahtarlar aksansız (eşleştirmede aksanlar yok sayılır)
  const SHORT_ES = {
    // cevaplar
    'si': 'Evet',
    'no': { e: 'Hayır', d: 'Hayır', q: 'Hayır mı' },
    'claro': 'Tabii',
    'vale': 'Tamam',
    'de acuerdo': 'Tamam',
    'entendido': 'Anlaşıldı',
    'genial': 'Harika',
    'bien': { e: 'Güzel', d: 'İyi', q: 'İyi mi' },
    'imposible': 'İmkânsız',
    'ni loca': 'Asla',
    'ni loco': 'Asla',
    'yo': { e: 'Ben', d: 'Ben', q: 'Ben mi' },
    'lista': { e: 'Hazırım', d: 'Hazırım', q: 'Hazır mısın' },
    'listo': { e: 'Hazırım', d: 'Hazırım', q: 'Hazır mısın' },
    'ya voy': 'Geliyorum',
    'en serio': { e: 'Cidden', d: 'Cidden', q: 'Cidden mi' },
    'de verdad': { e: 'Gerçekten', d: 'Gerçekten', q: 'Gerçekten mi' },
    'con el': { q: 'Onunla mı', e: 'Onunla', d: 'Onunla' },
    // sorular
    'que': 'Ne',
    'quien': 'Kim',
    'donde': 'Nerede',
    'como': 'Nasıl',
    'cuando': 'Ne zaman',
    'por que': 'Neden',
    'porque': { e: 'Çünkü', d: 'Çünkü', q: 'Neden' },
    'por que no': 'Neden olmasın',
    'que pasa': 'Ne oluyor',
    'que pasó': 'Ne oldu',
    'que paso': 'Ne oldu',
    'que haces': 'Ne yapıyorsun',
    'quien eres': 'Sen kimsin',
    'estas bien': 'İyi misin',
    'y bien': 'Eee',
    // ünlemler
    'oye': 'Hey',
    'eh': 'Ha',
    'maldicion': 'Kahretsin',
    'mierda': 'Kahretsin',
    'rayos': 'Hay aksi',
    'idiota': 'Aptal',
    // emirler
    'vamos': 'Hadi',
    'espera': 'Bekle',
    'esperen': 'Bekleyin',
    'cuidado': 'Dikkat et',
    'corre': 'Koş',
    'corran': 'Kaçın',
    'ayuda': 'İmdat',
    'basta': 'Yeter',
    'callate': 'Kapa çeneni',
    'alto': 'Dur',
    'mira': 'Bak',
    'adelante': 'Gir',
    'siguiente': 'Sıradaki',
    'sientese': 'Oturun',
    'sientense': 'Oturun',
    'sientate': 'Otur',
    // nezaket
    'gracias': 'Teşekkürler',
    'lo siento': 'Özür dilerim',
    'perdon': 'Pardon',
    'senorita': 'Hanımefendi'
  };

  // Baştaki "İsim," gibi görünen ama isim olmayan sözcükler ("Anyway, ...")
  const LEAD_NOT_NAME_RE = /^(?:Anyway|Anyhow|Actually|Honestly|Basically|Besides|Also|Plus|Instead|Otherwise|Meanwhile|Again|Literally|Totally|Whatever|Goodbye|Hello|Hi|Nah|Yo|Ahem|Psst|Shh|Wait|Stop|Oh|Ah|Uh|Um|Well|Yeah|Yes|No|Hey|Okay|OK|Sure|So|And|But|Man|Dude|Look|Listen|Come|Right|Fine|Hmm|Huh|Eh|Wow|Whoa|Please|Sorry|Thanks|Really|Seriously|Guys|Everyone|Like|Now|Then|Still|Ugh|Geez|Jeez|God|Damn|Crap|Shit|Nope|Yep|Alright|All)$/i;
  // Sondaki ", Sözcük" isim sayılmayacak sözcükler (unvan tablosunda olmayanlar İngilizce kalmasın)
  const TRAIL_NOT_NAME_RE = /^(?:Guys|Everyone|Everybody|Man|Dude|Bro|Sis|Sir|Ma'am|Madam|Mom|Dad|Mother|Father|Sensei|Senpai|Boss|God|Lord|Master|Captain|Doctor|Teacher|Kid|Kids|Boys|Girls|Folks|Again|Too|Already|Then|Now|Okay|Please|Right|Though)$/i;
  const SPANISH_MARK_RE = /[¡¿ñ]|[áéíóú]/i;
  const MAX_SHORT_CHARS = 32;
  const MAX_SHORT_WORDS = 4;

  const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);

  function stripAccents(s) {
    return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  // Noktalamayı tek biçime indirir: "!!!" → "!!", "?!?" → "?!", "…" → "..."; desteklenmeyen biçimde null
  function normalizeShortPunc(raw) {
    const p = raw.replace(/…/g, '...');
    if (p.includes('?') && p.includes('!')) return '?!';
    if (/^\.{2,}$/.test(p)) return '...';
    if (/^!+$/.test(p)) return p.length > 1 ? '!!' : '!';
    if (/^\?+$/.test(p)) return '?';
    return p === '' || p === '.' ? p : null;
  }

  function isShouted(body) {
    const letters = body.replace(/[^\p{L}]/gu, '');
    return letters.length > 2 && letters === letters.toUpperCase() && letters !== letters.toLowerCase();
  }

  // "¡¿Por qué?!" → { core: 'por qué', punc: '?!', caps: false, raw: 'Por qué' }
  function splitShortLine(text) {
    const s = String(text || '').trim();
    if (!s || s.length > MAX_SHORT_CHARS || s.includes('\n')) return null;
    const m = /^[¡¿\s]*(.*?)[\s]*([.!?…]*)$/u.exec(s);
    if (!m || !m[1] || /[.!?¡¿…"]/u.test(m[1])) return null;
    const body = m[1].replace(/[’`]/g, "'").replace(/\s+/g, ' ').replace(/,$/, '');
    if (!/\p{L}/u.test(body) || body.split(' ').length > MAX_SHORT_WORDS) return null;
    const punc = normalizeShortPunc(m[2]);
    if (punc == null) return null;
    return { core: body.toLowerCase(), punc, caps: isShouted(body), raw: body };
  }

  function pickShortForm(v, punc) {
    if (typeof v === 'string') return v;
    if (punc.includes('?')) return v.q || null;
    if (punc.includes('!')) return v.e || null;
    return v.d || null;
  }

  // Satırın dili: 'en' / 'au'(auto) İngilizce tablosuna, 'es' ya da İspanyolca işaretli satır İspanyolcaya bakar
  function tableEntry(p, lang, text) {
    const spanish = lang === 'es' || (lang !== 'en' && SPANISH_MARK_RE.test(String(text)));
    if (spanish) return own(SHORT_ES, stripAccents(p.core));
    if (lang !== 'en' && lang !== 'au') return undefined;
    const v = own(SHORT_EN, p.core);
    return v != null ? v : own(SHORT_EN, stripAccents(p.core));
  }

  const isEnglishLang = (lang) => lang === 'en' || lang === 'au';
  const lowerFirstTr = (s) => s.charAt(0).toLocaleLowerCase('tr') + s.slice(1);

  // "Yuki, say less." → "Yuki, anladım, fazla söze gerek yok.": baştaki hitap ayrılır, kalan tabloda aranır
  function leadingNameForm(p, sl, kind) {
    const h = /^(\p{Lu}[\p{L}'’-]{1,20}),\s*(.+)$/u.exec(p.raw || '');
    if (!h || own(SHORT_EN, h[1].toLowerCase()) != null || LEAD_NOT_NAME_RE.test(h[1])) return null;
    const rest = h[2] + p.punc;
    const inner = shortLineTr(rest, sl, kind);
    // yalnızca kalan kısım doğrudan tablodan geliyorsa (iç içe isim çözümü değil)
    if (!inner || own(SHORT_EN, splitShortLine(rest).core) == null) return null;
    return h[1] + ', ' + lowerFirstTr(inner);
  }

  // "Bless you, Riku..." → "Çok yaşa, Riku...", "Understood, Commander." → "Anlaşıldı, Komutan."
  function trailingNameForm(p, sl, kind) {
    const m = /^(.+?),\s*(\p{L}[\p{L}'’-]{1,20})$/u.exec(p.raw || '');
    if (!m) return null;
    const word = m[2];
    const rank = own(ADDRESS_TR, word.toLowerCase());
    if (!/^\p{Lu}/u.test(word) && !rank) return null;
    if (!rank && TRAIL_NOT_NAME_RE.test(word)) return null;
    const inner = shortLineTr(m[1] + p.punc, sl, kind);
    if (!inner) return null;
    const cut = inner.length - p.punc.length;
    return inner.slice(0, cut) + ', ' + (rank || word) + inner.slice(cut);
  }

  // sl: 'en', 'es' ya da 'auto'. Eşleşme yoksa null.
  function shortLineTr(text, sl, kind) {
    if (kind === 'sign' || kind === 'lyric') return null;
    const p = splitShortLine(text);
    if (!p) return null;
    const lang = String(sl || 'auto').toLowerCase().slice(0, 2);
    const v = tableEntry(p, lang, text);
    if (v == null) {
      if (!isEnglishLang(lang)) return null;
      return leadingNameForm(p, sl, kind) || trailingNameForm(p, sl, kind);
    }
    const base = pickShortForm(v, p.punc);
    if (!base) return null;
    const out = base + p.punc;
    return p.caps ? out.toLocaleUpperCase('tr') : out;
  }

  const api = { SHORT_EN, SHORT_ES, ADDRESS_TR, stripAccents, splitShortLine, pickShortForm, shortLineTr };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
