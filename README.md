# DNM Arazi 3B

DEM (sayısal yükseklik modeli) ile ortofotoyu birleştirip **3B olarak gösteren** ve üzerinde
**ölçüm yapmanızı sağlayan** tarayıcı tabanlı bir uygulama. Tüm işlemler tarayıcıda yapılır;
dosyalar hiçbir sunucuya yüklenmez.

## Özellikler

- **Veri**
  - DEM / DSM / DTM: GeoTIFF ve Cloud-Optimized GeoTIFF (float32, int16 vb., NoData desteği,
    LZW / Deflate / ZSTD / LERC sıkıştırma). 16 milyon hücreden büyük DEM'ler otomatik seyreltilir.
  - Ortofoto: RGB(A) GeoTIFF (JPEG/YCbCr dahil, önizleme seviyeleri kullanılır) veya
    JPG/PNG + world dosyası (`.jgw`, `.pgw`, `.tfw`, `.wld`). Georeferansı olmayan görüntü DEM kapsamına gerilir.
  - Projeksiyonlu koordinat sistemleri (UTM, TM30, ITRF vb.) doğrudan; coğrafi (derece) veriler yaklaşık yerel metreye çevrilir.
  - Dosyaları görünüme sürükle-bırak: DEM ve ortofoto otomatik ayırt edilir.
- **3B görüntüleme**: dikey abartı, ortofoto / gölgeli ortofoto / yükseklik renkleri / gri gölge,
  tel kafes, ağ çözünürlüğü, kuzey oku, üstten görünüm.
  - **Özgün çözünürlükte yakınlaştırma**: büyük ortofotolarda ana doku küçültülür; yaklaştıkça görünen
    bölge ortofotonun özgün çözünürlüğünde (GeoTIFF önizleme seviyeleri / pencereli okuma, JPG kırpma)
    yeniden okunur. Durum çubuğu o anki cm/piksel değerini gösterir.
  - **Dik duvarlarda doğru giydirme**: bina, istinat duvarı, şev gibi ani yükselmelerde doku
    yukarıdan aşağıya esnetilir (duvar yüzü zemin rengiyle değil üst kenarın rengiyle kaplanır).
- **Nokta okuma**: tıklanan yerin X, Y, Z değeri (tam çözünürlüklü DEM'den çift doğrusal enterpolasyon).
- **Çoklu çizgi**: 2B uzunluk, 3B uzunluk, arazi yüzeyi boyunca uzunluk, ΔZ, ortalama/maksimum eğim,
  toplam çıkış/iniş ve **boy kesit (profil) grafiği** (grafik üzerinde gezinince 3B'de konum gösterilir).
- **Kapalı alan**: 2B alan, 3B yüzey alanı, çevre, min/ort/maks kot ve
  **hacim (kazı / dolgu)** hesabı. Taban seçenekleri:
  - Sınırdan üçgenlenmiş yüzey (stok yığını için)
  - Sınırın en düşük / en yüksek / ortalama kotu
  - Sabit kot (kazı çukuru, tesviye kotu için)
  - Herhangi bir yüzey (karşılaştırma DEM'i, TIN, tasarım yüzeyi) — iki tarih arası değişim
  - Yoğunluk girilirse **tonaj**
- **Analiz**
  - **Eş yükselti eğrileri** (otomatik/elle aralık, ana eğriler vurgulu) ve DXF olarak dışa aktarma
  - **Tematik haritalar**: kot renkleri, eğim (°), **kazı/dolgu haritası** (arazi − seçili yüzey,
    toleranslı, lejantta toplam kazı/dolgu); kazı ve dolgu bölgelerini **alan nesnesi olarak çıkarma**
    (hacimleri otomatik hesaplanır)
  - **Yüzeyler**: başka tarihli / tasarım DEM'i yükleme, görünür nesnelerden **TIN** (kırık hatlar
    çizgi ve alan kenarlarından; seçili alan sınır olur), alan içinden aralıklı örnekleyerek TIN
  - **Enkesitler**: çizgi boyunca belirli aralıkta, tüm yüzeyleri gösteren enkesitler, gezinme ve CSV
  - **Çoklu yüzey boy profili** (arazi + tüm yüzeyler, aradaki kazı/dolgu renkli)
- **Tasarım**
  - **Platform / gölet**: alan sınırı sabit kotta veya köşe kotlarından eğimli taban; kazı ve dolgu
    şevleri (Y:D) araziyle kesişene kadar; kazı/dolgu hacmi ve tasarım yüzeyi
  - **Yol / kanal**: çizgi merkezli, genişlik + şevler; boyuna eğim uygulama
  - Köşe kotlarını tablo üzerinden elle düzenleme
- **Çizim kılavuzları**: köşelere yakalama (S), Shift ile 45°/90° açı kılavuzu, çizgi boyunca aralıklı
  nokta, koordinatla nokta ekleme.
- **Düzenleme**: seçili nesnenin köşelerini sürükleyerek taşıma, sağ tıkla köşe silme, ad / kod / renk.
- **Dışa aktarma**: GeoJSON (ölçüm değerleriyle), CSV (ad;tip;kod;sıra;X;Y;Z), DXF R12 (3B polyline, katmanlı),
  **LandXML 1.2** (yüzeyler TIN olarak + noktalar + çizgiler; makine kontrolü / CAD için),
  eş yükselti DXF, enkesit CSV ve yazdırılabilir **HTML ölçüm raporu**.
- **İçe aktarma**: GeoJSON ve CSV/TXT nokta listesi (`ad,X,Y[,Z]` — Z yoksa DEM'den okunur).

## Masaüstü uygulaması (Windows / macOS / Linux)

Uygulama Electron ile masaüstü programı olarak da çalışır. Web sürümüne ek olarak:

- Türkçe yerel menüler (Dosya, Düzen, Araçlar, Görünüm, Yardım) ve klavye kısayolları
- **Proje dosyası (`.dnm`)**: DEM ve ortofoto yolları, tüm çizimler, hacim sonuçları ve kamera görünümü kaydedilir.
  Veri dosyalarının yolu proje dosyasına göre göreli olarak da saklanır; klasörü taşısanız da proje açılır.
  `.dnm` dosyasına çift tıklayınca program açılır.
- Dışa aktarımda yerel "Farklı kaydet" penceresi
- Kaydedilmemiş değişiklik varken kapatırken uyarı

### Hazır paketleri indirme

Her push'ta GitHub Actions Windows paketlerini derler: depoda **Actions → Masaüstü paketleri** →
son çalıştırma → **Artifacts** bölümünden `DNM-Arazi-3B-Windows` indirilir. İçinde:

- `DNM-Arazi-3B-<sürüm>-kurulum.exe` — kurulum sihirbazı (kurulum klasörü seçilebilir, masaüstü kısayolu)
- `DNM-Arazi-3B-<sürüm>-tasinabilir.exe` — kurulum gerektirmeyen tek dosya

`v1.0.0` gibi bir etiket gönderildiğinde macOS (`.dmg`) ve Linux (`.AppImage`, `.deb`) paketleri de derlenir
ve GitHub Releases sayfasına eklenir. Paketler kod imzasız olduğundan Windows SmartScreen ilk açılışta
"Yine de çalıştır" sorabilir.

### Kendiniz derlemek için

```bash
npm install
npm run desktop:dev   # geliştirme: anında yenilemeli masaüstü penceresi
npm run desktop       # derleyip masaüstü penceresinde aç
npm run dist:win      # Windows kurulum + taşınabilir exe (Windows'ta çalıştırın)
npm run dist:mac      # macOS .dmg (macOS'ta)
npm run dist:linux    # Linux AppImage + deb
```

Paketler `release/` klasörüne yazılır.

## Kurulum ve çalıştırma (web)

Node.js 18+ gerekir.

```bash
npm install
npm run dev       # geliştirme sunucusu: http://localhost:5173
npm run build     # dist/ klasörüne statik derleme
npm run preview   # derlemeyi yerelde sunar
```

`dist/` klasörü herhangi bir statik sunucuda (IIS, nginx, GitHub Pages…) yayınlanabilir.

## Kullanım

| Kısayol | İşlem |
|---|---|
| `V` | Gezin / seç |
| `P` | Nokta oku |
| `L` | Çoklu çizgi |
| `A` | Kapalı alan |
| Tık | Köşe ekle |
| Çift tık / `Enter` / sağ tık | Çizimi bitir |
| `Backspace` / `Ctrl+Z` | Son köşeyi geri al |
| `Esc` | Çizimi iptal et / araçtan çık / seçimi kaldır |
| `Delete` | Seçili nesneyi sil |
| `F` | Tümünü göster |
| `T` | Üstten görünüm |

Fare: sol sürükle döndür, sağ sürükle kaydır, tekerlek imlece doğru yakınlaştır,
gezin modunda çift tık dönme merkezini o noktaya taşır.

## Hesap yöntemleri

- Yükseklikler her zaman **tam çözünürlüklü DEM**'den okunur; ekrandaki ağ yalnızca görsel amaçlıdır.
- Fare ile seçim, ışının DEM yükseklik alanıyla kesişimi (ray-march + ikiye bölme) ile bulunur.
- Alan ve hacim, poligon içindeki DEM hücreleri satır taramasıyla gezilerek hesaplanır
  (hücre merkezi poligon içindeyse dahil). Yüzey alanı her hücrenin eğimiyle düzeltilir.
- Doğrulama: 30 m yarıçaplı, 10 m yüksekliğinde koni için hesaplanan hacim 9.424,79 m³,
  analitik değer 9.424,78 m³.

## Yapı

```
src/raster.js    GeoTIFF / world dosyası okuma, KKS, DEM örnekleme, demo veri
src/terrain.js   3B arazi ağı, ortofoto dokusu, ışın-arazi kesişimi
src/measure.js   Uzunluk, alan, yüzey alanı, hacim, profil
src/objects.js   Nokta / çizgi / alan nesneleri ve 3B görselleri
src/profile.js   Profil grafiği
src/io.js        GeoJSON, CSV, DXF, LandXML dışa/içe aktarma
src/contours.js  Eş yükselti eğrileri (marching squares), maske sınırları
src/surfaces.js  TIN yüzeyi, yüzey ağları
src/design.js    Platform / yol tasarımı (şevli), kazı-dolgu
src/sections.js  Enkesitler, çoklu yüzey profili
src/maps.js      Kazı/dolgu, eğim, kot haritaları
src/report.js    HTML ölçüm raporu
src/main.js      Arayüz, araçlar, proje kaydet/aç, olaylar
electron/        Masaüstü: ana süreç (menü, diyaloglar, proje dosyaları) ve preload köprüsü
build/icon.png   Uygulama simgesi
```

## Bilinen sınırlar

- DEM ve ortofoto aynı koordinat sisteminde olmalıdır (yeniden projeksiyon yapılmaz).
- Görsel arazi ağı büyük DEM'lerde seyreltilir (ölçümler her zaman tam çözünürlüklü DEM'den yapılır).
- Nokta bulutu (LAS/LAZ), yeniden projeksiyon ve bitki örtüsü filtreleme (DSM → DTM) henüz yok.
