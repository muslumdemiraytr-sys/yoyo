# YOYO — Proje Rehberi (CLAUDE.md)

Bu dosya, YOYO üzerinde çalışan geliştiriciler ve yapay zekâ ajanları için kalıcı bağlamdır. Değişiklik yapmadan önce okuyun.

## 1. Ürün sınırları

**YOYO nedir?** Depo Yükleme, Sevkiyat Doğrulama ve Saha Operasyon Yönetim Platformu (Loading Execution, Dispatch Verification & Field Operations).

Kapsadığı akış: **hazırlık alanı (staging) → araç yükleme → kantar/mühür → sevk → müşteriye teslim (POD)**, ayrıca dağıtım rotası ve araç toplama (pickup) işleri.

**YOYO ne değildir?**
- ERP değildir: finans, muhasebe, faturalama, İK, bordro, satın alma modülü **eklenmez**.
- Tam kapsamlı WMS değildir: mal kabul, raf/adres yönetimi, stok sayımı, ikmal, dalga toplama (wave picking) **eklenmez**.
- TMS değildir: navlun ihalesi, taşıyıcı faturalama, filo bakımı **eklenmez**.

**Entegrasyon ilkesi:** Sipariş, ürün ana verisi ve stok "gerçeğin kaynağı" dış ERP/WMS/TMS'tir. YOYO bu verileri alır (bugün Excel/CSV, ileride API/EDI), saha yürütmesini doğrular ve olay/kanıt verisini (tarama, kantar, mühür, fotoğraf, POD) geri verir.

Yeni bir özellik önerisi bu sınırların dışına çıkıyorsa, kod yazmadan önce kullanıcıya sorun.

## 2. Teknoloji yığını (mevcut)

| Katman | Teknoloji |
|---|---|
| Sunucu | Node.js ≥ 18, framework yok; `server.js` (yerleşik `http` modülü) |
| Bağımlılık | Yalnızca `pg` (PostgreSQL istemcisi). Yeni bağımlılık eklemek kullanıcı onayı gerektirir. |
| Veri | `store.js`: `DATABASE_URL` varsa PostgreSQL (`yoyo_meta`, `yoyo_shipments`, `yoyo_photos`, `yoyo_sessions`, JSONB), yoksa `data/` altında dosya. Bellekte tek `db` nesnesi; kayıtlar fark (diff) olarak `saveQ` zinciriyle sırayla yazılır. Şema sürümleri `store.js` `PG_MIGRATIONS` (tablo `yoyo_schema`, advisory lock), kayıt biçimi `server.js` `DATA_MIGRATIONS` (`db.schema.version`); yalnızca ileri gider. `yoyo_audit` ve `yoyo_seal_events` yalnızca eklemeye açıktır (tetikleyici). |
| Canlı güncelleme | SSE: `GET /api/events` |
| Ortak kural motoru | `public/engine.js` — hem tarayıcıda hem sunucuda (`require`) çalışır: alan tanımları, doğrulama, yükleme planı (`makePlan`), aks tahmini, GS1/SSCC, toplama uygunluğu (`pickupFit`). |
| İstemci | Vanilla JS SPA: `public/app.js` (ofis, yüklemeci, forklift, rapor), `public/dagitim.js` (dağıtım, şoför, MT), `public/import.js` (Excel içe aktarma; SheetJS CDN), `public/faz3.js` (yaşam döngüsü, POD, takip talepleri, KPI raporu, entegrasyon/tesis/vardiya ayarları), `public/api-docs.html` (OpenAPI görüntüleyici) |
| Entegrasyon | `integrations.js`: `/api/v1/integrations/*` (API anahtarı, `read`/`write`, müşteri/tesis kapsamı), webhook kuyruğu (HMAC imzalı, `changed()` kaydından sonra gönderilir), OpenAPI 3 (`/api/v1/openapi.json`, `docs/openapi.json`). Ayrıntı: `docs/API.md`, KPI tanımları: `docs/KPI.md` |
| Çeviri | Kaynak metinler Türkçe. `tools/i18n_extract.py` → `i18n/strings.json`; çeviriler `i18n/en_manual.json` (+ `en_part*.json`) → `tools/i18n_build.py` → `public/i18n-en.js` |
| Kimlik | 4+ haneli PIN (scrypt), oturum çerezi `yoyo_s` (sunucuda sha256), giriş sınırı: kullanıcı + IP + güvenilir cihaz çerezi `yoyo_dv` (HMAC), kademeli kilit |
| Yayın | Render (ücretsiz plan, `render.yaml`), `main` dalına gelen her değişiklik otomatik yayınlanır |

Ortam değişkenleri: `PORT`, `DATABASE_URL`, `YOYO_DATA`, `YOYO_ADMIN_PIN`, `YOYO_DEMO`, `YOYO_SEED_DEMO`, `TRUST_PROXY`, `YOYO_ROAD`, `YOYO_GEOCODE`, `GOOGLE_MAPS_KEY`, `YOYO_WEBHOOK_RETRY_MS` (webhook yeniden deneme taban süresi, varsayılan 2000), `YOYO_WEBHOOK_ALLOW_PRIVATE` (yalnızca yerel geliştirme/test: `1` ise iç ağ adreslerine webhook izni; canlıda tanımlamayın).

Roller: `ofis`, `yuklemeci`, `forklift`, `sofor`, `mt` (müşteri temsilcisi).

## 3. Kodlama standartları

1. **Kural sunucuda uygulanır.** İstemci kontrolü yalnızca kullanıcı deneyimi içindir. Her durum geçişi `server.js` içindeki `ACTIONS` tablosunda rol + durum + sahiplik kontrolüyle yapılır. Durum yalnızca `setStatus()` ile değişir (`engine.js` `TRANSITIONS` tablosu; geçersiz geçiş işlemi geri alır). HTTP ve API işlemleri `runAction()` hattından geçer.
2. **Paylaşılan mantık `engine.js`'e.** Hem istemcide hem sunucuda gereken doğrulama ve hesaplama tek yerde yazılır; tarayıcıya özgü API kullanılmaz.
3. **Async sonrası yeniden kontrol.** `await` (fotoğraf kaydı vb.) sonrasında durum yeniden kontrol edilir (başka cihaz aynı işlemi yapmış olabilir); mevcut desen: `if (s.status !== '...') return warn(...)`.
4. **Olay kaydı.** Her anlamlı işlem `log(s, kullanıcı, metin, seviye)` ile kayda geçer; ayrıca `audit()` / `auditDiff()` ile hash zincirli denetim izine (eski/yeni değer, aktör, IP/cihaz, opId) yazılır. Saha işlemleri ACTIONS üzerinden geçerse bu otomatik olur. Kritik saha istisnaları doğrudan yapılmaz, `createApproval` ile ofis onayına gider (talep sahibi onaylayamaz). Kayıt silinmez, düzenlenmez. Sevkiyat yalnızca yükleme başlamadan / iptalden sonra, gerekçeyle "silinir": kayıt `db.trash` arşivine taşınır (soft delete). Görev ayrılığı: PIN'i başkası (ofis) tarafından belirlenen hesap (yeni açılan ya da PIN'i sıfırlanan, tüm roller) kendi PIN'ini `POST /api/me/pin` ile belirleyene kadar yalnızca oturum bilgisini okuyabilir, işlem yapamaz (`credBy`, `mustChangePin`; onaylarda ayrıca `sodErr`). Testlerde `client(B).login` bu değişimi kendisi yapar; kuralı test etmek için `{ raw: true }`. Tesis kısıtlı ofis yalnızca kendi tesislerinin onay, izlenebilirlik, mühür ve denetim kayıtlarını görür; ofis hesapları, tesis yetkisi, tüm-tesis denetim izi ve tam yedek yalnızca tesis kısıtı olmayan ofiste (`isHQ`).
5. **Kanıt.** Saha fotoğrafları `savePhoto` / `store.putPhoto` ile SHA-256 özetiyle ve sunucu zamanıyla saklanır.
6. **KVKK.** Ofis dışı rollere kişisel/ticari veri `pubInfo` / `pubOrder` / `view(u)` filtrelerinden geçirilerek gönderilir. Yeni alan eklerken görünürlüğünü belirleyin.
7. **Girdi temizliği.** Serbest metinler `norm` / `cleanFields` ile kırpılır, uzunluk sınırı konur; HTML çıktısında her zaman `esc()` kullanılır.
8. **Bağımlılıksız kal.** Framework, ORM, derleme adımı eklenmez (onaysız).
9. **Çeviri.** Kullanıcıya görünen her yeni Türkçe metin için İngilizce karşılık `i18n/en_manual.json`'a eklenir ve iki araç yeniden çalıştırılır. İç içe şablon (`${a ? `..` : ''}`) içeren mesajlardan kaçının; çıkarıcı bunları bölüyor.
10. **Test.** Her değişiklik yerelde, proje dışında geçici bir veri klasörüyle (`YOYO_DATA=...`, `YOYO_ROAD=0 YOYO_GEOCODE=0`) uçtan uca test edilir; `node --check` tüm JS dosyalarında geçmelidir. Uçtan uca ve birim testleri: `npm test` (Faz 1, Faz 2 motor/uçtan uca, Faz 3 motor/uçtan uca; her uçtan uca takım geçici klasörde kendi sunucusunu ve gerekirse yerel webhook alıcısını açar). Yeni iş kuralı eklerken `tests/` altına test yazın. PostgreSQL testleri için `TEST_DATABASE_URL` yalnızca yerel bir test sunucusunu göstermeli; her koşuda geçici `yoyo_test_*` veritabanı açılıp silinir. Faz 2 ve Faz 3 uçtan uca takımları PostgreSQL'de `node tests/pg-suites.js` ile koşar; güvenlik takımı veri dosyasını doğrudan düzenlediği için yalnızca dosya modunda koşar. GitHub Actions (`.github/workflows/test.yml`) her PR'da ve dal güncellemesinde bu adımları geçici bir PostgreSQL kapsayıcısıyla çalıştırır.
11. **Türkçe büyük/küçük harf.** `toLowerCase()` Türkçe yerelde "IBC" → "ıbc" yapar; kod/kısaltmaları dönüştürmeyin.

### Yasaklar ve güvenlik kuralları

- `YOYO-Baslat.command` ve `YOYO-Baslat.bat` dosyalarına **dokunmayın**, commit etmeyin, çalıştırmayın.
- `data/` klasörü (gerçek veri, KVKK) asla commit edilmez veya yüklenmez.
- PIN, parola, `DATABASE_URL`, API anahtarı gibi sırlar dosyaya, rapora veya commit mesajına yazılmaz.
- Canlı sitede kullanıcının kimlik bilgileriyle giriş yapılmaz; canlı veritabanında değişiklik yapılmaz.
- **Onaysız commit, push veya deploy yapılmaz.**

## 4. Aşamalı mimari hedefler (özet)

Ayrıntı: `docs/GAP_ANALYSIS.md` ve `docs/IMPLEMENTATION_PLAN.md`.

| Faz | Odak | Ana çıktılar |
|---|---|---|
| **Faz 1 — Operasyonel güvenilirlik** | Güvenilir veri ve yetki temeli | Şemalı migrasyon çatısı; global, değiştirilemez denetim izi (eski/yeni değer, gerekçe); kayıt-düzeyi yetki (şoför yalnızca kendi aracı); PIN değişiminde oturum iptali; çevrimdışı kuyrukta `opId` ile idempotency; yumuşak silme; kantar toleransı aşımında ofis onayı; mühür olay geçmişi |
| **Faz 2 — Hazırlık, yükleme algoritması, ADR** | Depo çıkış kapısının doğrulanması | Hazırlık alanı/rampa kaydı ve rezervasyonu; yükleme planından üç ayrı doğrulama çıktısı (fiziksel yerleşim, ağırlık/aks/kapasite, teslimat erişilebilirliği); ADR 7.5.2 birlikte yükleme tablosu, 1.1.3.6 puan hesabı, yükleme kontrol listesi; lot/SKT (FEFO) uyarılarının kurala dönüşmesi |
| **Faz 3 — Sevkiyat/POD ve raporlama** | Teslimatın kanıtlanması ve dışa açılma | Genişletilmiş durum makinesi (Planlandı, Teslimatta, Kısmi, Teslim Edilemedi, İade, İptal); satır bazında POD (teslim edilen/eksik/hasarlı adet, imza, fotoğraf, teslimde mühür kontrolü); KPI seti (OTIF, ilk seferde doğru yükleme, kantar sapması); API anahtarlı entegrasyon uç noktaları ve webhook; çoklu depo hazırlığı |
