// index.js: Moore Subtitles arka plan servis çalışanı. Parçaları sırayla yükler; hepsi aynı global
// kapsamı paylaşır (klasik betikler). Sıra önemlidir: önce saf çekirdek, sonra durum, ağ, depo,
// motorlar, çeviri hattı, bölüm kabulü, yakalama, önceden çeviri ve en son mesaj yönlendirici.
//
//   ../core/*.js        saf metin işleme (chrome API yok)
//   state.js            sekme durumu, oturum kaydı, sekmeye mesaj, günlük
//   net.js              güvenli indirme
//   store.js            önbellek, sözlükler, yedek, kelime defteri, ayar geçişleri
//   engine-google.js    Google Çeviri istekleri
//   engine-offline.js   cihaz içi model istemcisi
//   gemini-prompts.js   Gemini talimatları (veri)
//   engine-gemini.js    Gemini kota, hız sınırı, istek, paket çevirisi
//   gemini-spell.js     çeviri sonrası Türkçe yazım denetimi (sözlük: src/data/tr-words.txt)
//   gemini-account.js   anahtar ve model seçimi
//   gemini-usage.js     günlük Gemini istek sayacı (kota göstergesi)
//   gemini-series.js    karakter isimleri ve seri sözlüğü
//   pipeline.js         motor seçimi, bağlam, bölüm çevirisi
//   cues.js             tek satır işlemleri ve cilalama
//   episode.js          altyazıyı kabul etme
//   capture.js          yakalamalar ve aday seçimi
//   prefetch.js         sıradaki bölüm (varsayılan kapalı)
//   report.js           canlı deneme raporu (kaynak + Türkçe satırlar, sayaçlar)
//   router.js           mesaj işleyicileri
'use strict';

importScripts(
  '../core/settings.js',
  '../core/subtitles.js',
  '../core/short-lines.js',
  '../core/idioms.js',
  '../core/lines.js',
  '../core/names.js',
  '../core/tr-text.js',
  '../core/context.js',
  '../core/tr-spell.js',
  'state.js',
  'net.js',
  'store.js',
  'engine-google.js',
  'engine-offline.js',
  'gemini-prompts.js',
  'engine-gemini.js',
  'gemini-spell.js',
  'gemini-usage.js',
  'gemini-account.js',
  'gemini-series.js',
  'pipeline.js',
  'cues.js',
  'episode.js',
  'capture.js',
  'prefetch.js',
  'report.js',
  'router.js'
);

ensureReady();
