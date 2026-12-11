# YOYO Entegrasyon API (v1)

Makine tarafından okunur tanım: [`docs/openapi.json`](openapi.json) (çalışan sunucuda `GET /api/v1/openapi.json`, insan okunur sayfa `/api-docs.html`).
`openapi.json` dosyası `integrations.js` içindeki `openapi()` çıktısından üretilir; uç nokta değişince yeniden üretin:

```bash
node -e "const E=require('./public/engine.js');const I=require('./integrations.js')({db:()=>({settings:{}}),E});require('fs').writeFileSync('docs/openapi.json',JSON.stringify(I.openapi(),null,2)+'\n')"
```

## Kapsam

YOYO gerçeğin kaynağı değildir: sipariş ve ürün ana verisi ERP/WMS'ten gelir, YOYO saha yürütmesini doğrular ve olay/kanıt verisini (durum, SSCC, kantar, POD) geri verir.

| Uç nokta | Yöntem | Yetki | Açıklama |
|---|---|---|---|
| `/api/v1/integrations/ping` | GET | read | Anahtar ve kapsam kontrolü |
| `/api/v1/integrations/products` | GET / POST | read / write | Ürün ana verisi; POST `sku` ya da `product_id` ile ekler/günceller (yalnızca müşteri ve tesis kısıtı olmayan anahtar; kısıtlı anahtar 403) |
| `/api/v1/integrations/orders` | GET / POST | read / write | Siparişler ve POD sonucu; POST “Planlandı” sevkiyat oluşturur (201) |
| `/api/v1/integrations/orders/{order_no}` | GET | read | Tek sipariş |
| `/api/v1/integrations/shipments` | GET | read | Sevkiyatlar, evre ve durum geçmişi |
| `/api/v1/integrations/shipments/{id}` | GET | read | Sevkiyat ayrıntısı |
| `/api/v1/integrations/shipments/{id}/cancel` | POST | write | Yükleme başlamadan iptal (gerekçe zorunlu) |
| `/api/v1/integrations/sscc/{code}` | GET | read | SSCC / birim izlenebilirliği |
| `/api/v1/integrations/weighings` | GET | read | Kantar tartımları |
| `/api/v1/integrations/pod` | GET | read | Satır ve SSCC bazında teslim kanıtı |
| `/api/v1/integrations/webhook-events` | GET | read | Olay türleri |

## Kimlik doğrulama ve izolasyon

- Başlık: `X-API-Key: yoyo_<id>_<gizli>` ya da `Authorization: Bearer …`. Anahtar sunucuda yalnızca SHA-256 özeti olarak saklanır, ekranda bir kez gösterilir.
- Yetki: `read`, `write`. Anahtar müşteri listesi ve tesis listesiyle sınırlanabilir; kapsam dışı kayıtlar listelenmez, doğrudan istenirse 404 döner.
- Hız sınırı: anahtar başına dakikada 600 istek (429).
- Her yanıtta `tenant_id` bulunur (kurulum başına tek kiracı; `db.settings.tenantId`).
- Yazma isteklerinde `Idempotency-Key` (8–64 karakter) başlığı aynı isteğin iki kez işlenmesini önler; tekrar istekte ilk yanıt `replayed: true` ile döner.
- API ile yapılan her değişiklik denetim izine `API · <anahtar adı>` aktörüyle yazılır. Anahtar oluşturma/iptal de denetlenir.

## Webhook

Ofis kullanıcısı Ayarlar → Entegrasyon bölümünden adres ve olay seçer. Olaylar:

| Olay | Ne zaman |
|---|---|
| `shipment.status_changed` | Her durum geçişi (from, to, evre) |
| `pod.completed` | Bir siparişin teslim kaydı girildi |
| `pod.exception` | Teslim kısmi ya da teslim edilemedi |
| `followup.created` | Yeniden teslimat / iade / hasar tutanağı talebi açıldı |
| `weighing.recorded` | Kantar tartımı kabul edildi |

Başlıklar: `X-YOYO-Event`, `X-YOYO-Delivery`, `X-YOYO-Timestamp`, `X-YOYO-Signature`.
İmza: `sha256=` + HMAC-SHA256(gizli anahtar, `zaman damgası + "." + ham gövde`). Alıcı, zaman damgasının 5 dakikadan eski olmadığını da kontrol etmelidir.
Güvenlik: iç ağ, döngü (localhost), bağlantı yerel / bulut metadata (169.254.169.254) ve ayrılmış adreslere webhook tanımlanamaz ve gönderilmez; adres her gönderimde DNS çözümlemesinden sonra yeniden denetlenir, yönlendirme izlenmez.
Olaylar veri kaydedildikten sonra gönderilir; 2xx dışı yanıtta toplam 4 deneme yapılır (`YOYO_WEBHOOK_RETRY_MS` × 5^(n-1)). Webhook müşteri listesiyle sınırlanabilir.

## Durum makinesi

`Planlandı → Araç Atandı → Yükleme Başladı → Yüklendi → Sevke Hazır → Yola Çıktı → Teslimatta → Teslim Edildi`
İstisnalar: `Kısmi Teslimat`, `Teslim Edilemedi`, `İade`, `İptal`. Geçiş tablosu `public/engine.js` → `TRANSITIONS`; tabloda olmayan geçiş sunucuda reddedilir ve işlem geri alınır.
API alanı `status` iç durum kodunu (ör. `HAZIR`, `TARTILDI`), `phase` yukarıdaki evreyi verir.
