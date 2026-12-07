# YOYO — Uygulama Planı (Implementation Plan)

**Tarih:** 6 Aralık 2026 · **Girdi:** `docs/GAP_ANALYSIS.md` · **Durum:** Taslak, onay bekliyor. Bu planın hiçbir adımı henüz uygulanmadı.

## Genel ilkeler

- **Ürün sınırı korunur:** ERP/WMS/TMS işlevi eklenmez (bkz. `CLAUDE.md`). Her yeni özellik "yükleme yürütme, sevk doğrulama, saha kanıtı" sorusuna cevap vermelidir.
- **Bağımlılıksız yaklaşım sürer:** Yeni npm paketi gerekmez; gerekiyorsa ayrıca onay istenir.
- **Geriye dönük uyumluluk:** Mevcut JSONB kayıtları migrasyonla dönüştürülür; okuma tarafı eski biçimi de anlar. Canlı verinin yedeği alınmadan migrasyon çalıştırılmaz.
- **Her iş bağımsız yayınlanabilir:** Bir faz içindeki maddeler küçük, ayrı commit'ler hâlinde; her biri yerel uçtan uca test + regresyon (mevcut 47 kontrol) ile.
- **Dosya deposu modu da desteklenir:** Her migrasyon hem PostgreSQL hem `data/` dosya modunda çalışmalı.

## Faz 0 — Ön koşul: migrasyon çatısı (Faz 1'in ilk işi)

| Adım | Ayrıntı |
|---|---|
| DB | `yoyo_schema (version int PRIMARY KEY, name text, applied_at timestamptz)` tablosu. `store.js` içinde `MIGRATIONS = [{v, name, pg(sql), file(db)}]` dizisi; açılışta eksik sürümler sırayla, tek transaction içinde uygulanır. Dosya modunda `data/schema.json` |
| Kural | Migrasyonlar yalnızca ileri; her biri idempotent (`IF NOT EXISTS`, alan yoksa ekle) |
| Test | Boş veritabanı, mevcut canlı biçiminde örnek veri ve yarıda kesilen migrasyon senaryoları |

---

## Faz 1 — Operasyonel güvenilirlik

> **Durum (7 Aralık 2026, yerel, commit edilmedi):** Faz 0 ve 1.1, 1.2, 1.3, 1.4, 1.5, 1.7 uygulandı; ayrıca ürün ana verisi / GS1 (GTIN–SSCC ayrımı, lot/SKT/seri doğrulaması, `GET /api/trace`) eklendi. **1.6 (yumuşak silme) ve 1.8 (`empty` düzeltmesi) henüz yapılmadı.**
> Şema: `yoyo_schema` + PG v1–v5 (`yoyo_audit` ve `yoyo_seal_events` yalnızca ekleme, `yoyo_ops`, fotoğraf meta); veri migration'ları v1–v5 (`db.schema.version`).
> Testler: Faz 1 uçtan uca 95/95 (dosya), 92/92 + 15/15 (PostgreSQL), eski veritabanından yükseltme 13/13; regresyon 46/48 (kalan 2 hata Faz 1 öncesinden), MT 39/39, silme 21/21.

**Amaç:** Verinin ve yetkinin güvenilir olması; sonraki fazların üzerine kurulacağı denetim ve kimlik temeli.

### 1.1 Değiştirilemez denetim izi (audit trail)

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | `yoyo_audit (id bigserial PK, t timestamptz DEFAULT now(), actor_id text, actor_name text, actor_role text, entity text, entity_id text, action text, before jsonb, after jsonb, reason text, device_t timestamptz, op_id text, prev_hash text, hash text)`. İndeksler: `(entity, entity_id)`, `(t)`, `(op_id)`. Uygulama kullanıcısına `UPDATE/DELETE` yetkisi verilmez (veya `BEFORE UPDATE OR DELETE` tetikleyicisiyle reddedilir). Dosya modunda `data/audit.ndjson` (yalnızca ekleme) |
| Sunucu | `audit(u, entity, id, action, before, after, reason)` yardımcı fonksiyonu; `hash = sha256(prev_hash + kayıt)` zinciri. Tüm `ACTIONS`, personel/ürün/ayar/iş uç noktaları ve silmeler bu fonksiyonu çağırır. `edit` için alan bazlı fark (`diff(before, after)`) kaydedilir. Mevcut `s.log` arayüz için kalır, ama kaynak `yoyo_audit` olur |
| API | `GET /api/audit?entity=&id=&from=&to=&actor=` (ofis), `GET /api/audit/verify` (zincir bütünlüğü) |
| Ekran | Araç detayında "Değişiklik geçmişi" sekmesi (eski → yeni, gerekçe); Raporlar'da filtrelenebilir denetim listesi |

### 1.2 Kayıt düzeyinde yetki ve oturum güvenliği

| Katman | Değişiklik |
|---|---|
| Sunucu | `ACTIONS` tanımına `owner: (s, u) => bool` eklenir; şoför işlemleri (`depart, deliver, request, pickup, drop, empty, podoc`) için `s.driverId === u.id` merkezi olarak kontrol edilir (P2-01). Yüklemeci/forklift için `loaderId` / atanmış araç kontrolü aynı yoldan |
| Sunucu | PIN değişiminde ve personel pasifleştirmede `store.deleteSessionsOf(uid)` (P2-03) |
| Sunucu | `/api/login-users` yalnızca güvenilir cihaz çerezi olan cihazlara ad listesi döner; diğerleri ad yazarak girer (P2-04) |
| DB migrasyonu | `users[].pinChangedAt`, `sessions.created_at` karşılaştırması |
| Ekran | Giriş ekranında güvenilmeyen cihaz için "Kullanıcı adı" alanı |

### 1.3 Görev ayrılığı ve onay mekanizması

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | `yoyo_approvals (id, entity, entity_id, kind, requested_by, requested_at, payload jsonb, decided_by, decided_at, decision, reason)` |
| Sunucu | Onay gerektiren işlemler: kantar toleransı aşımı, araç sıfırlama (`reset`), sipariş düşürme (`dropOrder`), mühür no değişikliği, yükleme başladıktan sonra silme. Kural: `decided_by !== requested_by`. Onay bekleyen araç bir sonraki duruma geçemez |
| Ayar | `settings.approvals = { weighTol: true, reset: true, ... }` — küçük depolarda kapatılabilir; kapalıysa denetim izine "tek kişi onayı" yazılır |
| API | `POST /api/approvals/:id/decide {decision, reason}`; `GET /api/approvals?open=1` |
| Ekran | Ofis panelinde "Onay bekleyenler" kutusu; yüklemeci ekranında "Ofis onayı bekleniyor" durumu |

### 1.4 Çevrimdışı idempotency ve senkronizasyon kuyruğu

| Katman | Değişiklik |
|---|---|
| İstemci | Her işlem `opId` (UUID v4, `crypto.randomUUID`) ve `deviceT` ile gönderilir. Kuyruk `scan/place` dışında `issue`, `deliver`, `weigh`, `seal`, `podoc` için de genişletilir (fotoğraflar IndexedDB'de bekler). Sıra korunur; reddedilen öğe kullanıcıya gösterilir |
| DB migrasyonu | `yoyo_ops (op_id text PK, uid text, action text, result jsonb, t timestamptz)`; 30 gün saklama |
| Sunucu | `POST /api/shipments/:id/:action` başlığında `Idempotency-Key` / gövdede `opId`; aynı `opId` ikinci kez gelirse saklı sonuç döner, işlem tekrar uygulanmaz. Olaya `deviceT` (cihaz zamanı) ve `t` (sunucu zamanı) ayrı yazılır; fark eşiği aşarsa uyarı |
| Ekran | Üst çubukta "Bekleyen N işlem" rozeti ve detay listesi |

### 1.5 Kanıt bütünlüğü

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | `yoyo_photos` tablosuna `device_t timestamptz, lat float8, lng float8, device_id text, uploader_id text` |
| İstemci | Çekim zamanı ve (izin verilirse) konum fotoğrafla birlikte gönderilir |
| Sunucu | Sunucu zamanı esas; cihaz zamanı farkı > 10 dk ise kayda işaret; fotoğraf silinmez (araç silinse de 1.6'ya göre saklanır) |

### 1.6 Yumuşak silme ve saklama

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | Tüm varlıklara `deletedAt`, `deletedBy`, `deleteReason` |
| Sunucu | `DELETE` uç noktaları gerekçe ister ve kaydı gizler; kalıcı temizleme yalnızca saklama süresi dolunca (ayar, varsayılan 2 yıl) ve denetim izine yazılarak |
| Ekran | Silme pencerelerinde zorunlu "Gerekçe" alanı; ofiste "Silinenler" filtresi |

### 1.7 Kantar ve mühür sağlamlaştırma

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | `s.weigh` → `{gross, tare, tareSource: 'KART'|'TARTIM', net, expected, diff, tolPct, ticketNo, approvalId}`; `s.seals[] = {no, type, role: 'ANA'|'IKINCI'|'YENI', appliedAt, appliedBy, photo, removedAt, removedBy, reason}`; `settings.weighTolPct` |
| Sunucu | Tolerans ayardan; aşımda 1.3 onayı. `seal2` girilmişse sahada ikinci okutma zorunlu. Mühür olayları `yoyo_audit`'e |
| API | Mevcut `weigh`/`seal` işlemlerine `ticketNo`, `tareKg` (isteğe bağlı giriş tartımı), `sealType` alanları |
| Ekran | Kantar adımında "Kantar fiş no" ve isteğe bağlı giriş tartımı; mühür adımında tip seçimi |

### 1.8 Boşaltma (`empty`) düzeltmesi

| Katman | Değişiklik |
|---|---|
| Sunucu | `empty` artık teslim edilmemiş siparişleri `delivered` yapmaz; `undelivered = {reason, t, who}` olarak işaretler (Faz 3 durumları gelene kadar ara biçim) |
| Ekran / Rapor | Raporlarda "toplu kapatılan" ayrı gösterilir |

**Faz 1 bitti sayılma ölçütü:** Regresyondaki P2-01 ve P2-03 kontrolleri geçer; tüm yazma işlemleri `yoyo_audit`'te; aynı `opId` iki kez gönderilince tek etki; tolerans aşımı ikinci kişi onayı olmadan sevke geçemez.

---

## Faz 2 — Depo hazırlık, yükleme algoritması ve ADR

> **Durum (7 Aralık 2026, yerel, commit edilmedi):** 2.1, 2.3 ve 2.4 uygulandı; testler `npm test` (Faz 2 motor 65, uçtan uca 66 kontrol).
> - **Hazırlık:** alanlar `db.settings.zones` içinde (`DEPO`/`RAMPA`/`HAZIRLIK`/`KARANTINA`; veri migration v6), `/api/zones` ve `/api/staging`. Birim durumu `E.unitStage`: Rezerve → Toplanıyor → Hazırlık alanında → Yüklendi, ayrıca Karantina. Eylemler: `pick`, `stage`, `quarantine`, `release` (ofis, görev ayrılığı), `setStaging`. Başka sevkiyata rezerve birim okutulursa (`scan`, `stage`, `pick`, `place`) engellenir; rezerve olduğu sevkiyata `misScans`, olay kaydı ve denetim izi (`misscan`) yazılır. Planda öngörülen `yoyo_dock_slots` / rampa randevu takvimi **yapılmadı**.
> - **Üç doğrulama:** `makePlan(..., opts)` çıktısında `validation.physical/weight/access` (her biri `ok`, `level`, `issues[]`); `GET /api/shipments/:id/plan`. Atama, düzenleme ve `start` yalnızca üçü de hatasızken geçer. Ofisin ayrıca plan onayı (`approvePlan`) **yapılmadı**: hatasız plan yüklemeye açılır.
> - **ADR:** ürün kartında `secondaryHazard`, `adrCompat`, `adrCategory`, `adrQty`, `adrEQ` (API: `proper_shipping_name`, `secondary_hazard`, `packing_group`, `transport_category`, `limited_excepted_quantity` …). `E.adrAssess` (7.5.2.1/7.5.2.2/7.5.2.4, 7.5.4, 1.1.3.6 puanı, LQ/EQ, tünel kodu), `E.adrChecklist` ve `adrCheck` eylemi; zorunlu maddeler ve uygunluk hataları `seal` → SEVK geçişini engeller. Sürücü ADR belgesi atamada artık yalnızca tam ADR'de (muafiyet dışı) zorunlu. Basitleştirmeler motor yorumunda yazılı; yazdırılabilir 5.4.1 evrakı (`adr-doc`) **yapılmadı**.

**Amaç:** Depo çıkış kapısında "doğru ürün, doğru araç, doğru yerleşim, yasal uygunluk" kararının kanıtlı ve ayrıştırılmış verilmesi.

### 2.1 Hazırlık alanı ve rampa

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | `settings.locations[] = {id, kind: 'RAMPA'|'HAZIRLIK', name, capacity (palet), adrAllowed, tempZone}`; `s.dockId`, `s.stagingId`; `units[].stagedAt {loc, t, who}`; `yoyo_dock_slots (id, dock_id, start, end, shipment_id, status)` |
| Sunucu | `scan` işlemi okutulan konumu (`loc`) kaydeder; hazırlık alanı kapasitesi aşılırsa uyarı; ADR birim ADR'ye uygun olmayan alana okutulursa hata. Rampa rezervasyonunda çakışma kontrolü |
| API | `GET/POST /api/locations`, `GET/POST/DELETE /api/dock-slots`, `POST /api/shipments/:id/arrive` (araç rampaya geldi) |
| Ekran | Ofis: lokasyon tanımları, gün bazlı rampa çizelgesi; yüklemeci: okutmada alan seçimi; rapor: rampa bekleme süresi |
| Sınır | Stok rezervasyonu ve raf adresi **yok** (WMS'in işi) |

### 2.2 Ürün ana verisi tamamlama

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | Ürün kartına `volumeM3` (hesaplanan, dış kaynakla karşılaştırma için `volumeM3Ext`), `packType` (KOLI, VARIL, IBC, CUVAL, PALET…). Satıra `lineNo`, `serials[]`; birime `lot`, `expiry`, `serial` |
| Sunucu | Okutmada GS1 AI (01) GTIN, (10) lot, (17) SKT, (21) seri çözümlenir; `lotControl/serialControl` ürünlerde okutulan değer satırla eşleşmezse **hata**. `thisSideUp` planda dikkate alınır (üzerine yatay istif yok) |
| Ekran | Ürün kartında m³ ve ambalaj tipi; okutmada lot/seri sonucu |

### 2.3 Yükleme algoritması: üç bağımsız doğrulama

| Katman | Değişiklik |
|---|---|
| Engine | `makePlan` çıktısı genişletilir: `validation = { physical: {ok, issues[]}, weight: {ok, issues[], axles, cog: {x, y, z}}, access: {ok, issues[], perStop[]} }`. **physical:** sığma, istif katı, `maxTopKg`, kırılgan, `thisSideUp`, ADR ayrımı. **weight:** toplam, aks (plaka bazlı değerlerle), boyuna + yanal + düşey ağırlık merkezi. **access:** her durakta o durağın birimlerinin önünde başka durağın birimi kalıyor mu (simülasyon), yan yüklemede (`loadSide`) kapı tarafına göre |
| Engine | Sabitleme tahmini (EN 12195-1 basitleştirilmiş): kayma katsayısı, boşluk uzunluğu, önerilen spanzet sayısı — **uyarı** düzeyinde |
| DB migrasyonu | Araç kartına (plaka ana verisi) `axleProfile {empty[], max[], wheelbase}`; `s.planVersion`, `s.planApproved {by, t, hash}` |
| Sunucu | Yükleme başlamadan plan onayı (`approvePlan`); `start` onaylı plan ister; plan değişirse onay düşer |
| API | `GET /api/shipments/:id/plan` (üç doğrulama ayrı), `POST /api/shipments/:id/approvePlan` |
| Ekran | Plan ekranında üç ayrı kart (yeşil/sarı/kırmızı): "Fiziksel yerleşim", "Ağırlık ve aks", "Teslimat erişimi"; yandan görünüşte ağırlık merkezi işareti |

### 2.4 ADR

| Katman | Değişiklik |
|---|---|
| Engine | `ADR_MIX` tablosu (ADR 7.5.2.1 sınıf × sınıf yasak/izin); `adrPoints(lines)` (1.1.3.6: taşıma kategorisi × miktar, eşik 1000); LQ ve muafiyet sonuçları |
| DB migrasyonu | Ürün kartına `adrCategory` (0–4), `adrQtyUnit` (kg/L); personel kartına `adrLicenseNo`, `adrLicenseExp`; `s.adrChecklist {items[], who, t, photo}` |
| Sunucu | Plan/sipariş doğrulamasında yasaklı sınıf birleşimi **hata**; puan > 1000 ise araç ADR belgesi + sürücü ADR belgesi (geçerlilik tarihiyle) zorunlu; ADR'li araçta kontrol listesi tamamlanmadan `seal` yapılamaz |
| API | `POST /api/shipments/:id/adrCheck`; `GET /api/shipments/:id/adr-doc` (5.4.1 taşıma evrakı, yazdırılabilir HTML) |
| Ekran | Ürün kartında taşıma kategorisi; araç detayında ADR özeti (puan, sınıflar, uyarılar); yüklemecide adım adım kontrol listesi (turuncu plaka, söndürücü, yazılı talimat, KKD, etiketler); yazdırılabilir ADR taşıma evrakı |

**Faz 2 bitti sayılma ölçütü:** Plan üç ayrı doğrulama döndürür ve onaysız yükleme başlamaz; yasak ADR birleşimi ve süresi geçmiş sürücü belgesi sevki engeller; lot/seri takipli üründe yanlış okutma hata verir.

---

## Faz 3 — Sevkiyat/POD ve raporlama

**Amaç:** Teslimatın satır düzeyinde kanıtlanması, istisnaların yönetilmesi ve verinin dış sistemlere açılması.

> **Durum (7 Aralık 2026, yerel, commit edilmedi):** Uygulandı. Durum makinesi (`engine.js` `TRANSITIONS`, `server.js` `setStatus`/`runAction`; geçersiz geçiş geri alınır), satır ve SSCC bazlı POD (`deliver`; alıcı, imza ya da e-onay, sebep kodu, hasar ve irsaliye fotoğrafı, GPS, sunucu zamanı), otomatik takip talepleri (yeniden teslimat → yeni “Planlandı” sevkiyat, depoya iade → `returnIn`), `assign`/`gateIn`/`cancel`, KPI ucu `GET /api/kpi` ve rapor ekranı (filtre, kırılım, detaya inme; tanımlar `docs/KPI.md`), tesis izolasyonu (`facilityId`, ofis kullanıcısı tesis yetkisi), `integrations.js` (v1 API, API anahtarı, müşteri/tesis kapsamı, HMAC imzalı webhook, OpenAPI; `docs/API.md`). Veri biçimi sürüm 7. Testler: Faz 3 motor 53, uçtan uca 120 kontrol. Kurulum başına tek kiracı (`tenantId`); çok kiracılı barındırma kapsam dışı bırakıldı.

### 3.1 Genişletilmiş durum makinesi

| Katman | Değişiklik |
|---|---|
| Engine | Merkezi geçiş tablosu `TRANSITIONS = { PLANLANDI: ['ATANDI','IPTAL'], ATANDI: [...], ... }`; araç durumları: `PLANLANDI, ATANDI, HAZIR, YUKLENIYOR, YUKLENDI, TARTILDI, SEVK, YOLDA, TESLIMATTA, TAMAMLANDI, IPTAL` (+ `BOS` geriye uyumluluk için `TAMAMLANDI`'ya eşlenir). Sipariş durumları: `BEKLIYOR, TESLIM, KISMI, TESLIM_EDILEMEDI, IADE` |
| DB migrasyonu | Mevcut `BOS` → `TAMAMLANDI`; mevcut `delivered.bulk` → `TESLIM_EDILEMEDI` (neden: "Toplu kapatma"); `yoyo_shipments.status` güncellenir |
| Sunucu | Tüm işlemler `transition(s, to, u, reason)` üzerinden; tabloda olmayan geçiş 409 döner. Yeni işlemler: `arriveStop` (TESLIMATTA), `cancel` (gerekçe + onay), `failDelivery`, `returnToDepot` |
| Ekran | Durum rozetleri ve filtreler güncellenir; araç zaman çizelgesi |

### 3.2 Satır bazında POD

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | `o.pod = { t, deviceT, who, receiverName, receiverTitle, signature (PNG, SHA-256), photos[], lat, lng, sealCheck: {no, intact, photo}, lines: [{lineNo, ordered, delivered, short, damaged, reasonCode, note}] }`; `settings.podReasons[]` (eksik, hasarlı, red, alıcı yok, adres kapalı…) |
| Sunucu | `deliver` → `pod` işlemi: satır toplamı = sipariş adedi; fark varsa neden kodu zorunlu; sonuç `TESLIM` / `KISMI` / `TESLIM_EDILEMEDI`. İlk teslimde mühür kontrolü (numara eşleşmesi, sağlam/kırık, fotoğraf) zorunlu; kırık mühürde ofise uyarı ve denetim kaydı |
| API | `POST /api/shipments/:id/pod {orderNo, lines[], receiverName, signature, photos[], sealCheck, opId, deviceT}`; `GET /api/orders/:no/pod` (kanıt paketi) |
| Ekran | Şoför: durağa varış → mühür kontrolü → satır listesi (+/− adet, neden) → imza alanı (canvas) → fotoğraf → onay. Ofis/MT: POD görüntüleyici ve yazdırılabilir teslim tutanağı |

### 3.3 İade ve teslim edilemeyen yük

| Katman | Değişiklik |
|---|---|
| Sunucu | `TESLIM_EDILEMEDI`/`KISMI` satırlar araç depoya döndüğünde `returnScan` ile okutularak kabul edilir; okutulmayan birim "kayıp" olarak işaretlenir |
| Sınır | İade stok girişi ve kredi notu **yok** (WMS/ERP); YOYO iade bildirimini dış sisteme iletir |
| Ekran | Depoda "Dönen yük kabulü" listesi |

### 3.4 KPI ve raporlama

| Katman | Değişiklik |
|---|---|
| Sunucu | `GET /api/reports/kpi?from=&to=&site=` sunucu tarafında hesaplar: **OTIF** (zamanında ve tam teslim), zamanında çıkış (planlanan vs `departed`), rampa bekleme, yükleme süresi, ilk seferde doğru yükleme (engellenen hata / birim), kantar sapma dağılımı, POD tamamlanma süresi, kısmi/red/iade oranları, mühür uyuşmazlıkları |
| Ekran | Raporlar'da tarih aralığı, depo filtresi, trend grafikleri, CSV/Excel dışa aktarma |

### 3.5 Entegrasyon hazırlığı (API/EDI)

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | `yoyo_api_keys (id, name, key_hash, scopes[], created_by, created_at, revoked_at)`; `yoyo_webhooks (id, url, events[], secret_hash, active)`; `yoyo_outbox (id, event, payload, attempts, next_at, delivered_at)` |
| Sunucu | `Authorization: Bearer <anahtar>` ile makine erişimi; sürümlü uç noktalar `/api/v1/orders` (içe), `/api/v1/shipments/:id` (durum), `/api/v1/events` (olay akışı). Webhook teslimi outbox deseniyle (tekrar dene, HMAC imza) |
| Olaylar | `shipment.loaded`, `shipment.dispatched`, `order.delivered`, `order.partial`, `order.failed`, `seal.broken` |
| EDI | GS1 DESADV (ASN) ve POD/RECADV için JSON→EANCOM/XML dönüştürücü **modülü** (ayrı dosya, isteğe bağlı) |
| Belge | `docs/api/openapi.yaml` |
| Ekran | Ofis ayarlarında API anahtarları ve webhook yönetimi |

### 3.6 Çoklu depo hazırlığı (multi-tenancy temeli)

| Katman | Değişiklik |
|---|---|
| DB migrasyonu | Tüm varlıklara `siteId` (varsayılan `'MAIN'`); `settings.sites[]` (depo, adres, GS1 öneki, mühür serisi); `users[].sites[]` |
| Sunucu | `view(u)` ve tüm sorgular `siteId` ile filtrelenir; SSCC sayacı depo bazlı |
| Ekran | Üst çubukta depo seçici (birden fazla depoya yetkili kullanıcılar için) |
| Sınır | Tam 3PL çok kiracılı (müşteri başına veri yalıtımı) yapı bu fazda **yalnızca `tenantId` alanı ve filtre katmanı** olarak hazırlanır; faturalama yok |

**Faz 3 bitti sayılma ölçütü:** Her teslimat satır düzeyinde POD ile kapanır; kısmi/teslim edilemedi/iade raporlanır; dış sistem API anahtarıyla sipariş gönderip teslim olayını webhook ile alabilir.

---

## Önerilen sıra ve tahmini büyüklük

| Sıra | İş | Bağımlılık | Büyüklük |
|---|---|---|---|
| 1 | Faz 0 migrasyon çatısı | — | Küçük |
| 2 | 1.2 Kayıt düzeyi yetki + oturum (P2-01/03/04) | — | Küçük |
| 3 | 1.8 `empty` düzeltmesi | — | Küçük |
| 4 | 1.1 Denetim izi | Faz 0 | Orta |
| 5 | 1.6 Yumuşak silme | 1.1 | Küçük |
| 6 | 1.4 Idempotency + kuyruk | Faz 0 | Orta |
| 7 | 1.3 Onaylar + 1.7 Kantar/mühür | 1.1 | Orta |
| 8 | 1.5 Kanıt bütünlüğü | — | Küçük |
| 9 | 2.3 Üç doğrulama | — | Orta–büyük |
| 10 | 2.4 ADR | 2.3 | Orta |
| 11 | 2.2 Ana veri + GS1 AI | — | Orta |
| 12 | 2.1 Hazırlık/rampa | Faz 0 | Orta |
| 13 | 3.1 Durum makinesi | 1.1 | Orta |
| 14 | 3.2 Satır POD + 3.3 İade | 3.1, 1.4 | Büyük |
| 15 | 3.4 KPI | 3.2 | Orta |
| 16 | 3.5 API/webhook, 3.6 çoklu depo | 1.1 | Büyük |

## Riskler

- **Tek süreç + bellek içi `db`:** Denetim, onay ve outbox tabloları ayrı yazıldığı için bellek–DB tutarlılığı (P2-02) Faz 1'de ele alınmalı (işlem önce DB'ye, sonra belleğe ya da hata durumunda bellek geri alımı).
- **Render ücretsiz planı:** Uyku ve yeniden başlatmalar outbox/webhook gecikmesine yol açar; ücretli plana geçiş Faz 3.5 öncesi değerlendirilmeli.
- **Veri büyümesi:** `yoyo_meta` içindeki tek JSONB belge (personel, ürün, işler) büyüdükçe her kayıtta yeniden yazılıyor; Faz 2'de ürünler ve toplama işleri ayrı tablolara taşınmalı.
- **Kullanıcı eğitimi:** Satır POD ve ADR kontrol listesi saha süresini uzatır; ayarlarla kademeli açılabilir olmalı.
