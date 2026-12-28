# Katkıda Bulunma

Moore Subtitles'a katkı sağlamak istediğiniz için teşekkürler!

## Kurallar

1. **Gizli anahtar paylaşmayın**: Commit'lerde, issue'larda veya pull request'lerde asla gerçek Gemini API anahtarı (`AQ.…` veya `AIza…`) bulundurmayın.
2. **Testleri çalıştırın**: Değişiklik göndermeden önce aşağıdaki iki komutun hatasız geçtiğinden emin olun:
   ```bash
   npm run lint:syntax
   npm test
   ```
3. **Küçük ve odaklı PR'lar**: Her PR tek bir düzeltme veya özellik kapsamalıdır.
4. **Temiz paket**: `tests/` ve `package.json` yalnızca geliştirme amaçlıdır; dağıtım `.zip` arşivine dahil edilmez.

## Hata Bildirme

[Bug Report](.github/ISSUE_TEMPLATE/bug_report.md) şablonunu kullanın; varsa eklentinin **Tanı kopyala** çıktısını (anahtarlar otomatik gizlenir) ekleyin.
