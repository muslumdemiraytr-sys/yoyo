# YOYO — Boşluk Analizi (Gap Analysis)

**Tarih:** 6 Aralık 2026 · **Kapsam:** Tüm kod tabanı (`server.js`, `store.js`, `public/engine.js`, `public/app.js`, `public/dagitim.js`, `public/import.js`) · **Yöntem:** Yalnızca arayüz değil; veri şeması, sunucu doğrulaması, durum geçişleri ve API akışı okunarak değerlendirildi. Üretim kodunda değişiklik yapılmadı.

**Hedef ürün:** Depo Yükleme, Sevkiyat Doğrulama ve Saha Operasyon Yönetim Platformu (hazırlık alanı → araç yükleme → teslimat/POD). ERP veya tam WMS değil.

### Etiketler

| Etiket | Anlamı |
|---|---|
| ✅ **[Mevcut ve çalışıyor]** | Veri modelinde var, sunucuda uygulanıyor, akışta kullanılıyor |
| 🟡 **[Mevcut ama eksik]** | Bir kısmı var; eksik olan teknik olarak belirtildi |
| ❌ **[Henüz geliştirilmemiş]** | Kodda karşılığı yok |
| ⛔ **[Bu ürünün kapsamı dışında]** | ERP/WMS/TMS'in işi; YOYO yalnızca entegre olur |

Satır numaraları bu tarihteki koda göredir ve yaklaşık bir başlangıç noktası verir.

### Mimari not (tüm başlıkları etkiler)

- **Veri modeli:** Tüm iş verisi bellekte tek `db` nesnesinde; PostgreSQL'de araçlar `yoyo_shipments.data` (JSONB), geri kalan her şey (`users`, `products`, `pickups`, `settings`) `yoyo_meta` içinde tek JSONB belge (`store.js:70-74`). Sipariş, satır ve birim (SSCC) ayrı tablo değil, araç belgesinin içinde gömülü dizilerdir.
- **Migrasyon çatısı yok:** Şema `CREATE TABLE IF NOT EXISTS` ile kuruluyor; sürüm tablosu yok. Bu yüzden aşağıdaki pek çok eksik için önce bir migrasyon katmanı gerekiyor.
- **Sorgulanabilirlik:** GTIN, lot veya SSCC ile geriye doğru arama yapan bir indeks/uç nokta yok; her arama bellekteki tüm araçları dolaşmayı gerektirir.

---

## 1. Ürün kartları ve lojistik ana veri

Kaynak: `public/engine.js:320-388` (`PRODUCT_GROUPS`, `PRODUCT_FIELDS`), `engine.js:575-612` (`validateProduct`), `engine.js:468-530` (`validateOrders`), `public/import.js` (Excel içe aktarma), `server.js:967` (`/api/products/import`).

| Alt madde | Durum | Teknik ayrıntı |
|---|---|---|
| SKU (stok kodu) | ✅ Mevcut ve çalışıyor | `sku`, benzersizlik kontrolü `validateProduct` |
| GTIN / EAN-13, GTIN-14 (koli) | ✅ Mevcut ve çalışıyor | `gtin`, `gtinCase`; uzunluk + GS1 kontrol hanesi (`gtinOk`), çapraz benzersizlik |
| Ölçüler (boy/en/yükseklik) | ✅ Mevcut ve çalışıyor | `l, w, h` cm, sınır kontrolü; yükleme planında kullanılıyor |
| Brüt ağırlık | ✅ Mevcut ve çalışıyor | `kg`; plan, aks, kantar beklentisinde kullanılıyor |
| Net ağırlık | 🟡 Mevcut ama eksik | `netKg` saklanıyor ve `netKg ≤ kg` doğrulanıyor; hiçbir hesapta, raporda veya evrakta kullanılmıyor |
| m³ (hacim) | 🟡 Mevcut ama eksik | Ayrı alan yok; hacim `l×w×h`'den hesaplanıp yalnızca doluluk istatistiğinde kullanılıyor. Ürün kartında/irsaliyede m³ gösterimi ve dış sistemden gelen m³ ile tutarlılık kontrolü yok |
| Ambalaj tipi / palet tipi | 🟡 Mevcut ama eksik | `palletType` ürün ve sipariş alanı var; yalnızca EUR/IND ölçü uyumsuzluğu **uyarısı** üretiyor (`engine.js:514-515`). Koli/varil/IBC gibi ambalaj tipi ürün kartında yok (yalnızca toplama işlerinde `pkKind` var) |
| Birim dönüşümleri | 🟡 Mevcut ama eksik | `uom`, `unitsPerCase`, `casesPerLayer`, `layersPerPallet` var (Ti/Hi). Sipariş satırı her zaman **palet/birim** adedi; adet/koli → palet dönüşümü ve kısmi palet hesabı yapılmıyor |
| İstiflenebilirlik, azami kat | ✅ Mevcut ve çalışıyor | `stack`, `maxLayers` `makePlan` içinde uygulanıyor (`engine.js:105-115`) |
| Üstüne binebilecek azami yük | ✅ Mevcut ve çalışıyor | `maxTopKg` istif sırasında her alt birim için kontrol ediliyor (`engine.js:113`) |
| Kırılganlık | ✅ Mevcut ve çalışıyor | `fragile` → en üste konur, üzerine yük gelmez |
| "Bu taraf yukarı" | 🟡 Mevcut ama eksik | `thisSideUp` alanı var (`engine.js:360`), planlama ve etiket tarafından kullanılmıyor |
| Sıcaklık aralığı / saklama sınıfı | 🟡 Mevcut ama eksik | `tempMin/tempMax/storageClass` doğrulanıyor; araç sıcaklığı ile uyumsuzluk yalnızca **uyarı** (`engine.js:522-526`). Teslimde/yolda sıcaklık kaydı yok |
| Lot / parti | 🟡 Mevcut ama eksik | Sipariş satırında `lot` (`LINE_FIELDS`, `engine.js:311`); `lotControl` olan üründe eksik lot yalnızca **uyarı**. Lot, birim (SSCC) seviyesine inmiyor; okutmada GS1 AI (10) okunmuyor |
| Seri no | 🟡 Mevcut ama eksik | `serialControl` bayrağı var (`engine.js:377`); seri no yakalama alanı, okutma (AI 21) ve doğrulama yok |
| SKT / FEFO | 🟡 Mevcut ama eksik | Satırda `expiry`; **geçmiş SKT sevki engelliyor** (hata), kalan raf ömrü alıcı/ürün eşiğinin altındaysa uyarı. `rotation: FEFO` yalnızca bilgi; YOYO stok tutmadığı için FEFO seçimi dış WMS'in işi — YOYO'nun rolü doğrulamak |
| GS1-128 / SSCC | ✅ Mevcut ve çalışıyor | SSCC üretimi + kontrol hanesi (`engine.js:22-33`, `server.js:77-92`), yeniden kullanım engeli, içe aktarmada dış SSCC kabulü, GS1-128 etiket basımı, okutmada AI (00) çözümleme |
| Ürün ana verisinin yönetimi (stok, maliyet, satın alma) | ⛔ Kapsam dışı | ERP/WMS'ten içe aktarılır |

---

## 2. İzlenebilirlik zinciri

Hedef zincir: **Sipariş → Satır → Ürün (GTIN/Lot) → SSCC → Yükleme/Araç/Sefer → POD**

Kaynak: `server.js:85-101` (`unitBy`, `buildUnits`, `newShipment`), `server.js:229` (satır temizliği), `server.js:448-540` (scan/place/close/weigh/seal), `server.js:675-686` (`deliver`).

| Halka | Durum | Teknik ayrıntı |
|---|---|---|
| Sipariş | ✅ Mevcut ve çalışıyor | `s.orders[]`: no, müşteri, PO, ERP sipariş no, irsaliye, teslim noktası, pencere, durak sırası (`ORDER_FIELDS`, `engine.js:265`) |
| Satır | 🟡 Mevcut ama eksik | `o.lines[]`: `pid, qty, lot, expiry, customerSku, lineNote`. Satır kimliği (`lineNo`/ERP satır no) yok; birimler satıra değil siparişe bağlı (`u.order`), bu yüzden "bu SSCC hangi satırdan" sorusu yalnızca `pid` eşleşmesiyle cevaplanabiliyor |
| Ürün (GTIN) | ✅ Mevcut ve çalışıyor | Birimde `pid` → ürün kartı → GTIN |
| Lot | 🟡 Mevcut ama eksik | Lot satırda; birime kopyalanmıyor, okutmada doğrulanmıyor |
| SSCC (lojistik birim) | ✅ Mevcut ve çalışıyor | `s.units[]`: `code, sscc, pid, order, scanned, loaded`; tarama ve yerleştirme zaman damgalı |
| Yükleme / araç | ✅ Mevcut ve çalışıyor | Plan sırası, yerleştirme, fotoğraflar, kantar, mühür araç belgesinde |
| Sefer kimliği | 🟡 Mevcut ama eksik | Araç kaydı (`S…`) fiilen sefer kaydıdır: `empty` ile `BOS` olur ve korunur, plaka yeni görev için yeni kayıtla atanır. Eksik: ayrı sefer numarası/belgesi yok, plaka–sefer geçmişi sorgulanamıyor ve kayıt ofis tarafından silinebiliyor |
| POD | 🟡 Mevcut ama eksik | Depo siparişlerinde `o.delivered = {t, who, note}` — **sipariş düzeyinde**, fotoğraf/imza/teslim alan kişi/adet yok. Yalnızca MT toplama işlerinde fotoğraf + SHA-256 + belge no (`podoc`, `server.js:714`) |
| Geriye doğru sorgu (SSCC/lot → teslimat) | ❌ Henüz geliştirilmemiş | Arama uç noktası ve indeks yok; araç silinince zincir tamamen kayboluyor (`DELETE /api/shipments/:id`, `server.js:927`) |

---

## 3. RBAC (5 rol: ofis, yüklemeci, forklift, şoför, MT)

Kaynak: `server.js:251-262` (`view`), `server.js:224-226` (`pubInfo`, `pubOrder`), `server.js:778-800` (login/logout), `server.js:811+` (rol kapısı), `ACTIONS[*].roles` (`server.js:448-770`), `store.js:74` (`yoyo_sessions`).

| Alt madde | Durum | Teknik ayrıntı |
|---|---|---|
| Kimlik doğrulama | ✅ Mevcut ve çalışıyor | PIN scrypt özeti, `yoyo_s` oturum çerezi (sunucuda sha256), kullanıcı+IP+cihaz bazlı kademeli giriş kilidi |
| Rol bazlı işlem yetkisi | ✅ Mevcut ve çalışıyor | Her `ACTIONS` girdisinde `roles`; ofis uç noktaları ortak kapının arkasında |
| Rol bazlı veri görünürlüğü | ✅ Mevcut ve çalışıyor | `view(u)`: yüklemeci/forklift yalnızca kendi araçları, şoför kendi aracı, MT yalnızca MT işleri; `pubInfo/pubOrder` ile kişisel/ticari alanlar gizleniyor (KVKK) |
| Kayıt düzeyinde yetki (yazma) | 🟡 Mevcut ama eksik | `podoc` ve `setDriver` sahiplik kontrol ediyor (`server.js:648, 715`); **`depart`, `deliver`, `request`, `pickup`, `drop`, `empty` şoförün aracın sahibi olup olmadığını kontrol etmiyor** (P2-01: başka şoförün aracında teslim yapılabiliyor) |
| Oturum yaşam döngüsü | 🟡 Mevcut ama eksik | PIN değişince giriş kilidi ve cihaz işaretleri sıfırlanıyor, ama **açık oturumlar iptal edilmiyor** (P2-03). Personel silinince oturumlar siliniyor (`server.js:1020`) |
| Kimliksiz kullanıcı listesi | 🟡 Mevcut ama eksik | `/api/login-users` (`server.js:777`) giriş öncesi ad listesi veriyor (P2-04) |
| Görev ayrılığı (SoD) | ❌ Henüz geliştirilmemiş | Aynı ofis kullanıcısı aracı oluşturup mührü atayabiliyor, kantar sapmasını not yazarak geçebiliyor, sorunu kapatabiliyor ve teslimi işaretleyebiliyor. "Hazırlayan ≠ onaylayan" kuralı yok |
| Rol içi alt yetkiler (ör. sadece okuma ofis, vardiya şefi) | ❌ Henüz geliştirilmemiş | Rol listesi sabit (`ROLES`); izin matrisi veri değil kod |
| Kurumsal SSO / kullanıcı yönetimi dizini | ⛔ Kapsam dışı (şimdilik) | İleride OIDC entegrasyonu olabilir; İK/kimlik yönetimi YOYO'nun işi değil |

---

## 4. Akıllı yükleme algoritması

Kaynak: `public/engine.js:54-80` (`AXLE`, `axleLoads`, `axleWarn`), `engine.js:90-185` (`makePlan`), `engine.js:198, 232` (`loadSide`), `engine.js:788-800` (`pickupFit`).

| Alt madde | Durum | Teknik ayrıntı |
|---|---|---|
| Araç iç ölçüleri | ✅ Mevcut ve çalışıyor | `VT` araç tipleri (tır/kamyon/kamyonet) iç boy/en/yükseklik; sıra sıra taban yerleşimi |
| Kapasite (ağırlık) | ✅ Mevcut ve çalışıyor | Toplam kg / araç limiti; aşımda plan hatası |
| Hacim | ✅ Mevcut ve çalışıyor | Taban ve hacim doluluğu istatistiği |
| Aks yükü | 🟡 Mevcut ama eksik | Moment tabanlı tahmin, her durak sonrası yeniden hesap, ön aks %20 kuralı, kaydırma önerisi var. **Aks değerleri araç tipine sabit tipik değerler**; plakaya özgü boş aks ağırlığı, dingil mesafesi ve yasal limit (2918 sayılı KTK yönetmeliği) girilemiyor |
| Ağırlık merkezi | 🟡 Mevcut ama eksik | Yalnızca boyuna (x) ağırlık merkezi; **yanal (y) denge ve yükseklik (z) ağırlık merkezi** hesaplanmıyor |
| İstif dayanımı | ✅ Mevcut ve çalışıyor | `stack`, `maxLayers`, `maxTopKg`, `fragile` |
| Sabitleme / bağlama (EN 12195-1) | ❌ Henüz geliştirilmemiş | Boşluk, kayma, gerekli spanzet sayısı hesabı yok |
| Ürün uyumluluğu | 🟡 Mevcut ama eksik | Gıda–ADR çakışması **sipariş doğrulamasında uyarı** (`engine.js:519`), toplama işlerinde **engel** (`engine.js:794-795`). `makePlan` içinde ayrıştırma/ayırıcı mesafesi yok; ADR sınıfları arası yasak yok (bkz. başlık 8) |
| Yükleme yönü / kapı tarafı | 🟡 Mevcut ama eksik | `loadSide` (arka/yan/üst) alanı var (`engine.js:232`), plan her zaman arka kapıdan yükleme varsayıyor; yan yükleme planı yok |
| Teslimat sırası (LIFO) | ✅ Mevcut ve çalışıyor | `stopSeq` ile çok duraklı LIFO; son durak kabin tarafına |
| **Üç bağımsız doğrulama çıktısı** | 🟡 Mevcut ama eksik | `makePlan` tek bir `{seq, stats, notes, errors}` döndürüyor; uyarılar tek listede karışık. İstenen yapı yok: **(a) fiziksel yerleşim** (sığma, istif, kırılgan), **(b) ağırlık/kapasite** (toplam, aks, CoG), **(c) teslimat erişilebilirliği** (her durakta o durağın yükü kapıdan erişilebilir mi). (c) LIFO sıralamasıyla dolaylı sağlanıyor ama ayrıca doğrulanıp raporlanmıyor |
| Plan versiyonu / onayı | ❌ Henüz geliştirilmemiş | Plan her çağrıda yeniden üretiliyor (`s.plan`); kim hangi planı onayladı, hangi sürüme göre yüklendi kaydı yok |

---

## 5. Kantar ve mühür

Kaynak: `server.js:515-538` (`weigh`, `seal`), `server.js:217-220` (`usedSeals`), `server.js:688-712` (`pickup`/yeniden mühür), `engine.js:17` (`TOL = 0.03`), `engine.js:238, 545` (`seal2`).

| Alt madde | Durum | Teknik ayrıntı |
|---|---|---|
| Dara | 🟡 Mevcut ama eksik | `s.tare` araç kartında elle girilen sabit değer; giriş tartımı (boş araç tartımı) yok |
| Brüt | ✅ Mevcut ve çalışıyor | Yüklemeci kantar değerini girer (`weigh.kg`) |
| Net | 🟡 Mevcut ama eksik | Ayrı saklanmıyor; beklenen = dara + Σ brüt ürün kg. Net (brüt − dara) ile ürün netKg karşılaştırması yok |
| Beklenen / gerçekleşen | ✅ Mevcut ve çalışıyor | `s.weigh = {kg, expected, diff}` |
| Tolerans | 🟡 Mevcut ama eksik | Sabit ±%3 (`TOL`); araç/müşteri/ürün bazlı değil; ayarlardan değiştirilemiyor |
| Tolerans aşımı onayı | 🟡 Mevcut ama eksik | Aşımda yalnızca **yüklemecinin kendi açıklaması** yetiyor; ofis/vardiya şefi onayı (ikinci kişi) yok — SoD eksikliği |
| Tartım kanıtı | ✅ Mevcut ve çalışıyor | Kantar fotoğrafı zorunlu, SHA-256 + sunucu zamanı |
| Kantar entegrasyonu | ❌ Henüz geliştirilmemiş | Değer elle giriliyor; kantar cihazından/kantar yazılımından (seri port, TCP, dosya) okuma veya kantar fişi numarası alanı yok |
| Mühür no | ✅ Mevcut ve çalışıyor | Ofis atar; tüm araçlarda benzersiz (`usedSeals`), yüklemeci okutur, uyuşmazlık hata sayacına ve kayda geçer |
| Mühür tipi | ❌ Henüz geliştirilmemiş | Tip (plastik, kablo, cıvata/ISO 17712 "H" sınıfı, elektronik) alanı yok |
| İkinci mühür | 🟡 Mevcut ama eksik | `info.seal2` bilgi alanı ve benzersizlik var; sahada okutulmuyor/doğrulanmıyor |
| Append-only mühür olay geçmişi | 🟡 Mevcut ama eksik | `sealCheck` + `reseals[]` (toplamada yeni mühür) + `s.log`. Ayrı olay tablosu değil; **araç silinince geçmiş de siliniyor** |
| Teslim anında mühür kontrolü | ❌ Henüz geliştirilmemiş | `deliver` mühür sormuyor; alıcıda "mühür sağlam / numara eşleşiyor / kırık" kaydı ve fotoğrafı yok |

---

## 6. Durum makinesi ve POD

Kaynak: `engine.js:8` (`STATUS`), `engine.js:656, 821` (`PICKUP_STATUS`), `server.js:448-770` (`ACTIONS`).

Mevcut araç durumları: `ATANDI → HAZIR → YUKLENIYOR → YUKLENDI → TARTILDI → SEVK → YOLDA → BOS`
Hedef: `Planlandı → Araç Atandı → Yükleme Başladı → Yüklendi → Sevke Hazır → Yola Çıktı → Teslimatta → Teslim Edildi` + istisnalar.

| Hedef durum | Durum | Teknik ayrıntı |
|---|---|---|
| Planlandı | ❌ Henüz geliştirilmemiş | Araç oluşturulduğu anda `ATANDI`; araçsız sipariş/plan aşaması yok |
| Araç Atandı | ✅ Mevcut ve çalışıyor | `ATANDI` (+ `HAZIR`: tüm birimler hazırlık alanında okutuldu) |
| Yükleme Başladı | ✅ Mevcut ve çalışıyor | `YUKLENIYOR` (`start`) |
| Yüklendi | ✅ Mevcut ve çalışıyor | `YUKLENDI` (`close`) → `TARTILDI` (`weigh`) |
| Sevke Hazır | ✅ Mevcut ve çalışıyor | `SEVK` (mühür doğrulandı) |
| Yola Çıktı | ✅ Mevcut ve çalışıyor | `YOLDA` (`depart`, ya da ilk teslimle otomatik) |
| Teslimatta | 🟡 Mevcut ama eksik | Ayrı durum yok; `YOLDA` içinde "durağa varıldı" olayı yok |
| Teslim Edildi | 🟡 Mevcut ama eksik | Sipariş düzeyinde `o.delivered`; aracın tüm siparişleri bitince açık bir "teslim tamamlandı" durumu yok (araç doğrudan `empty` → `BOS`). **Önemli:** `empty` (`server.js:736-752`) teslim edilmemiş siparişleri açıklama girilince `delivered = {bulk: true, note: 'Araç boşaltıldı olarak kapatıldı'}` ile **teslim edilmiş gibi** işaretliyor; raporlar bunları teslim sayıyor. Gerçek teslim ile toplu kapatma ayrılmalı |
| Kısmi teslimat | ❌ Henüz geliştirilmemiş | Satır/adet düzeyinde teslim yok |
| Teslim Edilemedi | ❌ Henüz geliştirilmemiş | Neden kodu (alıcı yok, adres kapalı, red) yok; sipariş ya teslim edildi ya da bekliyor |
| İade | ❌ Henüz geliştirilmemiş | Geri dönen yükün depoya kabul akışı yok (toplama işlerinde `docReturn` yalnızca evrak için) |
| İptal (araç/sevkiyat) | 🟡 Mevcut ama eksik | Toplama işleri `IPTAL` olabiliyor; araç için iptal = **kalıcı silme** veya `reset`; iz kalmıyor |
| Satır bazında teslimat kapatma | ❌ Henüz geliştirilmemiş | Teslim edilen/eksik/hasarlı adet, satır notu, alıcı adı-imza yok |
| Geçiş tablosu (merkezi) | 🟡 Mevcut ama eksik | Geçişler her `ACTIONS` fonksiyonunda `if (s.status !== ...)` olarak dağınık; tek bir izinli geçiş tablosu ve geçersiz geçişi merkezi reddeden katman yok |
| POD (toplama/MT işleri) | ✅ Mevcut ve çalışıyor | `podoc`: 1–4 fotoğraf, SHA-256, belge no → `TAMAMLANDI` → MT/ofis kontrolü → `KAPANDI` / geri gönderme |

---

## 7. Kurumsal güvenilirlik

Kaynak: `server.js:210` (`log`), `server.js:203` (`savePhoto`), `store.js:28-43, 117-126` (fotoğraflar), `public/app.js:55-130` (çevrimdışı kuyruk), `server.js:889, 927, 997, 1024` (DELETE uç noktaları), `server.js:176` (gövde sınırı).

| Alt madde | Durum | Teknik ayrıntı |
|---|---|---|
| Değiştirilemez audit trail | 🟡 Mevcut ama eksik | `s.log[]` kodda yalnızca ekleniyor (t, who, text, level). Eksikler: **eski/yeni değer yok** (ör. `edit` hangi alanı neyden neye değiştirdi bilinmiyor), **gerekçe alanı yalnızca bazı işlemlerde**, kullanıcı **adla** kaydediliyor (id değil — personel adı değişince iz kopuyor), kayıt **araç belgesinin içinde** (araç silinince gidiyor), zincirleme özet (hash chain) yok |
| Araç dışı nesnelerin denetimi | ❌ Henüz geliştirilmemiş | Personel, ürün kartı, ayarlar (mühür, GS1 öneki, depo konumu, rota), toplama işleri için merkezi olay kaydı yok |
| Kalıcı silme | 🟡 Mevcut ama eksik | Personel/ürün/araç/iş silme **hard delete**; kullanılıyorsa engelleniyor, ama silinen kaydın izi tutulmuyor. Yumuşak silme (`deletedAt`) yok |
| Onay mekanizmaları | 🟡 Mevcut ama eksik | Var olanlar: sorun bildiriminde ofis kararı (`resolve`), MT evrak kontrolü (`close/reopen`), şoför talebi (`closeRequest`). Eksik: kantar sapması, mühür değişikliği, sipariş düşürme, sıfırlama (`reset`) ve silme için ikinci kişi onayı |
| Çevrimdışı kuyruk | 🟡 Mevcut ama eksik | Yalnızca `scan` ve `place` kuyruğa alınıyor (`localStorage yoyo-oq-<uid>`). Fotoğraf, kantar, mühür, teslim çevrimdışı yapılamıyor |
| Idempotency | 🟡 Mevcut ama eksik | İstemci işlem kimliği (`opId`) yok; tekrar gönderim yalnızca durum kontrolleriyle "yumuşak" engelleniyor (ör. "zaten okutuldu"). Ağ kesintisinde yanıtı kaybolan `deliver`/`weigh` tekrarı farklı sonuç üretebilir |
| Senkronizasyon çakışma çözümü | 🟡 Mevcut ama eksik | Sunucu her kuyruk öğesini yeniden doğruluyor; reddedilenler kullanıcıya gösteriliyor. Cihaz zamanı ile sunucu zamanı ayrı tutulmuyor (çevrimdışı olayın gerçek zamanı kayboluyor) |
| Fotoğraf SHA-256 + sunucu zamanı | ✅ Mevcut ve çalışıyor | `savePhoto`: SHA-256, sunucu `t`, `yoyo_photos` tablosu; tür/boyut sınırı |
| Fotoğraf cihaz zamanı / konum / EXIF | ❌ Henüz geliştirilmemiş | Çekim zamanı, GPS ve cihaz kimliği kaydedilmiyor; sunucu zamanı ile çekim zamanı farkı denetlenemiyor |
| Kayıt hatası tutarlılığı | 🟡 Mevcut ama eksik | Eşzamanlı kayıp güncelleme düzeltildi (P0-02); ama işlemler belleği önce değiştiriyor, veritabanı hatasında bellek–DB ayrışıyor (P2-02) |
| Yedekleme / dışa aktarma | 🟡 Mevcut ama eksik | `/api/export` (ofis, JSON) var; zamanlanmış yedek ve geri yükleme yok |

---

## 8. Hazırlık alanı (staging), sevk envanteri ve ADR

Kaynak: `server.js:448-470` (`scan` → `HAZIR`), `engine.js:204-240` (`INFO_FIELDS`: `dock`, `vehicleAdr`, `loadSide`), `engine.js:328-367` (ADR alanları), `engine.js:519, 551, 793-795`.

| Alt madde | Durum | Teknik ayrıntı |
|---|---|---|
| Hazırlık alanında okutma doğrulaması | ✅ Mevcut ve çalışıyor | Tüm birimler okutulmadan araç `HAZIR` olmuyor; yanlış ürün/fazla birim engelleniyor |
| Hazırlık alanı / rampa ana verisi | ❌ Henüz geliştirilmemiş | `info.dock` serbest metin; tanımlı lokasyon listesi, kapasite (palet yeri) yok |
| Rampa/alan rezervasyonu ve randevu | ❌ Henüz geliştirilmemiş | Zaman dilimi, çakışma kontrolü, araç geliş kaydı yok |
| Sevk envanteri (hangi palet hangi alanda bekliyor) | ❌ Henüz geliştirilmemiş | Birimin fiziksel konumu (`stagedAt`) tutulmuyor; yalnızca `scanned` zamanı var |
| Stok rezervasyonu / ayırma | ⛔ Kapsam dışı | WMS'in işi; YOYO yalnızca WMS'in ayırdığı birimi doğrular |
| ADR: UN no, sınıf, ambalaj grubu, tünel kodu, LQ | ✅ Mevcut ve çalışıyor | Ürün kartında doğrulamalı alanlar (`engine.js:362-367`, `validateProduct`) |
| ADR: aracın ADR uygunluğu | ✅ Mevcut ve çalışıyor | ADR'li siparişte `vehicleAdr` zorunlu (`engine.js:551`), toplama işinde engel (`engine.js:793`) |
| ADR yerleşimi | 🟡 Mevcut ama eksik | ADR birimler kapı tarafına, üstüne yük konmadan (`engine.js:100-121`); sınıflar arası ayrım yok |
| ADR 7.5.2 birlikte yükleme yasakları | ❌ Henüz geliştirilmemiş | Sınıf matrisi (ör. 1 ile 5.1, 4.1+1) yok; yalnızca gıda–ADR kontrolü var |
| ADR 1.1.3.6 muafiyet puanı | ❌ Henüz geliştirilmemiş | Taşıma kategorisi × miktar hesabı ve "1000 puan" eşiği yok; turuncu plaka/sürücü belgesi gerekliliği hesaplanmıyor |
| Sürücü ADR belgesi | ❌ Henüz geliştirilmemiş | Personel kartında ADR sürücü belgesi ve geçerlilik tarihi yok |
| ADR yükleme kontrol listesi | ❌ Henüz geliştirilmemiş | Turuncu plaka, yangın söndürücü, yazılı talimat, KKD, etiketler için zorunlu adım yok |
| ADR taşıma evrakı (5.4.1) | ❌ Henüz geliştirilmemiş | UN no + uygun sevkiyat adı + sınıf + PG + tünel kodu satırlarıyla belge çıktısı yok |

---

## 9. KPI, çoklu depo / müşteri, API/EDI hazırlığı

Kaynak: `public/app.js:1260-1294` (`vReport`), `public/dagitim.js` (`distReport`), `server.js:1040` (`/api/export`), `public/import.js`, `server.js:967`.

| Alt madde | Durum | Teknik ayrıntı |
|---|---|---|
| Operasyon KPI'ları | 🟡 Mevcut ama eksik | Var: toplam araç, ortalama yükleme süresi (atamadan sevke), engellenen hata, ortalama hacim doluluğu, hatasız tamamlama oranı, yüklemeci performansı, araç bazlı kantar sapması, dağıtım özeti. Eksik: **OTIF**, zamanında çıkış (planlanan vs gerçek), rampa bekleme süresi, teslim süresi, POD tamamlanma süresi, istisna oranları (kısmi/red/iade), tarih aralığı filtresi ve trend |
| Rapor dışa aktarma | ✅ Mevcut ve çalışıyor | Excel/yazdırma, JSON dışa aktarma |
| Çoklu depo | ❌ Henüz geliştirilmemiş | Tek `settings.depot`; kayıtlarda `siteId` yok, kullanıcı-depo ataması yok |
| Çoklu müşteri (3PL) / multi-tenancy | ❌ Henüz geliştirilmemiş | Kayıtlarda `tenantId` yok; tüm veri tek kiracı. MT rolü müşteri değil iç rol |
| İçe aktarma (Excel/CSV) | ✅ Mevcut ve çalışıyor | Ürün ve sipariş içe aktarma, doğrulama raporu |
| Dış sistem API'si | ❌ Henüz geliştirilmemiş | Tüm API oturum çerezine bağlı; makine kimliği (API anahtarı/OAuth istemci), sürümlü `/api/v1`, OpenAPI tanımı yok |
| Webhook / olay yayını | ❌ Henüz geliştirilmemiş | SSE yalnızca kendi istemcileri için; dış sisteme "yüklendi/sevk/teslim" bildirimi yok |
| EDI (DESADV/ASN, IFTSTA, RECADV) | ❌ Henüz geliştirilmemiş | GS1 EANCOM / XML mesaj üretimi yok; SSCC ve sipariş verisi bunun için hazır |
| e-İrsaliye | ⛔ Kapsam dışı | GİB e-İrsaliye düzenleme ERP'nin işi; YOYO irsaliye no'yu alır ve POD'u geri verir |
| Finans, faturalama, navlun maliyeti | ⛔ Kapsam dışı | ERP/TMS |

---

## Özet tablo

| Başlık | ✅ | 🟡 | ❌ | ⛔ |
|---|---|---|---|---|
| 1. Ürün ana verisi | 8 | 8 | 0 | 1 |
| 2. İzlenebilirlik | 4 | 4 | 1 | 0 |
| 3. RBAC | 3 | 3 | 2 | 1 |
| 4. Yükleme algoritması | 5 | 5 | 2 | 0 |
| 5. Kantar ve mühür | 4 | 5 | 3 | 0 |
| 6. Durum makinesi ve POD | 6 | 4 | 5 | 0 |
| 7. Kurumsal güvenilirlik | 1 | 7 | 2 | 0 |
| 8. Staging ve ADR | 3 | 1 | 7 | 1 |
| 9. KPI / tenancy / API | 2 | 1 | 5 | 2 |

**En kritik altı boşluk:**
1. **Denetim izi** araç belgesine gömülü, eski/yeni değer içermiyor ve silmeyle kayboluyor (7).
2. **Kayıt düzeyinde yetki**: şoför başka aracın teslimini yapabiliyor (3, P2-01).
3. **POD sipariş düzeyinde ve kanıtsız**; kısmi/teslim edilemedi/iade yok (2, 6).
4. **Yükleme planı tek çıktı**; üç bağımsız doğrulama ve plan onayı yok (4).
5. **ADR 7.5.2 / 1.1.3.6** kuralları ve kontrol listesi yok (8).
6. **Araç boşaltma (`empty`) teslim edilmemiş siparişleri teslim edildi olarak kapatıyor**; POD ve KPI verisini bozuyor (6).
