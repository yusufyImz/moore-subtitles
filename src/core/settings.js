// settings.js: Moore Subtitles'ın görünüm ve davranış ayarlarının varsayılanları.
// İçerik betikleri, arka plan, menü ve ayar sayfası aynı listeyi kullanır.
'use strict';

/* eslint-disable no-unused-vars, no-var */
var CRTR_DEFAULTS = Object.freeze({
  enabled: true,        // çeviri ekranda
  hideOriginal: true,   // Crunchyroll'un kendi altyazısını gizle
  dual: false,          // çevirinin altında orijinal satır
  dualScale: 0.78,      // ikili satır oranı (0.6 - 1.0)
  dualOpacity: 0.92,    // ikili satır saydamlığı (0.4 - 1.0)
  dualColor: '#e4e4e4', // ikili satır rengi
  delay: 0,             // saniye: + geç, - erken
  fontScale: 1,
  bgOpacity: 0.62,
  position: 7,          // alttan uzaklık (%)
  anchor: 'auto',       // auto | image | screen
  color: '#ffffff',
  font: 'sans',
  prefetchNext: false,  // sıradaki bölümü önceden çevir (varsayılan kapalı)
  waitFirst: false,     // ilk satırlar hazır olana kadar bekle
  speakerColors: true,  // altyazı dosyası konuşanı yazıyorsa her konuşan ayrı renkte
  hideSongs: false,     // açılış/kapanış şarkı sözlerini gösterme ve çevirtme
  cleanStream: false,   // gömülü yazılı bölümlerde yazısız yayına geç (deneysel)
  stylePreset: 'cinema',
  outline: true,
  backdropBlur: 0,
  wordPause: true
});

var CRTR_STYLE_PRESETS = Object.freeze({
  cinema: Object.freeze({ stylePreset: 'cinema', fontScale: 1, bgOpacity: 0.62, position: 7, outline: true, backdropBlur: 0 }),
  minimal: Object.freeze({ stylePreset: 'minimal', fontScale: 0.88, bgOpacity: 0.28, position: 7, outline: true, backdropBlur: 0 }),
  contrast: Object.freeze({ stylePreset: 'contrast', fontScale: 1.08, bgOpacity: 0.88, position: 6, outline: true, backdropBlur: 2 })
});

// [değer, ad] ve yazı tipleri için [değer, ad, CSS]
var CRTR_COLORS = Object.freeze([['#ffffff', 'Beyaz'], ['#ffe866', 'Sarı'], ['#f5f0dc', 'Krem']]);
var CRTR_DUAL_COLORS = Object.freeze([['#e4e4e4', 'Açık gri'], ['#ffffff', 'Beyaz'], ['#b8dcff', 'Açık mavi'], ['#ffe866', 'Sarı']]);
// Konuşan renkleri: en çok konuşan seçili ana rengi alır, sonrakiler sırayla bunları
var CRTR_SPEAKER_COLORS = Object.freeze(['#8fd3ff', '#a6f0a6', '#ffb3d1', '#ffc080', '#c9b6ff', '#7fe8d8']);
var CRTR_FONTS = Object.freeze([
  ['sans', 'Sans', 'system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",Arial,sans-serif'],
  ['serif', 'Serif', 'Georgia,"Noto Serif",serif'],
  ['rounded', 'Yuvarlak', 'ui-rounded,"Nunito","Varela Round",system-ui,sans-serif']
]);

var CRTR_PRODUCT = 'Moore Subtitles';

// Sekme başlığından "Watch" önekini ve "- Crunchyroll" ekini atar.
function crtrCleanTitle(title) {
  let t = String(title || '');
  const site = t.search(/\s*[-–|]\s*(?:Watch on )?Crunchyroll/i);
  if (site >= 0) t = t.slice(0, site);
  return t.replace(/^Watch\s+/i, '').trim().slice(0, 120);
}

// Kayıtlı ayarları varsayılanlarla birleştirir; bilinmeyen anahtarları atmaz.
function crtrMergeSettings(saved) {
  return Object.assign({}, CRTR_DEFAULTS, saved && typeof saved === 'object' ? saved : {});
}

if (typeof module === 'object' && module.exports) {
  module.exports = { CRTR_DEFAULTS, CRTR_STYLE_PRESETS, CRTR_COLORS, CRTR_DUAL_COLORS, CRTR_SPEAKER_COLORS, CRTR_FONTS, CRTR_PRODUCT, crtrCleanTitle, crtrMergeSettings };
}
