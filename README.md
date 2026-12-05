# YOYO – Yükleme ve Operasyon Yönetim Platformu

**Canlı demo:** https://yoyo-fatn.onrender.com · `main` dalına yapılan her commit Render'da otomatik yayınlanır.

Ofis, yüklemeci ve forklift operatörünü aynı canlı sistemde buluşturan web uygulaması.
Depodaki bir bilgisayarda çalışır; telefonlar, tabletler ve el terminalleri aynı Wi-Fi üzerinden tarayıcıyla bağlanır. Uygulama mağazası gerekmez.

## Kurulum (bir kez)

1. Sunucu olacak bilgisayara **Node.js 18 veya üstünü** kurun: https://nodejs.org (LTS sürümü).
2. `yoyo-app` klasörünü bu bilgisayara kopyalayın.

Başka paket kurulumu gerekmez.

## Çalıştırma

- **Mac:** `YOYO-Baslat.command` dosyasına çift tıklayın.
- **Windows:** `YOYO-Baslat.bat` dosyasına çift tıklayın.
- **Terminal:** klasörde `npm start`

Açılan pencere iki adres yazar:

```
Bu bilgisayardan:  http://localhost:8080
Depodaki cihazlar: http://192.168.1.8:8080
```

Depodaki telefon ve tabletlerde ikinci adresi açın. Ana ekrana ekleyerek uygulama gibi kullanabilirsiniz.
Pencere açık kaldığı sürece sistem çalışır. Sunucu bilgisayarının uykuya geçmemesi gerekir.

> Windows güvenlik duvarı ilk açılışta izin sorarsa **Özel ağlar** için izin verin.

## İlk giriş ve güvenlik

Kurulumla gelen örnek hesaplar:

| Kişi | Rol | PIN |
|---|---|---|
| Ofis Yöneticisi | Ofis | 1234 |
| Ahmet Yılmaz | Yüklemeci | 1111 |
| Mehmet Kaya | Yüklemeci | 2222 |
| Ali Forklift | Forklift operatörü | 3333 |

**Canlı kullanıma geçmeden önce:** Ofis Paneli → *Personel ve Erişim* bölümünden gerçek personeli ekleyin, örnek hesapları pasifleştirin ve ofis PIN'ini değiştirin.
Örnek araçlarla başlamak istemiyorsanız ilk çalıştırmadan önce `data` klasörünü silin; boş başlamak için ofisten örnek araçları silebilirsiniz.

- PIN'ler şifrelenmiş (scrypt) saklanır. 8 hatalı denemeden sonra o cihaz 10 dakika bekletilir.
- Yüklemeci yalnızca kendisine atanan araçları, forklift operatörü yalnızca yüklemesi süren araçları görür.
- Mühür numarası sahadakilere gösterilmez; fiziksel mühürden okutulup sistemdeki numarayla karşılaştırılır.
- Tüm kurallar sunucuda uygulanır: doğrulanmadan yükleme başlatılamaz, plan dışı yük ve yanlış mühür reddedilir, fotoğraflar zorunludur.

## Akış

1. **Ofis** aracı, plakayı, yüklemeciyi, mühür numarasını ve siparişleri atar. Barkod etiketlerini yazdırır.
2. **Yüklemeci** hazırlık alanındaki tüm barkodları okutur → **Yükler Burada** onayı → yükleme planı aktif olur.
3. **Forklift operatörü** ekranında sıradaki yükü, sırasını, konumunu (sol/orta/sağ), katını ve yönünü görür; yükü okutarak onaylar.
4. Belirlenen aşamalarda fotoğraf istenir (boş araç, yarı, son).
5. Yüklemeci görevi kapatır → **kantar** ağırlığı ve fotoğrafı (±%3 üzeri sapmada açıklama zorunlu).
6. **Mühür** numarası okutulur, fotoğrafı çekilir → araç **Sevke Hazır**.
7. Ofis tüm adımları canlı izler; **Raporlar** sayfasında süreler, hatalar, doluluk ve personel performansı yer alır.

## Barkod okuma

- **El terminali / Bluetooth barkod okuyucu:** klavye gibi çalışır, her cihazda kullanılabilir (önerilen).
- **Telefon kamerası:** Android'de Chrome ile ve yalnızca **HTTPS** bağlantıda çalışır. HTTPS için sertifika dosyalarını `data/cert.pem` ve `data/key.pem` olarak koyun; sunucu otomatik olarak HTTPS'e geçer.
- Fotoğraf çekme HTTP'de de çalışır.

## Veriler ve yedek

- Tüm kayıtlar: `data/db.json`
- Fotoğraf kanıtları: `data/photos/`
- **Yedek:** `data` klasörünü düzenli olarak harici diske veya buluta kopyalayın. Ofis panelinden JSON dışa aktarımı da alınabilir.

## Eğitim / deneme modu

`npm run demo` (veya `YOYO_DEMO=1 node server.js`) ile başlatıldığında ekranlarda "Demo" düğmeleri görünür: barkod okuyucu ve kamera olmadan akışı denemek için.
Canlı kullanımda **demo modunu açmayın**.

## Ayarlar (ortam değişkenleri)

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | 8080 | Sunucu portu |
| `YOYO_DATA` | `./data` | Veri klasörü |
| `YOYO_DEMO` | kapalı | `1` ise demo düğmeleri görünür |

## İnternette yayınlama (Render)

Depo kökündeki `render.yaml` ile Render'da tek tıkla yayınlanabilir:
Render → **New → Blueprint** → bu GitHub reposunu seçin → `YOYO_ADMIN_PIN` değerini kendiniz girin → **Apply**.

| Değişken | Açıklama |
|---|---|
| `YOYO_ADMIN_PIN` | Ofis Yöneticisi PIN'i (yalnızca rakam). Mutlaka belirleyin. |
| `TRUST_PROXY=1` | Bulut vekil sunucusunun arkasında doğru IP ve HTTPS çerezi için |
| `YOYO_SEED_DEMO=0` | Örnek personel ve araçları oluşturmaz |
| `YOYO_DEMO=1` | Demo düğmelerini gösterir (deneme/tanıtım sitesi için) |

> **Önemli:** Render'ın ücretsiz planında disk kalıcı değildir. Sunucu yeniden başladığında, yeni sürüm yüklendiğinde ya da 15 dakika kullanılmayıp uyuduğunda tüm kayıtlar ve fotoğraflar silinir. Ücretsiz kurulum tanıtım ve deneme içindir. Gerçek operasyon için kalıcı disk (Render ücretli plan + Disk, `YOYO_DATA` diskin yoluna ayarlanır) ya da depodaki yerel sunucu kurulumu kullanılmalıdır.

## Sınırlar ve sonraki adımlar

- Planlama motoru kural tabanlı bir optimizasyondur (ağırlık, istif, kırılganlık, ADR, taban yerleşimi). Gerçek yükleme verisi biriktikçe öğrenen bir modelle geliştirilebilir.
- Tek sunucu bilgisayarında çalışır. Birden çok depo veya internet üzerinden erişim için bulut sunucusu ve gerçek bir veritabanına (ör. PostgreSQL) taşınmalıdır.
- ERP/WMS entegrasyonu, LiDAR tarama ve kamera ile otomatik doğrulama vizyondaki sonraki sürümlerdir.
