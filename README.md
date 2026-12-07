# YOYO – Depo Yükleme, Sevkiyat Doğrulama ve Saha Operasyon Yönetim Platformu

**Canlı site:** https://yoyo-fatn.onrender.com · `main` dalına yapılan her commit Render'da otomatik yayınlanır.

Ofis, yüklemeci, forklift operatörü, şoför ve müşteri temsilcisini (beş rol) aynı operasyon ekranında buluşturan web uygulaması. ERP ya da tam kapsamlı depo yönetim sistemi (WMS) değildir: sipariş ve ürün verisini bu sistemlerden alır; yükleme, sevk doğrulama ve teslim adımlarını kayıt altına alır.
Depodaki bir bilgisayarda çalışır; telefonlar, tabletler ve el terminalleri aynı Wi-Fi üzerinden tarayıcıyla bağlanır. Uygulama mağazası gerekmez.

## Kurulum (bir kez)

1. Sunucu olacak bilgisayara **Node.js 18 veya üstünü** kurun: https://nodejs.org (LTS sürümü).
2. `yoyo-app` klasörünü bu bilgisayara kopyalayın.

Klasörde bir kez `npm install` çalıştırın (yalnızca PostgreSQL bağlantı paketi kurulur; yerel dosya modunda zorunlu değildir).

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

Yerel kurulumda (varsayılan) gelen örnek hesaplar:

| Kişi | Rol | PIN |
|---|---|---|
| Ofis Yöneticisi | Ofis | 1234 |
| Ahmet Yılmaz | Yüklemeci | 1111 |
| Mehmet Kaya | Yüklemeci | 2222 |
| Ali Forklift | Forklift operatörü | 3333 |
| Hasan Şoför | Şoför | 4444 |

**Canlı kullanım:** `YOYO_SEED_DEMO=0` ve `YOYO_DEMO=0` ile başlatın. Bu ayarla:
- Yalnızca Ofis Yöneticisi hesabı oluşturulur (PIN: `YOYO_ADMIN_PIN`).
- Daha önce oluşmuş örnek veriler her açılışta temizlenir: hiç işlem görmemiş örnek araçlar silinir; PIN'i hâlâ varsayılan olan örnek personel silinir (kayıtlarda adı geçiyorsa pasifleştirilir).
- Demo düğmeleri gizlenir.

Ardından Ofis Paneli → Ayarlar → *Personel ve Erişim* bölümünden gerçek personeli ekleyin (ad, rol, PIN):
- **Yüklemeci** ve **Forklift Operatörü:** depo içi yükleme ekranlarını kullanır.
- **Şoför:** rolü *Şoför* seçilir; araç şoföre *Dağıtım ve Alım* ekranından atanır. Şoför yalnızca kendisine atanan aracın rotasını, duraklarını ve teslim (POD) ekranını görür.
- **Müşteri Temsilcisi:** rolü *Müşteri Temsilcisi* seçilir; açılan *Yetkili müşteriler* alanına temsilcinin işlerini göreceği müşteriler yazılır (boşsa kısıt yoktur). Temsilci *İşlerim* ekranından müşteri işlerini açar ve izler; sürücü kimliği gibi kişisel bilgileri göremez.
- **Ofis:** birden çok depo tanımlıysa ofis kullanıcısı *Tesisler* düğmesiyle belirli tesislerle sınırlanabilir.
Örnek araçlarla başlamak istemiyorsanız ilk çalıştırmadan önce `data` klasörünü silin; boş başlamak için ofisten örnek araçları silebilirsiniz.

- PIN'ler şifrelenmiş (scrypt) saklanır. 8 hatalı denemeden sonra o cihaz 10 dakika bekletilir.
- Yüklemeci yalnızca kendisine atanan araçları, forklift operatörü yalnızca yüklemesi süren araçları görür.
- Mühür numarası sahadakilere gösterilmez; fiziksel mühürden okutulup sistemdeki numarayla karşılaştırılır.
- Tüm kurallar sunucuda uygulanır: doğrulanmadan yükleme başlatılamaz, plan dışı yük ve yanlış mühür reddedilir, fotoğraflar zorunludur.

## Ana sayfa ve yardım

Giriş ekranının altında YOYO'nun ne olduğunu ve nasıl kullanıldığını anlatan ana sayfa bölümleri yer alır: YOYO nedir, kim ne yapar (ofis, yüklemeci, forklift), altı adımda bir sevkiyat, ilk gün yapılacaklar, özellikler ve sık sorulanlar. Giriş yaptıktan sonra aynı içerik her rolde **Nasıl kullanılır?** sekmesinde açılır. Türkçe ve İngilizce gösterilir.

Ana sayfada hareketli öğeler vardır: döngüyle değişen başlık, kendi kendine oynayan yükleme demosu (barkod doğrulama → plana göre yerleştirme → kantar → mühür → sevke hazır), kayan yetenek şeridi ve kaydırınca beliren bölümler. Demo yalnızca ekranda görünürken oynar; cihazda "hareketi azalt" ayarı açıksa animasyonlar kapanır ve içerik sabit gösterilir.

Giriş sonrası panellerde de hareket vardır; ekran her canlı güncellemede yeniden çizildiği için yalnızca bir şey değiştiğinde oynar: sekmeye girince kartlar sırayla belirir ve gösterge sayıları sayarak gelir, ilerleme çubukları eski değerden yeni değere kayar, durumu değişen araç satırı kısa süre parlar, hata mesajı sallanır / onay mesajı belirir, forklift ekranında sıradaki yük kayarak gelir, araç "Sevke Hazır" olunca kısa bir onay kutlaması gösterilir. Canlı bağlantı noktası ve o anki adım hafifçe nabız atar. "Hareketi azalt" açıksa bunlar da kapanır.

### İkonlar ve illüstrasyonlar

Arayüzde emoji kullanılmaz; tüm simgeler tek bir SVG ikon setinden gelir. Set 24 px ızgarada çizilir: 2 px yuvarlak kontur, dolgu yok ve renk `currentColor`. Mesaj başındaki ✓ ⚠ ⏳ gibi simgeler, sunucudan gelse bile ekranda aynı setin ikonuna çevrilir. Set `public/img/ikonlar/` klasöründedir: `sprite.svg` ve her ikonun ayrı dosyası. Kaynağı `tools/ikon_build.py`; yeni ikon orada tanımlanır ve şu komutla sprite, ayrı dosyalar ve `public/img/onizleme.html` önizlemesi yeniden üretilir:

```
python3 tools/ikon_build.py
```

Boş ve bekleme durumu illüstrasyonları `public/img/illustrasyonlar/` klasöründedir: boş araç listesi, yükleme tamam, sorun bekliyor, veri yok ve bağlantı yok. Hepsi aynı çizgi dilindedir: 3 px çizgi, açık turkuaz zemin lekesi, turkuaz vurgu ve tek bir mercan dikkat noktası. Sayfaya satır içi eklendikleri için açık ve koyu temaya kendiliğinden uyarlar.

## Akış

1. **Ofis** aracı, plakayı, yüklemeciyi, mühür numarasını ve siparişleri atar; isterse sürücü, rampa randevusu, belge ve yük koşullarını da girer. Barkod etiketlerini yazdırır.
2. **Yüklemeci** hazırlık alanındaki tüm barkodları okutur → **Yükler Burada** onayı → yükleme planı aktif olur.
3. **Forklift operatörü** ekranında sıradaki yükü, sırasını, konumunu (sol/orta/sağ), katını ve yönünü görür; yükü okutarak onaylar.
4. Belirlenen aşamalarda fotoğraf istenir (boş araç, yarı, son).
5. Yüklemeci görevi kapatır → **kantar** ağırlığı ve fotoğrafı (±%3 üzeri sapmada açıklama zorunlu).
6. **Mühür** numarası okutulur, fotoğrafı çekilir → araç **Sevke Hazır**.
7. Araç depodan çıkınca **Dağıtımda**; şoför durakları sırayla onaylar. Araç boşalınca ofis ya da şoför **Boşaltıldı · Beklemede** olarak işaretler; plaka yeni göreve atanabilir.
8. Ofis tüm adımları canlı izler; **Raporlar** sayfasında süreler, hatalar, doluluk ve personel performansı yer alır.

## Araç ataması bilgileri

*Yeni Araç Ataması* formunda plaka, araç tipi, yüklemeci, mühür ve daranın altında açılır kapanır bölümler vardır. Alanlar SAP EWM, Manhattan, Oracle WMS, Infor WMS ve Blue Yonder'daki taşıma birimi ve rampa randevusu alanlarından, e-İrsaliye, CMR ve ADR gerekliliklerinden derlendi. Hepsi isteğe bağlıdır; doldurulanlar doğrulanır.

| Bölüm | Alanlar |
|---|---|
| Araç ve taşıyıcı | Dorse plakası, yabancı plaka ve ülkesi, taşıma şekli (FTL, LTL, konteyner, frigo, dağıtım), taşıyıcı firma ve VKN, konteyner no ve tipi, araç ADR belgesi ve geçerliliği, araç temizlik kontrolü |
| Sürücü | Ad soyad, telefon, TCKN, SRC belge türü ve geçerliliği, ADR eğitim belgesi ve geçerliliği |
| Rampa ve randevu | Rampa/kapı, randevu türü (canlı / dorse bırak), randevu başlangıç-bitiş, planlanan çıkış, öncelik |
| Yükleme koşulları | Yükleme şekli (arka, yan, üst), sıcaklık aralığı, palet takası ve adedi, ikinci mühür |
| Belgeler ve referanslar | e-İrsaliye no, sefer referansı, booking no, CMR no, Incoterms 2020, gümrük beyannamesi, transit belge (T1 / TIR karnesi) |
| Varış ve rota | Varış yeri, güzergâh |
| Notlar | Yükleme talimatı (sahada görünür), ofis notu |

## Ürün kartları

*Ofis Paneli → Ürün Kartları* listesinde ürünler ad, stok kodu, barkod, marka veya kategoriyle aranır. **+ Yeni ürün** ve **Düzenle** aynı pencereyi açar. Alanlar Oracle WMS ürün ana verisi (barkod, koli adedi, kat başına koli / palet kat sayısı, lot zorunluluğu, raf ömrü, tehlikeli madde), Infor WMS (net/brüt ağırlık, giriş/çıkış raf ömrü), SAP EWM (depolama koşulu) ile ADR ve GTİP gerekliliklerinden derlendi.

| Bölüm | Alanlar |
|---|---|
| Kimlik ve barkod | Stok kodu, ürün adı*, ürün barkodu (GTIN / EAN-13), koli barkodu (GTIN-14), kategori, marka, tedarikçi, stok birimi, pasif |
| Ölçü, ambalaj ve palet | Boy*, en*, yükseklik*, brüt ağırlık*, net ağırlık, koli içi adet, bir kattaki koli (Ti), palet kat sayısı (Hi), palet tipi |
| İstif ve elleçleme | İstiflenebilir, azami istif katı, üstüne binebilecek azami yük, kırılgan, bu taraf yukarı |
| Tehlikeli madde (ADR) | ADR sınıfı, UN numarası, resmî taşıma adı, ambalaj grubu, tünel kodu, sınırlı miktar (LQ) |
| Saklama koşulları | Saklama sınıfı (ortam, serin, soğuk zincir, donuk), sıcaklık aralığı, nemden korunma, gıda ürünü |
| İzlenebilirlik ve raf ömrü | Lot zorunlu, SKT takibi, seri no takibi, stok çıkış kuralı (FIFO / FEFO / LIFO), toplam raf ömrü, sevkte asgari kalan raf ömrü |
| Ticari ve gümrük | GTİP / HS kodu, menşe ülke, birim değer, para birimi |
| Notlar | Elleçleme talimatı (forklift ekranında görünür) |

\* zorunlu.

**Kontroller:** Barkodlar GS1 kontrol hanesiyle doğrulanır ve başka üründe kayıtlıysa reddedilir. Net ağırlık brütten büyük olamaz; Ti, Hi, koli içi adet, istif katı ve raf ömrü tam sayı ve makul aralıkta olmalı; sıcaklık aralığı tutarlı olmalı; UN numarası 4 hane, GTİP 6–12 hane, menşe 2 harf olmalı. Uyarılar: ADR'li üründe UN numarası veya ambalaj grubu yok, sıcaklık saklama sınıfının dışında, FEFO kuralı ama SKT takibi kapalı, ürün hem gıda hem ADR.

**Yükleme planına ve siparişlere etkisi**
- *Azami istif katı* ve *üstüne binebilecek azami yük* yükleme planında uygulanır: plan bu sınırları aşan istif yapmaz.
- Pasif ürün yeni siparişte seçilemez.
- Sipariş girerken: lot takipli ürüne lot, SKT takipli ürüne son kullanma tarihi girilmemişse; kalan raf ömrü ürünün sevk sınırının altındaysa; aynı araçta gıda ile ADR'li ürün varsa; soğuk zincir ürünü olup araçta sıcaklık kontrolü açılmamışsa ya da araç sıcaklığı ürün aralığının dışındaysa uyarı verilir.
- Bir ürün kartı değiştiğinde yüklemesi başlamamış araçların planı yeni değerlerle hesaplanır ve bu araçların olay kaydına not düşülür; yüklemesi başlamış araçların planı değişmez.

## Sipariş bilgileri

Her siparişin kutusunda, ürün satırlarının altında **Sipariş ayrıntıları** bölümü açılır. Alanlar Infor WMS sevk siparişi (istenen sevk tarihi, teslim tarihi, lot rotasyonu), Oracle WMS sipariş başlığı/satırı, SAP EWM teslimat ve Manhattan dağıtım siparişi yapısından, e-İrsaliye teslim adresi gerekliliğinden derlendi. Hepsi isteğe bağlıdır.

| Bölüm | Alanlar |
|---|---|
| Referanslar | Sipariş türü (satış, transfer, iade, ihracat, numune), müşteri PO, ERP satış sipariş no, cari kod, irsaliye no, fatura no, öncelik |
| Teslimat noktası | Alıcı unvanı, teslim noktası kodu (şube / GLN), adres, ilçe, il, posta kodu, ülke, teslim alacak kişi ve telefonu, **teslim sırası (durak no)** |
| Tarih ve teslim penceresi | İstenen sevk tarihi, istenen teslim tarihi, teslim saat aralığı, alıcıda boşaltma randevusu |
| Elleçleme ve sevk koşulları | Palet tipi (EUR, endüstriyel, tek yön, müşteri paleti), azami palet yüksekliği, asgari kalan raf ömrü, müşteri etiketi, karışık palet, kısmi sevk kabulü |
| Ticari bilgiler | Mal bedeli, kapıda tahsilat, para birimi, Incoterms |
| Notlar | Sipariş notu (sahada görünür), teslimat notu |
| Ürün satırları | Her satır için parti / lot no, son kullanma tarihi (SKT), müşteri ürün kodu, satır notu |

**Çok duraklı yükleme (LIFO):** Siparişlere teslim sırası girilirse yükleme planı son durağın yükünü kabin tarafına, ilk durağınkini kapı tarafına koyar ve farklı durakların yüklerini üst üste koymaz. Forklift ekranında her yükün durak numarası görünür.

**Kontroller**
- Atamayı durdurur: posta kodu (5 hane, il koduyla başlar), ülke kodu, telefon, teslim penceresi sırası, sevk tarihinin teslim tarihinden sonra olması, para birimi seçilmeden tutar, eksi tutar, palet yüksekliği (50–300 cm), raf ömrü, teslim sırası (1–99), **SKT'si geçmiş ürün**.
- Uyarı verir: teslim veya sevk tarihi geçmiş; teslimde kalan raf ömrü alıcının istediğinden az; ürün paleti alıcının yükseklik sınırını veya palet tipini aşıyor; ihracatta Incoterms yok ya da ülke TR; aynı teslim sırası birden çok siparişte; bazı siparişlerde sıra eksik.

**Kim neyi görür:** Teslim alacak kişinin adı ve telefonu yalnızca ofiste görünür; yüklemeci ve forklift ekranlarına ve teslim raporuna gönderilmez. Yüklemeci sipariş kartında teslim noktasını, ili, durak numarasını, palet tipi ve etiket koşullarını, lot/SKT'yi ve sipariş notunu görür.

Sipariş bilgileri yükleme başlamadan *Detay → Araç bilgilerini düzenle* ile değiştirilebilir. Excel'de **Siparişler** (her alan bir sütun) ve **Sipariş satırları** (lot, SKT) sayfalarına, teslim raporunun sipariş tablosuna aktarılır.

**Kontroller**
- Hata durumunda atama yapılmaz: Türk plaka biçimi (yabancı plaka işaretli değilse), dorse ile çekici plakasının aynı olması, ISO 6346 konteyner kontrol hanesi, VKN ve TCKN kontrol haneleri, telefon, randevu sırası, sıcaklık aralığı (−30…+30 °C), frigo/reefer için sıcaklık, ikinci mühürün tekrarı, süresi dolmuş SRC veya ADR belgesi. Siparişte ADR'li ürün varsa sürücünün ADR belgesi ve geçerlilik tarihi zorunludur.
- Yalnızca uyarı verilenler: konteyner numarası eksik, araç ADR belgesi işaretlenmemiş, ADR yükünde SRC 5 değil, uluslararası taşımada SRC 4, Incoterms seçilmemiş, yabancı plakada CMR numarası yok.
- Form, siz yazarken hata ve uyarıları altta gösterir; sunucu kaydetmeden önce aynı kuralları yeniden denetler.

**Kim neyi görür (KVKK)**
- Sürücü TCKN, taşıyıcı VKN ve ofis notu yalnızca ofiste görünür (formda *gizli* etiketiyle işaretlidir). Yüklemeci ve forklift ekranlarına, teslim raporuna gönderilmez.
- İkinci mühür numarası, birinci mühür gibi, araç sevk edilene kadar sahada gösterilmez.
- Yüklemeci görev ekranında rampa, randevu, sürücü adı ve telefonu, sıcaklık, palet takası gibi saha bilgilerini ve yükleme talimatını görür.

Bilgiler yükleme başlamadan *Detay → Araç bilgilerini düzenle* ile değiştirilebilir; değişen alanlar olay kaydına yazılır. Tüm alanlar Excel'e (Sevkiyatlar ve Siparişler sayfaları), gizli olanlar dışındakiler teslim raporuna aktarılır.

## Dil: Türkçe / English

Site Türkçe ve İngilizce kullanılabilir. Üst çubuktaki **EN / TR** düğmesi (girişte "English / Türkçe") dili değiştirir; seçim tarayıcıda hatırlanır. İlk açılışta tarayıcı dili Türkçe ise Türkçe, değilse İngilizce gelir.

- İngilizcede tarih ve sayılar İngiliz biçimiyle gösterilir (1,500.5 kg; 05/12/2026), yüzdeler "9%" olur.
- Teslim raporu, etiketler, onay pencereleri ve sunucu hata mesajları da seçili dilde görünür.
- **Excel'e aktar** İngilizcede sayfa adlarını, başlıkları ve sabit değerleri (Yes/No, durumlar) İngilizce yazar. İçe aktarmada İngilizce başlıklar (ör. *SKU, Product name, Length (cm), Weight (kg), Order no., Quantity*) dil seçiminden bağımsız tanınır; İngilizce indirilen Ürünler sayfası geri yüklenebilir.
- Kullanıcı verisi (ürün, müşteri, kişi adları, notlar) **çevrilmez**; yalnızca uygulamanın kendi metinleri çevrilir.

Nasıl çalışır: kaynak metinler Türkçedir; `public/i18n.js` İngilizce seçiliyken ekrana basılan metinleri `public/i18n-en.js` sözlüğüyle çevirir. Yeni metin eklediğinizde:

```bash
python3 tools/i18n_extract.py --missing   # sözlükte karşılığı olmayan metinler
```

Eksikleri `i18n/en_manual.json` dosyasına ekleyin (ya da uzman TR↔EN çevirmen ajanına çevirtin, `i18n/en_part*.json`) ve sözlüğü yeniden üretin:

```bash
python3 tools/i18n_build.py
```

## Sahada sorun çıktığında (istisnalar)

| Durum | Kim | Ne olur |
|---|---|---|
| Palet **hasarlı** / **eksik** / diğer | Yüklemeci (hazırlıkta) veya forkliftçi (yüklemede) **⚠ Sorun bildir** | Not ve isteğe bağlı fotoğrafla kaydedilir. Ofise anlık bildirim ve sesli uyarı gider. Karar verilene kadar o palet okutulamaz/yüklenemez, yükleme başlatılamaz. |
| Ofis kararı: **Araçtan çıkar** | Ofis (Detay → Sorunlar) | Palet bu araçla gitmez; plandan düşer, kantar beklentisi buna göre hesaplanır, okutulursa "çıkarıldı" hatası verir. |
| Ofis kararı: **Sorun giderildi · devam** | Ofis | Yenisi kondu / bulundu. Yükleme öncesindeyse palet yeniden okutulur. |
| Araç / plaka / yüklemeci / mühür değişti | Ofis (Detay → Araç bilgilerini düzenle) | Yükleme başlamadan değiştirilebilir; kapasite yeniden kontrol edilir. |
| Sipariş bu araçtan çıkacak | Ofis (Detay → Siparişi araçtan çıkar) | Yükleme başlamadan, siparişin tüm birimleri çıkarılır. |
| Yükleme sırasında araç arızalandı / değişti | Ofis (Detay → Yüklemeyi geri al) | Gerekçe zorunlu. Yerleştirmeler sıfırlanır, fotoğraflar silinmez "GEÇERSİZ" olarak arşivlenir; araç bilgileri düzenlenip yükleme yeniden başlatılır. |

Her sorun, karar ve değişiklik kim/ne zaman bilgisiyle olay kaydına yazılır.

## Excel / CSV içe aktarma

Ofis Paneli'nde iki içe aktarma vardır. Her ikisinin yanında **Şablon** düğmesi örnek dosyayı indirir.

**Ürün kartları** (*Ürün Kartları → Excel/CSV'den ürün al*)
- Yeni ürün için zorunlu sütunlar: `Ürün Adı`, `Boy`, `En`, `Yükseklik` (cm), `Ağırlık` (kg). Ürün kartındaki tüm alanlar sütun olarak okunur (ör. `Barkod No`, `Koli İçi Adet`, `Kattaki Koli`, `Palet Kat Sayısı`, `Azami İstif Katı`, `ADR Sınıfı`, `UN No`, `Saklama Sınıfı`, `Min Sıcaklık`, `Max Sıcaklık`, `Raf Ömrü`, `GTİP`, `Menşe`). *Excel'e aktar* ile indirilen **Ürünler** sayfası doğrudan geri yüklenebilir.
- Stok kodu sistemde varsa ürün güncellenir, yoksa eklenir (stok kodu boşsa ürün adına göre eşleşir). Güncellemede **dosyada olmayan sütunlar korunur**; örneğin yalnızca `Stok Kodu` ve `Kategori` sütunlu bir dosya sadece kategorileri değiştirir.
- Dosyada tek bir hatalı satır varsa **hiçbir satır uygulanmaz**; hatalar satır numarasıyla listelenir.

**Siparişler** (*Yeni Araç Ataması → Excel/CSV'den sipariş al*)
- Zorunlu sütunlar: `Sipariş No`, `Stok Kodu` veya `Ürün Adı`, `Adet`. İsteğe bağlı: `Müşteri`, `SSCC`, satıra ait `Lot`, `SKT`, `Müşteri Ürün Kodu`, `Satır Notu` ve sipariş bilgileri: `Sipariş Türü`, `Müşteri PO`, `ERP Satış Sipariş No`, `Cari Kodu`, `İrsaliye No`, `Fatura No`, `Öncelik`, `Teslim Noktası`, `Teslim Noktası Kodu`, `Teslimat Adresi`, `İlçe`, `İl`, `Posta Kodu`, `Ülke`, `İlgili Kişi`, `Telefon`, `Teslim Sırası`, `İstenen Sevk Tarihi`, `Teslim Tarihi`, `Pencere Başlangıç`, `Pencere Bitiş`, `Randevu Gerekli`, `Palet Tipi`, `Azami Palet Yüksekliği`, `Asgari Raf Ömrü`, `Müşteri Etiketi`, `Karışık Palet`, `Kısmi Sevk`, `Mal Bedeli`, `Kapıda Tahsilat`, `Para Birimi`, `Incoterms`, `Sipariş Notu`, `Teslimat Notu`.
- Tarihler gg.aa.yyyy ya da Excel tarihi, saatler 09:00 ya da Excel saati olabilir. Seçenekli alanlara kod ya da ad yazılabilir (ör. `Satış`, `EUR`, `TL`). Sipariş bilgileri siparişin ilk dolu satırından alınır.
- Aynı siparişte aynı ürün, lot ve SKT'ye sahip satırlar birleşir; lot ya da SKT farklıysa ayrı satır kalır.
- Siparişler forma aktarılır; plaka, yüklemeci ve mühürü girip **Aracı ata** ile kaydedersiniz.
- Bilinmeyen ürün, hatalı adet ya da başka araca atanmış sipariş varsa aktarım yapılmaz.

Desteklenen dosyalar: `.xlsx`, `.xls`, `.csv` (noktalı virgül, virgül veya sekme ayraçlı; Türkçe Excel'in CSV kodlaması dahil).
Başlık adları esnektir: "Stok Kodu", "ÜRÜN KODU", "Malzeme Kodu" aynı sütun sayılır; başlık satırının üstünde başlık/tarih satırı olabilir. Ondalık virgül (`450,5`) desteklenir.
Excel dosyaları için okuyucu ilk kullanımda internetten yüklenir; internet yoksa dosyayı CSV olarak kaydedin.

## Excel'e aktarma

**Raporlar** sekmesinde (ve Ofis Paneli'nin altındaki Veri kartında) **Excel'e aktar** düğmesi tüm sevkiyatları tek bir `.xlsx` dosyasına yazar:

| Sayfa | İçerik |
|---|---|
| Sevkiyatlar | Araç başına bir satır: plaka, yüklemeci, siparişler/müşteriler, durum, birim, yük, dara, kantar ve sapma, mühür uyumu, doluluk, aşama saatleri, süreler, hata ve sorun sayısı, araç ataması bilgilerinin tümü |
| Siparişler | Sipariş başına bir satır: müşteri ve tüm sipariş bilgileri (referanslar, teslimat noktası, tarihler, koşullar, tutarlar), içerik, birim |
| Sipariş satırları | Her ürün satırı: stok kodu, ürün, adet, lot, SKT, müşteri ürün kodu, satır notu |
| Birimler | Her palet/koli: sipariş, müşteri, SSCC, ürün, plandaki konum (sıra, konum, kat), okutma ve yükleme saati, durum |
| Sorunlar | Sahadan bildirilen sorunlar ve ofis kararları |
| Fotoğraflar | Her fotoğrafın aşaması, zamanı, çekeni, SHA-256 bütünlük özeti ve adresi |
| Olaylar | Tüm olay kaydı |
| Ürünler | Ürün kartlarının tüm alanları (geri yüklenebilir) |

Tarihler Excel'de gerçek tarih hücresidir (filtrelenip sıralanabilir); her sayfada otomatik filtre açıktır. Excel yazıcısı ilk kullanımda internetten yüklenir. Tam yedek için **Yedek (JSON)** düğmesi kullanılır.

## GS1 / SSCC palet etiketleri

Ofis Paneli → **GS1 · SSCC Palet Etiketleri** bölümüne GS1 firma önekinizi (GS1 Türkiye üyeliğiyle verilir, 7–10 hane) girin.

- Bundan sonra atanan her palete **SSCC** (18 hane: uzantı hanesi + firma öneki + seri + kontrol hanesi) verilir; etiketler **GS1-128** olarak basılır ve insan okunur satırda `(00) …` yazar.
- Seri sayacı hiç geri gitmez; aynı SSCC iki kez üretilmez.
- Depo yönetim sisteminiz palet etiketlerini zaten bastıysa, sipariş dosyasına **SSCC** sütunu ekleyin (her palet ayrı satır, adet 1). Bu numaralar kontrol hanesiyle doğrulanır, tekrar ve başka araçta kullanım engellenir.
- Okutma: GS1-128 (`]C1`, `(00)`, ardından gelen başka AI'lar ve GS ayıracı dahil), çıplak 18 hane veya iç kod (`SIP-1001-001`) kabul edilir. Başka araca ait SSCC ve sıra dışı yük reddedilir; olay kaydında SSCC yazar.
- Önek girilmezse sistem iç barkodlarla (Code 128) çalışır. Önek kaydedilmeden önce atanmış araçların etiketleri değişmez.

## Etiket yazıcısı: Zebra GK420d

Ofis Paneli → **Etiket yazıcısı · Zebra GK420d** bölümünden etiket boyutu ve yazdırma yöntemi seçilir (ayar tüm ofis için geçerlidir).

- **Boyutlar:** 100 × 150 mm (4×6″, varsayılan), 100 × 100 mm, 102 × 76 mm, 100 × 50 mm. GK420d 203 dpi'dir ve en fazla 104 mm genişliğe basar.
- **Tarayıcıdan yazdır:** sayfa boyutu etiketle aynı yapılır, her etiket ayrı sayfadır. Zebra sürücüsünde (ZDesigner GK420d) aynı kâğıt boyutunu seçin; yazdırma penceresinde ölçek **%100 / Gerçek boyut**, kenar boşluğu **Yok**.
- **ZPL dosyası:** yazıcının kendi dili; sürücüsüz ve en keskin baskı. `^MTD` (direkt termal), `^PW`/`^LL` etiket boyutuna göre. SSCC'li birimler GS1-128 (`>;>8` FNC1 ile AI 00), diğerleri Code 128 basılır. ZPL'nin yerleşik yazı tipi Türkçe harfleri güvenilir basmadığı için ç, ğ, ı, ö, ş, ü Latin karşılığıyla yazılır. Gönderme: Zebra Setup Utilities → *Open Communication With Printer* ya da Mac/Linux'ta `lp -d YAZICI_ADI -o raw dosya.zpl`.
- **Zebra Browser Print:** Zebra'nın ücretsiz uygulaması kuruluysa etiketler tek tıkla varsayılan yazıcıya gider (`https://localhost:9101`); bulunamazsa ZPL dosyası iner.
- Etiket rulosunu taktıktan sonra kalibrasyon: yeşil düğmeye basılı tutun, iki kez yanıp sönünce bırakın. **Test etiketi** düğmesiyle deneyin.

## Dağıtım, rota ve yük alımı

Ofis → **Dağıtım ve Alım** sekmesi; şoför → **Rotam** ekranı.

- **Konum:** sipariş bilgilerinde *Konum · enlem / boylam*, *Kesin teslim saati* ve *Boşaltma süresi* alanları; depo konumu *Depo ve rota ayarları*nda. Konum düğmesiyle (📍) **haritada işaretlenir** ya da **adresten bulunur** (OpenStreetMap Nominatim; yazılan adres metni bu servise gider). Google Haritalar'dan kopyalanan “38.4237, 27.1428” biçimi de kabul edilir.
- **Rota planlama:** öncelik sırası (1) kapasite ve alım→teslim sırası, (2) acil / yüksek öncelikli siparişin kesin saati ve penceresi, (3) toplam yol. Mesafe ve süre **yol ağından** alınır (OSRM · OpenStreetMap, ücretsiz; dışarıya yalnızca koordinat gider) ve süre kamyon katsayısıyla (varsayılan ×1,2) çarpılır. Yol verisi alınamazsa kuş uçuşu × yol katsayısı ve ortalama hıza düşer. **Canlı trafik verisi kullanılmaz**. Yetişilemeyen acil teslimat için gerekçeli uyarı çıkar; acil sipariş güvenlik ve kapasite kurallarını delmez.
- **Rota ve yerleşim birlikte:** yükleme başlamadan kaydedilen rota, teslim sırasını yükleme planına aktarır (ilk teslimatın yükü kapı tarafına). Ağırlık, istif, kırılganlık ve ADR kuralları planda yine önce gelir.
- **Aks yükü (tahmini):** yükleme planındaki yerleşime göre ön / arka (tırda çekici ön, tahrik ve dorse aks grubu) aks yükü hesaplanır. Sınırlar: tahrik aksı 11,5 t, üçlü dorse aks grubu 24 t, ön aks tipik üretici sınırı; ön aks toplamın %20'sinin altına düşerse uyarı çıkar. Kısa ve ağır yük kabine yığılıp aks aşılırsa plan yükü kapıya doğru kaydırır (öndeki boşluğa takoz / bariyer). Rotada her teslimattan sonra ağırlık merkezi yeniden hesaplanır; bir aks aşılırsa o sıra ve o alım geçersiz sayılır. Değerler tipik araç ölçülerine dayanır; ruhsat ve kantar ölçümünün yerini tutmaz.
- **Yük alım talepleri:** adres/konum, hazır olma ve en geç saat, parça sayısı, ölçü, ağırlık, istif, ADR, gıda, soğuk zincir ve varış (depo ya da başka adres). Sistem her aracı dener: her duraktan sonraki yük (kg, hacim, taban alanı), uyumluluk, acil teslimatlara etkisi ve ek yol; teslimatlarla boşalan kapasite yeniden kullanılır. Varsayılan olarak öneriyi ofis onaylar; ayarlardan otomatik atama açılabilir (yalnızca mühürsüz, sorunsuz araç). Uygun araç yoksa talep **Araç bekliyor** durumunda kalır ve ofis uyarılır.
- **Mühürlü / gümrüklü araç:** yola çıkmış araca alım eklenebilir; alım noktasında yeni mühür numarası zorunludur ve eski → yeni mühür olay kaydına yazılır. Gümrüklü yükte değişim gümrük yetkilisi gözetiminde yapılmalıdır.
- **Harita:** OpenStreetMap varsayılandır. Render'da `GOOGLE_MAPS_KEY` tanımlanırsa haritanın sağ üstünden **Google Haritalar** katmanı seçilebilir (Google Map Tiles API; ücretli olabilir).
- **Şoför ekranı:** harita, sıralı duraklar ve tahmini saatler, acil işaretleri, sıradaki durağın adresi, yetkilisi, yükü ve notu, **Navigasyonu aç** (Google Haritalar), teslim / alım / bırakma onayı, **Ofise bildir** (gecikme, adres, müşteri yok, hasar, sıra değişikliği, araç arızası). Ofis rotayı değiştirince şoföre bildirim gider.
- **Araç durumu:** *Sevke Hazır* → **Dağıtımda** (yola çıkış) → **Boşaltıldı · Beklemede**. Teslim edilmemiş sipariş varken boşaltma açıklama ister; atanmış ama alınmamış alımlar yeniden *Araç bekliyor*a döner. Depoya getirilen alım yükü araç boşaltılınca teslim edilmiş sayılır.
- **Rapor:** zamanında teslim oranı, acil teslimat başarısı, ortalama dağıtım süresi, yük alımı sayısı.
- Şoför personeli Ofis Paneli → Personel ve Erişim'den **Şoför** rolüyle eklenir ve araca *Dağıtım ve Alım* ekranından atanır. Şoför yalnızca kendi aracını ve o araçtaki siparişlerin teslim iletişim bilgisini görür.

## Teslim raporu (PDF)

Ofis panelinde aracın **Detay** penceresindeki **Teslim raporu (PDF)** düğmesi raporu yeni sekmede açar; **PDF olarak kaydet / Yazdır** ile A4 PDF alınır. Sevk tamamlanmamış araçlarda rapor “TASLAK” filigranıyla çıkar.

Raporda: logo, rapor no, araç ve zaman çizelgesi (süreler), siparişler, kantar sapması ve mühür kontrolü, yükleme planı çizimi, birim listesi (SSCC, plandaki konum, okutma/yükleme saati), istisnalar ve ofis kararları, fotoğraf kayıtları, olay kaydı ve imza alanları (teslim eden / teslim alan) bulunur.

- Her fotoğrafın altında, yüklendiği anda sunucuda hesaplanan **SHA-256 bütünlük özeti** yazar. Fotoğraf dosyasının özeti yeniden hesaplanıp (`shasum -a 256 dosya.jpg`) karşılaştırılarak sonradan değiştirilip değiştirilmediği teknik olarak doğrulanabilir. Bu, dosya bütünlüğünün teknik doğrulamasıdır; tek başına hukuki delil niteliği taşıdığı iddiası değildir.
- Alttaki **kayıt özeti**, sevkiyat kaydının tamamının SHA-256 özetidir; rapor alındıktan sonra kayıtta değişiklik olursa özet farklı çıkar.

## Bağlantı kesilirse (çevrimdışı okutma)

Depoda Wi-Fi koparsa yüklemecinin barkod doğrulaması ve forkliftin yerleştirme okutmaları kaybolmaz:

- Okutma önce cihazdaki son bilgiyle kontrol edilir: araçta olmayan, çıkarılmış, sorunu açık ya da sıra dışı yük yine anında reddedilir (sesli uyarı).
- Geçerli okutmalar cihazda sıraya alınır, ekranda ⏳ ile işaretlenir ve üstte "N okutma cihazda bekliyor" uyarısı görünür. Yükleme sırası ekranda ilerlemeye devam eder.
- Bağlantı gelince bekleyen işlemler aynı sırayla otomatik gönderilir (ayrıca "Şimdi dene" düğmesi var). Sunucu her işlemi yeniden doğrular; reddedilen olursa ekranda listelenir.
- **Bağlantı gerektirenler:** fotoğraf kaydı, "Yükler Burada" onayı, görevi kapatma, kantar ve mühür. Plan bir fotoğraf adımına geldiğinde bağlantı beklenir.
- Bağlantı yokken sayfayı yenilemeyin veya uygulamayı kapatmayın: sayfa internetsiz yeniden açılamaz. Bekleyen okutmalar cihazda saklanır ve aynı kullanıcı tekrar girdiğinde gönderilir.
- Çevrimdışıyken yerelde reddedilen hatalı okutmalar sunucudaki hata sayısına eklenmez.

## Barkod okuma

- **El terminali / Bluetooth barkod okuyucu:** klavye gibi çalışır, her cihazda kullanılabilir (önerilen).
- **Telefon kamerası:** Android'de Chrome ile ve yalnızca **HTTPS** bağlantıda çalışır. HTTPS için sertifika dosyalarını `data/cert.pem` ve `data/key.pem` olarak koyun; sunucu otomatik olarak HTTPS'e geçer.
- Fotoğraf çekme HTTP'de de çalışır.

## Veriler ve yedek

Sistem iki depolama modunda çalışır; seçim otomatiktir:

| Mod | Ne zaman | Nerede |
|---|---|---|
| **PostgreSQL** | `DATABASE_URL` tanımlıysa | Araçlar, ürünler, personel, oturumlar ve fotoğraflar veritabanında |
| **Yerel dosya** | `DATABASE_URL` yoksa | `data/db.json`, `data/photos/`, `data/sessions.json` |

- Her fotoğraf, zaman damgası ve **SHA-256 bütünlük özetiyle** kaydedilir; sonradan değiştirilip değiştirilmediği teknik olarak doğrulanabilir.
- Oturum anahtarları yalnızca özet (hash) olarak saklanır; sunucu yeniden başlasa da kullanıcılar oturumda kalır.
- Bir araç silindiğinde fotoğrafları da silinir.
- **Yedek:** PostgreSQL'de sağlayıcının yedeklemesini (Neon/Supabase otomatik yedek alır) kullanın; dosya modunda `data` klasörünü düzenli olarak kopyalayın. Ofis panelinden JSON dışa aktarımı da alınabilir.

## Eğitim / deneme modu

`npm run demo` (veya `YOYO_DEMO=1 node server.js`) ile başlatıldığında ekranlarda "Demo" düğmeleri görünür: barkod okuyucu ve kamera olmadan akışı denemek için.
Canlı kullanımda **demo modunu açmayın**.

## Ayarlar (ortam değişkenleri)

| Değişken | Varsayılan | Açıklama |
|---|---|---|
| `PORT` | 8080 | Sunucu portu |
| `YOYO_DATA` | `./data` | Veri klasörü |
| `YOYO_DEMO` | kapalı | `1` ise demo düğmeleri görünür |
| `DATABASE_URL` | yok | PostgreSQL bağlantı adresi; tanımlıysa kalıcı veritabanı kullanılır |
| `GOOGLE_MAPS_KEY` | yok | Google harita katmanı için tarayıcı API anahtarı (Google Cloud'da *Map Tiles API* açık, anahtar alan adıyla kısıtlı olmalı) |
| `YOYO_ROAD` | açık | `0` ise yol ağı (OSRM) kullanılmaz, kuş uçuşu tahmin edilir |
| `YOYO_GEOCODE` | açık | `0` ise adresten konum bulma (Nominatim) kapanır |
| `OSRM_URL` / `NOMINATIM_URL` | genel sunucular | Kendi OSRM / Nominatim sunucunuz varsa adresi |

## İnternette yayınlama (Render)

Depo kökündeki `render.yaml` ile Render'da tek tıkla yayınlanabilir:
Render → **New → Blueprint** → bu GitHub reposunu seçin → `YOYO_ADMIN_PIN` değerini kendiniz girin → **Apply**.

| Değişken | Açıklama |
|---|---|
| `YOYO_ADMIN_PIN` | Ofis Yöneticisi PIN'i (yalnızca rakam). Mutlaka belirleyin. |
| `DATABASE_URL` | PostgreSQL bağlantı adresi. Verilerin kalıcı olması için gerekli. |
| `TRUST_PROXY=1` | Bulut vekil sunucusunun arkasında doğru IP ve HTTPS çerezi için |
| `YOYO_SEED_DEMO=0` | Örnek personel ve araçları oluşturmaz, var olan dokunulmamış örnekleri temizler (canlı sitede açık) |
| `YOYO_DEMO` | `1` ise demo düğmeleri görünür; canlı sitede `0` |

### Kalıcı veritabanı bağlama (ücretsiz)

Render'ın ücretsiz planında disk kalıcı değildir; `DATABASE_URL` olmadan her yeniden başlatmada kayıtlar silinir.

1. https://neon.tech adresinde ücretsiz hesap açın → **New Project** (bölge: Frankfurt).
2. **Connection string** değerini kopyalayın (`postgresql://...sslmode=require`).
3. Render → **yoyo** servisi → **Environment** → `DATABASE_URL` anahtarına yapıştırın → **Save, rebuild and deploy**.
4. Loglarda `Depo: PostgreSQL` satırını görün. Tablolar ilk açılışta otomatik oluşturulur.

> Neon'un ücretsiz planı proje başına sınırlı depolama sunar (şu an 0,5–1 GB); bir fotoğraf ~150–250 KB olduğundan yaklaşık 2.000–5.000 fotoğraf sığar. Pilot sonrası ücretli plana veya fotoğraflar için nesne deposuna (S3/R2) geçilmelidir.

## Sınırlar ve sonraki adımlar

- Planlama motoru kural tabanlı bir optimizasyondur (ağırlık, istif, kırılganlık, ADR, taban yerleşimi). Gerçek yükleme verisi biriktikçe öğrenen bir modelle geliştirilebilir.
- Rota canlı trafik kullanmaz; genel OSRM ve Nominatim sunucuları hafif kullanım içindir (yoğun kullanımda kendi sunucunuz ya da ücretli sağlayıcı gerekir). Trafik sağlayıcısı (ör. Google Routes, HERE, TomTom), alım atamasında ofis onayının kalıcı kuralı, teslim/alım kanıtı (imza, fotoğraf) ve dinamik rota güncelleme kuralları açık karar olarak duruyor.
- ERP/WMS ile doğrudan (API) entegrasyon, LiDAR tarama ve kamera ile otomatik doğrulama vizyondaki sonraki sürümlerdir.
