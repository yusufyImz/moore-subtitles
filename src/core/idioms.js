// idioms.js: İngilizce argo ve deyimler Google'a gitmeden önce aynı anlamlı düz İngilizceye çevrilir.
// Böylece "spill the beans" → "Fasulyeleri dökme" yerine "Sırrı açığa çıkarma" gibi doğru anlam gelir.
(function (root) {
  'use strict';

  const spilled = (m, e) => (e ? (e.toLowerCase() === 'ed' ? 'revealed' : 'revealing') : 'reveal') + ' the secret';
  const ghosted = (m, e) => (e.toLowerCase() === 'ed' ? 'stopped answering' : 'ignoring');
  const flexing = (m, ing, w) => 'show' + (ing ? 'ing' : '') + ' off ' + w;
  const beating = (m, i) => (i ? 'avoiding' : 'avoid') + ' the point';
  const cutting = (m, i) => (i ? 'doing' : 'do') + ' sloppy work';

  // [desen, yerine geçecek düz İngilizce ya da fonksiyon]. Sıra önemlidir: önce özel, sonra genel kalıp.
  const EN_IDIOMS = [
    // dolgu sözcükleri
    [/^like,\s+(?=\p{L})/gimu, ''],
    [/,\s+like,\s+/gi, ', '],
    [/^basically,\s+/gim, 'In short, '],
    [/\b(that was|that's a) close(?: one| call)?\b(?=\s*[.!]|$)/gi, 'we narrowly escaped'],
    [/\bearth to (\p{Lu}\p{Ll}+)\b/giu, '$1, are you listening'],
    // internet argosu
    [/\blow[- ]?key\b(?=\s+\w)/gi, 'kind of'],
    [/\bhigh[- ]?key\b(?=\s+\w)/gi, 'really'],
    [/\bno cap\b/gi, 'honestly'],
    [/\b(so|being|is|are|you're|he's|she's|that's|kinda|totally|super) sus\b/gi, '$1 suspicious'],
    [/\b(so|being|is|are|you're|he's|she's|get|getting|kinda|still) salty\b/gi, '$1 bitter'],
    [/\bghost(ed|ing)\b(?=\s+(?:me|him|her|us|them|you)\b)/gi, ghosted],
    [/\b(song|track|beat|music|this|that|it) (slaps|bangs)\b/gi, '$1 is amazing'],
    [/\b(was|is|so|kinda|kind of|pretty) mid\b/gi, '$1 mediocre'],
    [/\bflex(ing)? (your|his|her|my|their|our)\b/gi, flexing],
    [/\bthe GOAT\b/g, 'the greatest of all time'],
    [/\b(you're|you are|being|so|is|he's|she's) extra\b/gi, '$1 over the top'],
    [/^bet\.(?=\s|$)/gim, 'Okay, deal.'],
    [/\bbuzz ?kill\b/gi, 'spoilsport'],
    [/\bdumpster fire\b/gi, 'total disaster'],
    [/\bit'?s giving\b/gi, 'it feels like'],
    [/\bmain character energy\b/gi, 'the vibe of the main character'],
    [/\bvibe check\b/gi, 'mood check'],
    [/\bspill the tea\b/gi, 'tell me the gossip'],
    [/\bspill(ed|ing)? the beans\b/gi, spilled],
    [/\bzero chill\b/gi, 'no self-control'],
    [/\b(?:that's|that is|this is|it's) a whole mood\b/gi, 'that is exactly how I feel'],
    [/\ba whole mood\b/gi, 'exactly how I feel'],
    [/^big yikes\b/gim, "That's really awkward"],
    [/\btouch grass\b/gi, 'go outside and get some fresh air'],
    [/\brent[- ]free in my head\b/gi, 'stuck in my head'],
    [/\bwe'?re so back\b/gi, "we're back in the game"],
    [/^say less\b/gim, 'Got it, no need to say more'],
    // konuşma kalıpları
    [/\bpermission to speak freely\b\??/gi, 'may I speak frankly?'],
    [/\b(we|you|i|they) should probably (?=get going|go|head out|leave|move)/gi, '$1 had better '],
    [/\bthanks for nothing\b/gi, 'you were no help at all'],
    [/\b(you're|you are) a (?:real )?lifesaver\b/gi, 'you saved my life'],
    [/\bget over it\b/gi, 'let it go'],
    [/^real smooth\.\s+/gim, 'Well done, very clever. '],
    [/\b(becomes?|turns? into) a little light\b/gi, '$1 a small light'],
    [/\b(that's|it's|this is|that is|it is|gonna be|going to be) lit\b/gi, '$1 awesome'],
    [/\bdon't be (?:such )?a (?:wet blanket|buzz ?kill|killjoy|spoilsport)\b/gi, "don't ruin the fun"],
    [/\bwet blanket\b/gi, 'spoilsport'],
    [/\btry-?hard\b/gi, 'person who tries way too hard'],
    // klasik deyimler
    [/\bbreak the ice\b/gi, 'ease the tension'],
    [/\bhit the (sack|hay)\b/gi, 'go to sleep'],
    [/\bcost(s)? an arm and a leg\b/gi, 'cost$1 a fortune'],
    [/\bbeat(ing)? around the bush\b/gi, beating],
    [/\bcall it a day\b/gi, 'stop for today'],
    [/\bonce in a blue moon\b/gi, 'very rarely'],
    [/\bbite the bullet\b/gi, 'just face it'],
    [/\bcut(ting)? corners\b/gi, cutting],
    [/\bhit the nail on the head\b/gi, 'said exactly the right thing'],
    [/\bjump the gun\b/gi, 'act too early'],
    [/\bin the same boat\b/gi, 'in the same situation'],
    [/\blet the cat out of the bag\b/gi, 'revealed the secret'],
    [/\bnot rocket science\b/gi, 'not that hard'],
    [/\bkeep your chin up\b/gi, 'stay strong'],
    [/\bpulling my leg\b/gi, 'joking with me'],
    [/\bI'?m all ears\b/gi, "I'm listening"],
    [/\brings a bell\b/gi, 'sounds familiar'],
    [/\bget your act together\b/gi, 'pull yourself together'],
    [/\ba blessing in disguise\b/gi, 'a good thing in the end'],
    [/\bcount your chickens before they hatch\b/gi, 'celebrate too early'],
    [/\bevery cloud has a silver lining\b/gi, 'there is something good in every bad situation'],
    [/\bkill two birds with one stone\b/gi, 'take care of two things at once'],
    [/\b(?:you )?can'?t have your cake and eat it(?: too)?\b/gi, "you can't have it both ways"],
    [/\bactions speak louder than words\b/gi, 'what you do matters more than what you say'],
    [/\b(?:daylight|highway) robbery\b/gi, 'a total rip-off'],
    [/\bthe ball is in your court\b/gi, "it's your decision now"],
    [/\bI look up to (you|him|her|them)\b/gi, 'I admire $1'],
    [/\bbreak a leg\b/gi, 'good luck'],
    // saat: "at 7 a.m. sharp" → "at exactly 7 a.m."
    [/\bat (\d{1,2}(?::\d{2})?)\s*([ap])\.m\. sharp\b\.?/gi, 'at exactly $1 $2.m.'],
    [/\bat (\d{1,2}(?::\d{2})?\s*(?:AM|PM)?) sharp\b/gi, 'at exactly $1'],
    [/^count me out\b/gim, "I'm not in"],
    [/^wrap it up\b/gim, 'Finish it up'],
    [/^real smooth\b/gim, 'Very clever'],
    [/\bput all (?:your|my|our) eggs in one basket\b/gi, 'risk everything on one thing'],
    [/\bcross that bridge when we come to it\b/gi, 'deal with that when it happens'],
    [/\braining cats and dogs\b/gi, 'raining very hard'],
    [/\bunder the weather\b/gi, 'a little sick'],
    [/\bhold your horses\b/gi, 'wait a moment']
  ];

  const startsUpper = (s) => /^[A-Z]/.test(s);
  const startsLower = (s) => /^[a-z]/.test(s);
  const upperFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  // "$1"…"$9" elle doldurulur: ileri bakışlı (?=…) desenlerde String.replace'in kendi
  // şablonu yerine eşleşmenin gruplarını kullanmak gerekir (v4.0.6 düzeltmesi)
  function fillTemplate(template, groups) {
    return template.replace(/\$(\d)/g, (_, n) => (groups[n - 1] == null ? '' : groups[n - 1]));
  }

  // replace geri çağrısının argümanlarından yakalama gruplarını ayırır (konumdan öncekiler)
  function captureGroups(args) {
    return args.slice(1, args.findIndex((x) => typeof x === 'number'));
  }

  function applyIdiom(text, re, rep) {
    return text.replace(re, (...args) => {
      const matched = args[0];
      const out = typeof rep === 'function' ? rep(...args) : fillTemplate(rep, captureGroups(args));
      return startsUpper(matched) && startsLower(out) ? upperFirst(out) : out;
    });
  }

  function paraphraseIdioms(s) {
    const src = String(s || '');
    if (!/[a-z]/i.test(src)) return src;
    const out = EN_IDIOMS.reduce((acc, [re, rep]) => applyIdiom(acc, re, rep), src);
    // satır başındaki dolgu atıldıysa ilk harf yine büyük olsun
    return startsUpper(src) && startsLower(out) ? upperFirst(out) : out;
  }

  const api = { EN_IDIOMS, paraphraseIdioms };
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else Object.assign(root, api);
})(typeof globalThis !== 'undefined' ? globalThis : this);
