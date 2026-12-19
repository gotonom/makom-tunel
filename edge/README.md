# MAKOM edge servisi

Endüstriyel bilgisayarda çalışan, PLC'lerle Modbus TCP konuşan servis ve buluttaki panel. Created by **GOTONOM**.

Kontrol PLC'de kalır. Bu sistem PLC'yi okur, alarmları değerlendirir, reçeteleri tutar ve PLC'nin kullandığı parametreleri/hedefleri yazar. Yazma yalnız sahadaki anahtar açıkken olur.

| Dosya | Ne |
|---|---|
| `servis.js` | PLC'leri saniyede bir okur; alarm, reçete programı, değişiklik kaydı; yerel panel `127.0.0.1:8080`; buluta bağlanır |
| `harita.js` | Adres haritası okuyucu: başlık eş anlamlıları, tipler, kelime sırası, bit, Modicon yazımı |
| `alarm.js` | Alarm kuralları ve alarm motoru (onay, rafa kaldırma, ünite blokajı, geçmiş) |
| `recete.js` | Reçeteler (sürümlü) ve program yürütücü (adımlar, rampa, sayım ve geçiş koşulları) |
| `kalici.js` | Elektrik kesilse de yarım kalmayan dosya yazma, bozuk dosyayı saklayıp yedekten açma |
| `kurulum/` | Servisin çökünce ve açılışta kendiliğinden başlaması: Linux `makom-edge.service`, Windows `windows-hizmet.md` (NSSM), macOS `macos/` (launchd hizmeti `bash kurulum/macos/hizmet-kur.sh` yönetici olarak; bulut anahtarı `bash kurulum/macos/bulut-anahtari.sh`, yenisini üretmek için `--yeni`; günlük `~/Library/Logs/makom-edge.log`) |
| `adres-haritasi.csv` | Sinyal listesi. **PLC ekibinin listesi gelince değişen dosya** |
| `alarm-kurallari.csv` | Alarm kuralları (eşikler MAKOM ile gözden geçirilecek) |
| `receteler.ornek.json` | İlk açılışta yüklenen örnek reçeteler |
| `ayarlar.json` | Varsayılan PLC, port, yazma anahtarı |
| `sinyaller.html` `ayarlar.html` `alarmlar.html` `baglanti.html` `ortak.js` `ortak.css` | Paneller: sahada ve bulutta aynı sayfalar |
| `sahte-plc.js` | Gerçek PLC gelmeden denemek için Modbus TCP simülatörü |
| `sablon-uret.js` | Harita, alarm kuralları ve örnek reçeteleri arayüz dokümanı şablonlarından baştan üretir (üzerine yazar) |

Çalışırken oluşan dosyalar git'e girmez: `veri/` (panelden girilen bağlantı ayarı, reçeteler, programlar, alarm durumu, harita yedekleri) ve `kayit/` (değerler, olaylar, alarmlar, değişiklikler).

## Sayfalar

| Sayfa | Ne yapılır | En az rol (bulutta) |
|---|---|---|
| `/tesis` | Genel bakış: bağlantı hattı (PLC → switch → saha bilgisayarı → bulut), her ünite bir kart (sıcaklık, problar, fan, alarm, program adımı), PLC rafı (güç, CPU, I/O kartları; her kanal canlı led/değer, tıklayınca ayrıntı). Kart/kanal sütunu dolunca raf gerçek kart düzenini gösterir | izleyici |
| `/uretim` | Üretim kayıtları: yeni parti (hammaddeler), dolum/boşaltma, analiz, hasat, gözlem; ünitelerde şu an hangi parti var; parti başına hasat ve verim (kg/ton); zaman çizgisi; iptal; CSV indirme. Tablette de aynı sayfa | izleyici (kayıt: operatör) |
| `/sinyaller` | Bütün sinyaller canlı, kalite, loop check; tek tek hedef yazma; uzaktan kontrol isteği | izleyici (yazma: operatör) |
| `/ayarlar` | Ünite seçilir: ölçümler, PLC parametreleri (gözden geçir → yaz → geri oku), program başlat/duraklat/sonraki adım/durdur, son 24 saat grafiği, ünitenin değişiklik kaydı. "Reçeteler" sekmesi: reçete düzenleyici | izleyici (yazma ve program: operatör, reçete kaydı: yönetici) |
| `/alarmlar` | Etkin alarmlar, onay, rafa kaldırma (nedenli, en çok 24 saat), ünite blokajı (boş bunker), geçmiş, kurallar ve kural düzenleme | izleyici (onay: operatör, kural: yönetici) |
| `/baglanti` | PLC listesi (IP, port, birim no, kelime sırası), dene → kaydet, adres yoklama, harita yükleme (Excel'den yapıştır), harita yedekleri, bütün değişiklik kaydı | izleyici (bağlantı ve harita: yönetici) |
| `/bunker.html` `/tunel.html` `/oda.html` | Operatör panelleri (mimik şema). Saha bilgisayarından ya da girişli buluttan açılınca simülasyon durur, değerler PLC'den gelir; etap ve hedefler PLC parametrelerinden ve reçete programından, alarmlar alarm motorundan. Tünel `#t1–#t4`, oda `#oda01–#oda20`, bunker `#b1–#b3` | izleyici |

Yerel panelde (saha bilgisayarı, `127.0.0.1`) giriş yoktur; her şey "saha" adına yapılır.

## Yarın sahada: sırayla

1. **PLC ekibinden alın:** master PLC'nin IP'si, port (genelde 502), birim no, adresler 0 mı 1 tabanlı, 32 bit değerlerin kelime sırası, sıcaklık ölçeği (°C×10 teyitli), en çok kaç Modbus bağlantısı kabul ettiği, watchdog ve uzaktan kontrol register'ları, hangi register'ların yazılabileceği ve sınırları, bağlantı koparsa PLC'nin ne yaptığı.
2. **Laptopu bağlayın:** PLC ağında boş bir sabit IP (PLC ekibi söyler), ethernet kablosu switch'e. İnternet Wi-Fi'dan. İki ağı köprülemeyin.
3. **Servisi başlatın** (yazma kapalı):

   ```bash
   cd edge && node servis.js
   ```

4. `http://127.0.0.1:8080/baglanti` → PLC'nin IP'si, port, birim no → **Bağlantıyı dene** → **Kaydet ve bağlan**. (Ya da komut satırından: `PLC_HOST=192.168.0.10 PLC_PORT=502 node servis.js`.)
5. **Adres yoklama** ile bilinen bir değeri okuyun: PLC ekranında 17,1 °C görünen sıcaklık ham 171 gelmeli. 32 bit bir sayaçta dört sıradan hangisi anlamlıysa bağlantı ayarında o seçilir.
6. **Harita:** PLC ekibinin Excel listesinden hücreleri kopyalayın → `/baglanti` → "Yapıştır veya düzenle" → yapıştırın → **Kontrol et** (kaç sinyal, hangileri değişiyor, hatalı satırlar) → **Yükle**. Eski harita yedeklenir. Kod sütunu bizim kodlarımızsa (B1-IN-T1…) alarm kuralları, reçeteler ve paneller doğrudan çalışır; PLC ekibinin adlarıysa kod sütununu bizim kodlarla eşleştirin (Excel'de bir sütun).
7. `/sinyaller` ekranında loop check (aşağıda). "Yalnız sorunlu" filtresi adres/tip hatalarını gösterir.
8. Bulutta `https://makom-tunel-production.up.railway.app/sinyaller` aynı veriyi göstermeli.

9. Mümkünse PLC ekibinden sabit değerli bir **imza register'ı** isteyin (ör. 4242). `ayarlar.json` → `"imza": { "kod": "SYS-IN-IMZA", "deger": 4242 }` yazılırsa, bu değer okunmadıkça hiçbir şey yazılmaz: 0/1 adres tabanı hatası geri okumayla yakalanamaz, imza yakalar.

**Yazma kapalı kalır.** Gerçek PLC'de yazma ancak PLC ekibi watchdog'u ve sınırları programa koyduktan, yazılabilir register'lar tek tek doğrulandıktan ve operatör hazırken açılır (`YAZMA=acik node servis.js` veya `ayarlar.json` → `"yazma": true`). Bu anahtar buluttan değişmez.

## Adres haritası sütunları

`kod;aciklama;alan;adres;tip;olcek;ofset;birim;yazma;min;max;geri_bildirim;adim;grup;plc;kart_kanal;secenekler`

- **Başlıklar** İngilizce de olabilir: Tag/Name, Address, Data Type, Description, Scale, Unit, Access (R/RW)… Ayraç `;`, `,` veya sekme (Excel'den kopyala-yapıştır sekmeyle gelir).
- **alan:** Coil, DI, IR, HR (0x/1x/3x/4x da olur). Adres `30101`/`40001` gibi yazıldıysa alan boş bırakılabilir; ilk hane alanı söyler.
- **adres:** `101` (adres tabanına göre), `40001`, `400001`, `40010.3` (register içindeki 3. bit, salt okunur).
- **tip:** bool, int16 (INT), uint16 (UINT, WORD), int32 (DINT), uint32 (UDINT, DWORD), float32 (REAL).
- **olcek / ofset:** mühendislik değeri = ham × ölçek + ofset. °C×10 → ölçek 0,1.
- **yazma:** boş = salt okunur; `evet` (RW) = panelden yazılabilir, **min ve max zorunlu**; `servis` = yalnız servis yazar (watchdog, uzaktan kontrol isteği).
- **geri_bildirim:** PLC'nin "uyguladığım değer" sinyali; yoksa yazılan register geri okunarak doğrulanır.
- **adim:** elle yazmada bir seferde en çok değişim (ör. sıcaklık hedefi 2 °C).
- **secenekler:** register 0/1 ya da aralık değil kod taşıyorsa izinli değerler ve adları, `2=Çalıştır|6=Durdur` gibi. Yazılabilir satırda yalnız bu değerler yazılır (min, max, adım boş kalır); Sinyaller sayfası sayı kutusu yerine düğme gösterir. Ölçek 1 olmalı.
- MAKOM'un gerçek PLC haritası `haritalar/makom-plc-2026-12-19.csv` dosyasındadır; `adres-haritasi.csv` simülasyon şablonudur.
- **grup:** dolu satırlar Ayarlar sayfasında o başlık altında parametre olarak görünür.
- **plc:** birden çok PLC varsa bağlantı ayarındaki adı; boş = ilk PLC.

Hatalı satır atlanır ve satır numarasıyla gösterilir; geri kalan sinyaller okunmaya devam eder. Dosya kaydedilince servis bir saniye içinde yeniden yükler.

## Alarm kuralları

`kural;kod;tur;esik;histerezis;gecikme_s;birakma_s;oncelik;mesaj;yapilacak;kosul;referans;etkin`

- Bir kural kod desenine uyan her sinyal için ayrı alarm üretir: `B?-IN-T?` üç bunkerin sekiz probu, `O??-IN-C1` yirmi odanın CO₂'si.
- **Türler:** `ust`, `alt`, `esit` (arıza biti = 1), `kalite` (sensör okunamıyor), `donuk` (eşik saniye değişmiyor; PLC canlılık sayacı), `sapma` (reçetedeki hedeften uzaklık; `referans` sütunu), `baglanti` (PLC).
- **Gecikme / bırakma / histerezis:** anlık sıçrama alarm olmaz, eşik çevresinde titreşen alarm kapanıp açılmaz.
- **Koşul:** `{u}-OUT-S1=1 & SYS-IN-REMOTE=1` gibi; `{u}` ünite. `@yazma=1` yalnız yazma açıkken.
- **Öncelik:** kritik, yuksek, orta, dusuk. Bulutta `ALARM_WEBHOOK` tanımlıysa yeni kritik/yüksek alarmlar ve saha bağlantısı kaybı bu adrese `{"text": …}` olarak gider (Slack, Teams, Google Chat veya bir SMS/WhatsApp geçidi); onaylanmayan kritik alarm `ALARM_TEKRAR_DK` (30) dakikada bir yinelenir.
- PLC bağlantısı yokken o PLC'nin sinyal alarmları değerlendirilmez; yalnız bağlantı alarmı gelir (alarm seli olmasın).

## Sahada onay

Yazma açıkken buluttan gelen ve yazma kapısının kendisini değiştiren istekler hemen uygulanmaz: PLC bağlantı ayarı, yazılabilir satırların adres/tip/ölçek/sınır değişiklikleri, uzaktan kontrol isteği. Bunlar `/baglanti` sayfasının üstünde "Sahada onay bekleyen değişiklikler" olarak görünür ve yalnız saha bilgisayarındaki yerel panelden onaylanır (24 saat içinde). Yazma kapalıyken bu değişiklikler PLC'ye hiçbir şey yazdıramayacağı için doğrudan uygulanır; yarınki salt okunur kurulum buluttan da yapılabilir.

Buluttan her zaman yapılabilenler (rol yetiyorsa): parametre ve hedef yazma (haritadaki sınırlar içinde), reçete ve program, alarm onayı/rafa kaldırma/blokaj, salt okunur satırların harita değişikliği, alarm kuralları.

## Reçeteler ve programlar

- Reçete bir ünite sınıfı içindir: B bunker, R tünel, O oda, S depo. Adımlar: ad, süre (saat; 0 = operatör "sonraki adım" diyene kadar), rampa, parametre değerleri (boş = değiştirme).
- Her kayıt yeni bir sürüm açar; eski sürüm arşivde kalır. Başlatılan program reçetenin o anki kopyasıyla çalışır.
- Program 15 saniyede bir: süre dolunca sonraki adıma geçer; rampalı adımda analog değerleri (sıcaklık, nem, CO₂) adım başındaki değerden hedefe doğrusal yürütür. Etap, mod gibi sayı kodlu parametreler rampada da hemen geçer.
- **Adım saati yalnız program gerçekten işlerken sayar:** PLC'ye yazılamıyorsa, PLC bağlı değilse, ünitenin pano anahtarı Manuel'deyse veya acil stop basılıysa durur; 2 dakikadan uzun sürerse "program ilerlemiyor" alarmı gelir. Saat ayarı değişse de kaymaz.
- **Sayım koşulu** (ör. `{u}-IN-T[1-4] >= 57`): süre yalnız bütün problar koşulu sağlarken sayılır (garantili pastörizasyon süresi). **Geçiş koşulu** (ör. `{u}-IN-N1 < 8`): süre dolsa da koşul sağlanmadan sonraki adıma geçilmez.
- **Elle değişiklik:** çalışan programın bir parametresi panelden veya PLC ekranından değiştirilirse program o parametreyi bırakır ve Ayarlar sayfasında "Programa geri ver" düğmesi çıkar.
- PLC veya servis yeniden başlayınca (elektrik kesintisi) program hedeflerini yeniden yazar.
- Rampalı adımlarda kompost ısınma hızı saatte 1,5 °C, soğuma 2 °C'yi aşamaz (reçete kaydedilirken denetlenir; `ayarlar.json` → `rampa_sinirlari`). MIN/MAX ve ALT/HEDEF/UST çiftleri ters olamaz; yazarken sınırlar bir an bile ters düşmeyecek sırayla yazılır.
- Program başlatırken parti numarası girilebilir; ünite sayfasında vardiya notu eklenir (değişiklik kaydına geçer).

## Bulut

```
saha bilgisayarı (servis.js) ──HTTPS, saniyede bir──▶ Railway (server.js) ◀── giriş yapmış panel
```

- Saha bilgisayarı buluta **kendisi bağlanır**; tesiste dışarıya port açılmaz, PLC internete çıkmaz.
- Buluttan gelen her komut sahada yerel komutla **aynı kapıdan** geçer. Eski komut uygulanmaz (10 s; bağlantı/harita gibi uzun işler 30 s).
- Kontrol verisi (reçeteler, harita, kurallar, alarm durumu) saha bilgisayarındadır; yeniden deploy bir şey kaybettirmez.
- Bulut veritabanı (`DATABASE_URL`, Supabase/Postgres) varsa AI/ML için kalıcı kayıt orada da tutulur; aşağıdaki "Üretim verisi ve veritabanı" bölümü.
- Saha bilgisayarı 60 saniye susarsa bulut kendi kritik alarmını üretir.

Saha bilgisayarında `edge/ayarlar.yerel.json` (git'e girmez):

```json
{ "bulut_adres": "https://makom-tunel-production.up.railway.app", "edge_token": "…" }
```

Railway değişkenleri: `EDGE_TOKEN` (aynı değer), `PANEL_KULLANICILAR` (kişi bazlı giriş), isteğe bağlı `ALARM_WEBHOOK`. `PANEL_KULLANICILAR` yoksa tek `PANEL_SIFRE` "panel" adıyla yönetici olarak girer.

Kullanıcı eklemek:

```bash
node kullanici.js ata yonetici
```

Şifreyi sorar, `ad:rol:scrypt$…` satırı üretir; birden çok kullanıcı `;` ile ayrılıp `PANEL_KULLANICILAR`'a konur. Roller: **izleyici** (görür), **operatör** (parametre ve hedef yazar, program yönetir, alarm onaylar), **yönetici** (+ PLC bağlantısı, harita, alarm kuralları, reçete kaydı).

## PLC ağı kartı

Bağlantı sayfasındaki "PLC ağı" kartı saha bilgisayarının Ethernet'ini gösterir (`ag.js`, yalnız macOS): kablo takılı mı, hız, bilgisayarın adresi, ayarlı PLC aynı ağda mı ve ping'e yanıt veriyor mu, o ağda görülen cihazlar. Yönetici yetkisi istemez ve ağı taramaz; yalnız ayarlı PLC adresine 10 saniyede bir ping atar. Kablo takılıp çıkınca ve PLC yanıtı değişince olay kaydına yazar. Arayüz `en0` değilse `ayarlar.json` içinde `"ag_arayuzu"` ya da `AG_ARAYUZU` ortam değişkeni.

## Saha bilgisayarını güncelleme

Saha Mac mini'sinde `~/makom` bir git deposudur; kaynağı aynı bilgisayardaki `~/makom.git` (GitHub anahtarı sahada durmaz). Ofisten Tailscale üzerinden:

```bash
git push saha main                                   # saha = ssh://makom@<tailscale adresi>/~/makom.git
ssh makom@<tailscale adresi> 'cd ~/makom && git pull --ff-only && pkill -f "node servis.js"'   # launchd servisi yeniden başlatır
```

`edge/adres-haritasi.csv` sahada panelden yüklenen gerçek haritadır ve git'te "skip-worktree" işaretlidir; güncelleme ona dokunmaz.

## Sinyal doğrulama (loop check)

`/sinyaller` ekranında PLC'den gelen ham değer değişen satır sarı yanıp söner. PLC ekibiyle birlikte:

- Bir probu elle ısıtın: doğru `T` satırı yanıp sönmeli, değer artmalı.
- Bir fanı panodan çalıştırın: ilgili `S1` satırı 1 olmalı, hız ve güç gelmeli.
- Panodaki anahtarı Manuel'e alın: `AUTO` satırı 0 olmalı.
- Bir probun kablosunu çıkarın: satır "Geçersiz (−32768)" olmalı, 0 değil; Alarmlar'da "prob okunamıyor" gelmeli.

| Kalite | Anlamı |
|---|---|
| İyi | Değer okunuyor |
| Geçersiz (−32768) | PLC bu değeri geçersiz işaretledi (kopuk prob, aralık dışı) |
| PLC adresi reddetti | Bu adres PLC'de yok; adres, alan veya adres tabanı yanlış olabilir |
| Okunamadı / Bağlantı yok | Zaman aşımı veya bağlantı kopuk |
| PLC tanımsız | Haritadaki `plc` adı bağlantı ayarlarında yok |

## Ofiste: sahte PLC ile

```bash
cd edge && npm install
node sahte-plc.js          # Modbus 5020 · arıza paneli http://127.0.0.1:5021
YAZMA=acik node servis.js  # ikinci terminalde · http://127.0.0.1:8080/ayarlar
```

Arıza paneli prob arızası, sürücü arızası, pano Manuel, acil stop ve hız (×1, ×10, ×60) verir. `SIKI=1` haritada olmayan adrese "illegal data address" döner; `SIRA=CDAB` 32 bit değerleri ters kelime sırasıyla sunar.

## Ayarlar (`ayarlar.json`, ortam değişkeniyle de değişir)

Öncelik: ortam değişkeni > panelden girilen (`veri/baglanti.json`) > `ayarlar.json`.

| Ayar | Ortam | Varsayılan | Not |
|---|---|---|---|
| `plcler[0].host` / `port` / `birim_no` | `PLC_HOST` / `PLC_PORT` / `PLC_BIRIM` | 127.0.0.1 / 5020 / 1 | Gerçek PLC'de port genelde 502 |
| `adres_tabani` | `ADRES_TABANI` | 0 | PLC ekibi 1 tabanlı verirse 1 |
| kelime sırası | `KELIME_SIRASI` | ABCD | Panelden PLC başına seçilir |
| `yazma` | `YAZMA=acik` | false | Yalnız sahada; açıkken her saniye `SYS-OUT-HB` artırılır |
| `tek_register_yazma` | | fc6 | PLC yalnız FC16 kabul ediyorsa `fc16` |
| `http_port` / `http_adres` | `HTTP_PORT` / `HTTP_ADRES` | 8080 / 127.0.0.1 | `0.0.0.0` yapılırsa ağdaki herkes yerel paneli girişsiz kullanır |

## Üretim verisi ve veritabanı

Amaç: her kompost partisinin girdisi, süreci ve sonucu eşleşmiş olarak saklansın; zamanla verim tahmini ve "ne yapmalı" önerileri bundan öğrenilir.

| Ne | Nereden | Saha bilgisayarında | Bulut veritabanında |
|---|---|---|---|
| Parti, dolum/boşaltma, analiz, hasat, gözlem, iptal | `/uretim` formları (saha ya da bulut paneli) | `veri/uretim.jsonl` | `uretim_kayit` |
| Dakikalık ölçüm özeti (ünite başına ortalama, en düşük–en yüksek) | PLC, saniyede bir örnek | `kayit/olcum-GÜN.jsonl` | `olcum_dakika` |
| Değişiklikler (yazma, program, reçete, not) ve alarm geliş/gidişleri | servis | `kayit/degisiklikler-AY.jsonl`, `kayit/alarmlar-AY.jsonl` | `olay` |

- Kayıtlar değişmez; yanlış kayıt **iptal** edilip doğrusu girilir. Her kaydın kimliği (UUID) formda üretilir: aynı form iki kez gönderilse ya da iki taraf aynı kaydı alsa da tek kayıt olur.
- Saha bilgisayarı günlük dosyalarını kaldığı yerden (dosya + bayt) okuyup gönderir; bulut "yazdım" demeden imleç ilerlemez (`veri/aktarim.json`). İnternet günlerce kesilse de dönünce eksiksiz tamamlanır.
- Buluttan girilen kayıt veritabanına yazılır ve saniyeler içinde sahaya iner; saha internetsizken de bütün geçmişi görür ve kayıt girer.
- `DATABASE_URL` yoksa her şey sahada birikir; bulut paneli kayıtları sahadan okur ve yeni kaydı sahaya iletir. Veritabanı sonradan eklenince birikmiş her şey gönderilir.
- Şema `db/sema.sql`, sunucu açılışta kurar. Tablolarda RLS açık, politika yok: Supabase'in herkese açık anahtarlarıyla erişilmez; yalnız sunucu okur ve yazar.
- Analiz görünümleri: `v_parti`, `v_hareket`, `v_analiz`, `v_hasat`, `v_parti_sonuc` (parti başına odalara giren ton, hasat kg, kg/ton), `v_unite_parti` (ölçümleri partiye bağlamak için ünitede kalış aralıkları).
- Boyut: 29 ünite için `olcum_dakika` günde ~42.000 satır, ~35–40 MB (yılda ~13 GB). Gerekirse 90 günden eski veri 5 dakikaya indirilir.

Yerel deneme (sahte PLC + yerel Postgres): `createdb makom_test`, sonra `/Volumes/Dev/.claude/launch.json` içindeki `makom-sahte-plc`, `makom-bulut-test` (3100) ve `makom-edge-test` (8080, ayrı test veri klasörü) başlatılır.

## Kayıtlar

`kayit/degerler-GÜN.jsonl` dakikada bir bütün değerler (~25 MB/gün); ertesi gün sıkıştırılır (~10 kat), `kayit_saklama_gun` (365) gün saklanır. Olay, alarm ve değişiklik günlükleri 3 yıl. Buluta değerler yalnız değiştikçe ve sıkıştırılmış gider (tam liste 5 dakikada bir).

## Henüz yok

- Tünel ve oda panellerinde fan/damper elle komutu (şimdilik Sinyaller ve Ayarlar sayfasından yazılır); odada inlet/dönüş havası sıcaklığı haritaya eklenirse panelde görünür.
- Programın parti numarasıyla üretim kayıtlarındaki partinin otomatik eşleşmesi (şimdilik ikisi ayrı girilir).
- Parti raporu (PDF) ve partileri yan yana karşılaştırma ekranı; verim tahmini modeli (veri birikince).
- Bulutta iki adımlı doğrulama (MFA) ve saha bilgisayarı başına ayrı anahtar.
- İnternet yokken telefona alarm (şimdilik bildirim buluttan, `ALARM_WEBHOOK`).
- Birden çok PLC'de PLC başına adres tabanı (şimdilik ortak).
