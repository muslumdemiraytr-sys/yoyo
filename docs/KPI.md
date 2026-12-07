# YOYO Operasyon KPI Tanımları

Hesap: `public/engine.js` → `kpiRow`, `kpiAgg`, `kpiCompute`. Uç: `GET /api/kpi` (yalnızca ofis; kullanıcının tesis yetkisine göre süzülür).
“Planlandı” ve “İptal” sevkiyatlar hesaba katılmaz. Tarih filtresi sevkiyatın oluşturulma zamanına göre, İstanbul saatiyle uygulanır.

| KPI | Tanım | Payda |
|---|---|---|
| Ortalama yükleme süresi | `times.loadStart` → `times.loadDone` (dk) | Yüklemesi biten sevkiyatlar |
| Araç doluluğu (ağırlık / hacim) | Yükleme planı `stats.weight` / `stats.volume` | Planı olan sevkiyatlar |
| İlk seferde doğru yükleme | Hata sayacı 0, hatalı okutma / okutma geri alma / sorun kaydı / araçtan çıkarma yok, yükleme geri alınmamış | Yüklemesi biten sevkiyatlar |
| Zamanında teslim | Teslim zamanı ≤ teslim penceresi bitişi (yoksa kesin saat + 15 dk) ve ≤ teslim tarihi; “Teslim Edilemedi” zamanında sayılmaz | Zaman hedefi olan ve POD'u girilmiş siparişler |
| Araç bekleme | Kapı girişi → yükleme başlangıcı; kapı girişi → yola çıkış (yoksa mühürleme) | Kapı girişi kaydı olan sevkiyatlar |
| Hasarsız ve tam teslim | POD sonucu “Teslim Edildi”, hasarlı ve fazla adet 0 | POD'u girilmiş siparişler |
| Kantar sapması | |gerçek net − beklenen net| / beklenen > tolerans (`weighTolPct`) | Tartılan sevkiyatlar |
| Mühür uygunsuzluğu | Mühür olayı KIRIK / UYUSMAZ ya da mühür olayı kaydı | Mühürlenen sevkiyatlar |
| Rampa verimliliği | Rampa başına sevkiyat, ortalama yükleme süresi, saatte yüklenen birim | Rampası atanmış sevkiyatlar |

Kırılımlar (`by`): `facility` (depo/tesis), `dock` (rampa), `shift` (vardiya; yükleme başlangıcı, yoksa kapı girişi ya da oluşturulma saati), `vtype` (araç tipi), `group` (ürün grubu = ürün kartı `category`), `customer`.
Ürün grubu ve müşteri kırılımında bir sevkiyat birden çok gruba girebilir; müşteri kırılımında teslim KPI'ları yalnızca o müşterinin siparişleriyle hesaplanır.

Rapor ekranı (Rapor sekmesi → Operasyon KPI'ları): filtreler, kırılım tablosu; bir satıra tıklayınca o kırılım filtre olur ve sevkiyat listesine inilir, oradan sevkiyat detayına geçilir.
