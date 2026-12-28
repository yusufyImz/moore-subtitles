<div align="center">
  <img src="icons/icon128.png" alt="Moore Subtitles" width="88" height="88" />
  <h1>Moore Subtitles</h1>
  <p><strong>Crunchyroll İngilizce altyazılarını Gemini çoklu anahtar havuzu, Google Çeviri ve cihaz içi OPUS-MT modeliyle Türkçeye çeviren Chrome (MV3) eklentisi.</strong></p>
  <p>
    <a href="https://github.com/yusufyImz/moore-subtitles/actions/workflows/ci.yml"><img src="https://github.com/yusufyImz/moore-subtitles/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <img src="https://img.shields.io/badge/manifest-v3-f57c24" alt="Manifest V3" />
    <img src="https://img.shields.io/badge/version-1.0.5-22c55e" alt="Version 1.0.5" />
    <img src="https://img.shields.io/badge/license-MIT-blue" alt="MIT License" />
  </p>
</div>

---

## Öne Çıkan Özellikler

- **Çoklu Gemini Anahtar Havuzu (12 anahtara kadar)**: Hem yeni Google AI Studio **`AQ.…`** auth anahtarlarını hem klasik **`AIza…`** anahtarlarını destekler. Virgül veya satır sonuyla toplu yapıştırma, `GEMINI_API_KEY=` / etiket temizleme, popup ve ayarlarda **Göster/Gizle** düğmesi ve `429` gelene kadar aynı anahtarda kalıp (sticky-until-429) anında sıradaki sağlıklı anahtara/modele geçme.
- **Sıfır Gecikmeli Yedekleme & Soğuma Kalıcılığı**: Günlük kota veya hız sınırında (429) beklemeden Google Çeviri'ye geçer; soğuma süreleri MV3 `chrome.storage.session` ve `chrome.alarms` ile servis çalışanı uykuya geçse de korunur.
- **Model Önceliği & Kota Koruma**: `Dengeli (Flash → Gemma → Lite)`, `Hız odaklı`, `Yüksek kota` sıralamaları, `quotaSaver` (ek istekleri ve bağlamı kısma), Gemini duraklatma anahtarı ve `usageMetadata` token/istek takibi.
- **Warm Obsidian Cinema Studio Arayüzü**: Supersampled `16`/`32`/`48`/`128` PNG simgeler, inline SVG ikonlar, popup açılışında senkron `Snap` ilk çizimi ve **Bölüm** sekmesinin üstünde tıklanabilir **Canlı Motor Özet Çubuğu** (masaüstü ve mobil uyumlu).
- **Akıllı Altyazı Motoru**:
  - `ASS` / `SRT` / `WebVTT` ayrıştırma, sahne ayracı, konuşana göre renk, şarkı sözü gizleme, dizi sözlüğü ve Japonca hitap eki kontrolü
  - Türkçe yazım denetimi (`src/data/tr-words.txt`), bölüm cilalama, aranabilir satır denetçisi ve kalıcı elle düzeltme
  - Yerel **`.ass`** (stiller ve konum etiketleri korunarak), **`.srt`** ve **çift dil** dışa aktarma
  - Çift altyazıda kelimeye dokunarak sözlük kartı açma, seri/zaman ve tam cümle bağlamı tutan **Anki CSV/TSV** kelime defteri
  - Profil yedeği (ayarlar, sözlükler, kelime defteri ve senkron belleği); çeviri önbelleği isteğe bağlıdır, Gemini anahtarları yedeğe alınmaz ve dosya boyutu 30 MB ile sınırlıdır
  - Gemini günlük istek/token grafiği (son 14 gün), en çok 24 anahtar için 429 geçmişi ve oturumluk önbellek isabet oranı
  - Cihaz içi (internetsiz) **`opus-mt-tc-big-en-tr`** desteği (WebAssembly / Transformers.js)
  - **Önbellek yeniden kullanımı**: farklı Gemini modelleri ve Google yedeği arasında kısmi önbellek devralma (`150` bölüm sınırı, yedekten içe aktarmada `200`)

## Kurulum (Chrome / Edge / Brave)

1. [Releases](https://github.com/yusufyImz/moore-subtitles/releases) sayfasındaki **`Moore-Subtitles-v1_0_5-final.zip`** (tüm `vendor/` WASM ve Transformers.js dosyaları dahil) arşivini indirip bir klasöre çıkarın.
2. Tarayıcıda `chrome://extensions` adresini açın.
3. Sağ üstteki **Geliştirici modu** anahtarını açın.
4. **Paketsiz öğe yükle** düğmesine tıklayıp `manifest.json` dosyasının bulunduğu klasörü seçin.

*(Not: Büyük üçüncü taraf `vendor/` dosyaları — `transformers.min.js` ve ONNX Runtime WASM — git deposunu şişirmemek için yalnızca hazır dağıtım `.zip` paketinde yer alır.)*

## Gemini Çoklu Anahtar Kurulumu

1. Eklenti simgesine tıklayın ve **Bölüm** sekmesindeki özet çubuğuna (veya **Motor** sekmesine) geçin.
2. [Google AI Studio](https://aistudio.google.com/apikey) üzerinden aldığınız 1 veya daha fazla (`AQ.…` ya da `AIza…`, en çok 12 adet) anahtarı virgülle veya alt alta yapıştırın.
3. **Anahtar ekle** düğmesine tıklayın.

> **Güvenlik:** Anahtarlar yalnızca yerel `chrome.storage.local` içinde saklanır, sadece `x-goog-api-key` HTTP başlığıyla Google'a gönderilir ve günlüklerde/raporlarda/arayüzde hiçbir zaman tam hâliyle gösterilmez (`redactGemKeys`).

## Klavye Kısayolları

| Kısayol | İşlev |
| :--- | :--- |
| `Alt + T` | Türkçe altyazıyı aç / kapat |
| `Alt + D` | Çift altyazıyı (TR + orijinal) aç / kapat |
| `Alt + R` | Ekrandaki satırı yeniden çevir |
| `Alt + S` | Açılış/kapanış şarkı sözlerini gizle / göster |
| `Alt + H` | Crunchyroll orijinal altyazısını gizle / göster |
| `Alt + [` / `Alt + ]` | Bölüm senkronunu `-0.5 sn` / `+0.5 sn` kaydır ve hatırla |
| `Alt + 0` | Bu bölümün senkronunu sıfırla |
| `Esc` | Açık kelime kartını kapat |

Popup'taki **Bu senkronu tüm seriye uygula** düğmesi bölüm kaymasını seri varsayılanı yapar.

## Mimari

```mermaid
flowchart LR
  Page["Crunchyroll Sayfası (MAIN: inject.js)"] --> Content["Content Scripts (overlay, player, sync, hide)"]
  Content --> Router["Background SW (router.js)"]
  Router --> Pipeline["Pipeline & Cache (pipeline.js, episode.js, store.js)"]
  Pipeline --> Gemini["Gemini Havuzu (engine-gemini.js, gemini-account.js)"]
  Pipeline --> Google["Google Çeviri (engine-google.js)"]
  Pipeline --> Offline["OPUS-MT WASM (engine-offline.js / offscreen)"]
  Popup["Popup & Options UI (src/popup, src/options)"] <--> Router
```

## Proje Yapısı

```text
├── manifest.json            # Chrome Extension Manifest V3
├── package.json             # Test ve sözdizimi denetim betikleri
├── icons/                   # 16, 32, 48, 128 px PNG simgeler
├── vendor/                  # Transformers.js ve ONNX Runtime WASM
├── src/
│   ├── background/          # Servis çalışanı, motorlar, havuz, önbellek, router
│   ├── content/             # Video katmanı, gizleme, kısayollar, kelime kartı
│   ├── core/                # Saf metin/altyazı/yazım işleme (Chrome API bağımsız)
│   ├── data/                # Türkçe yazım sözlüğü
│   ├── offline/             # Cihaz içi OPUS-MT indirme ve sınav sayfası
│   ├── options/             # Gelişmiş ayarlar sayfası
│   ├── page/                # MAIN dünya ağ yakalama kancası (inject.js)
│   └── popup/               # Warm Obsidian popup arayüzü
└── tests/                   # Node.js built-in test runner
```

## Geliştirme ve Testler

Node.js 20+ (önerilen: 22):

```bash
npm run lint:syntax   # src/ ve tests/ altındaki JavaScript dosyalarının sözdizimini doğrular
npm test              # birim ve entegrasyon testlerini çalıştırır
```

## Teslim Doğrulaması ve Kaynak Sınırları

Faz 5 doğrulaması Node.js 22 ile GitHub Actions'taki `Syntax & Unit Tests` işi ve yerelde `npm run lint:syntax` / `npm test` komutlarıyla yapılır. Ek kontrol olarak `git diff --check` çalıştırılır. Test çıktısındaki test ve JavaScript dosyası sayıları yeni testler eklendikçe değişir; sabit sayı garantisi değildir.

Arayüz ve depolama kaynak kullanımı için uygulanan sınırlar:

- Popup başlangıç yükü kelime defteri kaydını en fazla 20 öğeyle döndürür; tam liste kullanıcı açınca istenir. Satır denetçisi aynı anda en fazla 35 satır DOM'a çizer.
- Gemini grafiği son 14 günlük özetle, anahtar 429 geçmişi en fazla 24 anahtarla sınırlıdır. Önbellek isabet oranı yalnızca servis çalışanının mevcut oturumu için tutulur.
- Kelime çeviri LRU önbelleği 200 öğe, kelime defteri 1.000 kayıt, çeviri cache'i 150 bölümle sınırlıdır. Yedekten cache içe aktarma en fazla 200 bölümü kabul eder; profil yedeğinin içe/dışa aktarma sınırı 30 MB'dir.
- Ölçümler gerçek Crunchyroll oturumunda cihazlar arası performans benchmark'ı değildir. İlk boyama süresi veya bellek tepe değeri için sayısal garanti verilmez; paket ayrıca gerçek tarayıcıda manuel oynatma/overlay kontrolü gerektirir.

PR doğrulaması: GitHub CI, `npm run lint:syntax` ve `npm test` adımlarını çalıştırır. Kod inceleme servisleri otomatik incelemeyi atlayabilir; birleştirmeden önce manuel PR incelemesi gereklidir.

Temiz dağıtım paketi oluşturmak için (`tests/` ve `package.json` hariç):

```bash
zip -r -X Moore-Subtitles-v1_0_5-final.zip manifest.json LICENSE icons src vendor -x "*.DS_Store" "*__MACOSX*"
```

## Lisans

[MIT](LICENSE) © 2026 yusufyImz. `vendor/` altındaki üçüncü taraf lisanslar için `vendor/LICENSE-transformers.txt` ve `vendor/NOTICE.txt` dosyalarına bakın.
