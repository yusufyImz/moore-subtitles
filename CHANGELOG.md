# Changelog

Tüm önemli değişiklikler bu dosyada belgelenir.

## [1.0.5] — 2026-12-28

### Eklendi
- **Çoklu Gemini anahtar havuzu (12 anahtara kadar)**: `AQ.…` ve `AIza…` biçimlerini, toplu yapıştırmayı (virgül/satır sonu, tırnak, `GEMINI_API_KEY=`, etiketli satırlar) ve `x-goog-api-key` başlığıyla sticky-until-429 rotasyonu destekler.
- **Canlı Motor Özet Çubuğu** (`#epEngineBar`): Bölüm sekmesinin üstünde aktif anahtar, havuz sağlığı, model/kota durumu ve saniye saniye soğuma geri sayımı; tıklanınca **Motor** sekmesine geçer.
- **Warm Obsidian Cinema Studio UI**: Yenilenmiş tema, `16`/`32`/`48`/`128` px supersampled PNG simgeler, inline SVG ikonlar, `0ms` açılış boyaması (`Snap`), popup'ta anahtar **Göster/Gizle** düğmesi.
- **Performans & Kota İyileştirmeleri**: `modelOrder` (`balanced`/`speed`/`quota`), `quotaSaver`, Gemini duraklatma anahtarı, MV3 `storage.session` + `alarms` soğuma kalıcılığı, Google GET URL sınırı bölmesi, kısmi önbellek devralma (`150`/`200`), yerel `.ass` dışa aktarma, `Alt+R` / `Alt+S` / `Alt+H` kısayolları ve cihaz içi sözlük yedeği.
- **Otomatik Testler ve CI**: `tests/` (28 test), `npm run lint:syntax` (53 JS dosyası) ve GitHub Actions CI iş akışı.

### Düzeltildi
- `engine-offline.js`: `offWaitHello()` zamanlayıcısı `hello` geldiğinde temizlenmiyordu; `clearTimeout` ile sızıntı giderildi.
- `diag.js`: `safeHttpsUrl()` sondaki nokta ve `localhost` normalleştirmesi `net.js` ile eşitlendi.
- `popup-qa.js`: `rows()` önbellek anahtarına `trSigOf(st.tr)` eklenerek cilalama / yazım düzeltme / `Alt+R` sonrası satırların anında güncellenmesi sağlandı.
- `popup-engine.js`: `progress` güncellemelerinde odak dışındaki `#selModel` değeri senkronize edildi; kullanılmayan `loadQuota()` temizlendi.
- `options.html`: `#btnClearKey` başlangıçta `hidden` yapılarak açılış parlaması önlendi.
- `router.js`, `engine-gemini.js`, `gemini-account.js`, `pipeline.js`: `GEMINFO` üzerine yazma, anahtar sıralama/geçiş ve hata mesajı anahtar sansürleme (`redactGemKeys`) düzeltmeleri.
