# MAKOM edge servisi

Endüstriyel bilgisayarda çalışan, PLC ile Modbus TCP konuşan servis. Created by **GOTONOM**.

| Dosya | Ne |
|---|---|
| `servis.js` | PLC'yi saniyede bir okur, panellere ve `/sinyaller` ekranına yayar, değerleri `kayit/` klasörüne yazar |
| `sahte-plc.js` | Gerçek PLC gelmeden denemek için Modbus TCP sunucusu: aynı haritayı kullanır, PLC kurallarını taklit eder |
| `adres-haritasi.csv` | Sinyal listesi: kod, alan, adres, tip, ölçek. **PLC ekibinin listesi gelince değişen tek dosya** |
| `ayarlar.json` | PLC IP'si, port, birim no, adres tabanı, yazma açık/kapalı |
| `sinyaller.html` | Canlı sinyal ekranı (loop check ekranı) |
| `sablon-uret.js` | CSV'yi arayüz dokümanındaki şablonlardan baştan üretir (üzerine yazar) |

## Ofiste: sahte PLC ile

```bash
cd edge && npm install
node sahte-plc.js          # Modbus 5020 · arıza paneli http://127.0.0.1:5021
node servis.js             # ikinci terminalde · http://127.0.0.1:8080/sinyaller
```

- `http://127.0.0.1:8080/bunker.html` bunker panelini canlı modda açar ("CANLI · PLC").
- Arıza paneli prob arızası, sürücü arızası, pano Manuel anahtarı, acil stop ve hız (×1, ×10, ×60) verir.
- `SIKI=1 node sahte-plc.js` haritada olmayan adreslere "illegal data address" döner; PLC'nin adres reddetmesini denemek için.

## Sahada: gerçek PLC'ye salt okunur bağlanmak

1. PLC ekibinden şunları alın: PLC'nin IP'si, Modbus portu (genelde 502), birim no (unit id, genelde 1), adresler 0 mı 1 tabanlı mı.
2. Laptopa PLC ağında boş bir **sabit IP** verin (adresi PLC ekibi söyler) ve switch'e takın. Laptopu PLC ağına PLC ekibinin izni olmadan bağlamayın.
3. Servisi başlatın:

   ```bash
   PLC_HOST=192.168.0.10 PLC_PORT=502 PLC_BIRIM=1 ADRES_TABANI=0 node servis.js
   ```

4. `http://127.0.0.1:8080/sinyaller` açın. Üstte "Bağlı" ve PLC sayacının arttığını görmelisiniz.

**Servis varsayılan olarak hiçbir şey yazmaz.** Salt okunur modda PLC'ye tek bir bayt gitmez; yalnız okuma istekleri gider. Yazma (`YAZMA=acik`) gerçek PLC'de ancak PLC ekibi watchdog ve sınırları programa koyduktan, sinyaller tek tek doğrulandıktan ve operatör hazırken açılır (arayüz dokümanı Bölüm 9).

## Bulut paneli: sahayı uzaktan izlemek ve komut vermek

```
saha bilgisayarı (servis.js) ──HTTPS, saniyede bir──▶ Railway (server.js) ◀── giriş yapmış panel
```

- Saha bilgisayarı buluta **kendisi bağlanır**; tesiste dışarıya port açılmaz, PLC internete hiç çıkmaz.
- Her saniye PLC değerlerini gönderir ve buluttaki panelin kuyruğa koyduğu komutları alır (gecikme ~1 s).
- Buluttan gelen komut sahada yerel komutla **aynı kapıdan** geçer: yazma kapalıysa, sinyal yazılabilir listede yoksa veya değer aralık dışındaysa reddedilir. 10 saniyeden eski komut uygulanmaz. PLC kendi sınırlarını ayrıca uygular.
- İnternet koparsa sahada hiçbir şey değişmez; bulut paneli "Saha bilgisayarı bağlı değil" gösterir ve komut kabul etmez.
- Bulutta `/giris` ile panel şifresiyle girilir. Giriş yapan kullanıcı `/sinyaller` ekranını ve bunker panelini canlı görür; girişsiz ziyaretçi eskisi gibi demo simülasyonunu görür.
- Bunker panelinde "Fanı çalıştır / durdur" düğmeleri yalnız saha bilgisayarında yazma açıkken görünür. PLC uzaktan kontrolde değilse panel bunu söyler; uzaktan kontrol `/sinyaller` ekranından istenir.

Bağlantı için saha bilgisayarında `edge/ayarlar.yerel.json` gerekir (git'e girmez):

```json
{ "bulut_adres": "https://makom-tunel-production.up.railway.app", "edge_token": "…" }
```

Railway'de aynı değer `EDGE_TOKEN`, panel şifresi `PANEL_SIFRE` ortam değişkenidir. İkisi tanımlı değilse bulut sunucusu canlı bağlantıyı kapatır ve yalnız demo sayfalarını sunar.

## Adres listesi gelince

1. `adres-haritasi.csv` dosyasını Excel'de açın. Kod ve açıklama kalsın; **adres**, **tip** ve **ölçek** sütunlarını PLC ekibinin listesine göre düzeltin, **kart_kanal** sütununu doldurun.
2. Kaydedin: "CSV UTF-8" (noktalı virgül, virgül veya sekme ayracı olur).
3. Servis dosyayı bir saniye içinde yeniden yükler; `/sinyaller` ekranı tabloyu yeniler ve "Olaylar"da kaç sinyalin değiştiğini yazar. Servisi yeniden başlatmak gerekmez.

Hatalı satır (tanınmayan alan, çakışan adres, aynı kod) atlanır ve ekranın üstünde kırmızı kutuda satır numarasıyla gösterilir; geri kalan sinyaller okunmaya devam eder.

Adres yazımı: `101` (adres tabanına göre), ya da `30102` / `40001` gibi beş haneli Modbus yazımı. Beş haneli yazımda ilk hane alanı söyler (0 coil, 1 discrete input, 3 input register, 4 holding register), kalanı 1 tabanlıdır.

## Sinyal doğrulama (loop check)

`/sinyaller` ekranında PLC'den gelen ham değer değişen satır sarı yanıp söner. PLC ekibiyle birlikte:

- Bir probu elle ısıtın: doğru `T` satırı yanıp sönmeli, değer artmalı.
- Bir fanı panodan çalıştırın: ilgili `S1` satırı 1 olmalı, hız ve güç gelmeli.
- Panodaki anahtarı Manuel'e alın: `AUTO` satırı 0 olmalı.
- Bir probun kablosunu çıkarın: satır "Geçersiz (−32768)" olmalı, 0 değil.

Kalite sütunu:

| Kalite | Anlamı |
|---|---|
| İyi | Değer okunuyor |
| Geçersiz (−32768) | PLC bu değeri geçersiz işaretledi (kopuk prob, aralık dışı) |
| PLC adresi reddetti | Bu adres PLC'de yok; adres, alan veya adres tabanı yanlış olabilir |
| Okunamadı / Bağlantı yok | Zaman aşımı veya bağlantı kopuk |

Okunan değerler dakikada bir `kayit/degerler-GÜN.jsonl`, olaylar `kayit/olaylar-GÜN.log` dosyasına yazılır.

## Ayarlar (`ayarlar.json`, ortam değişkeniyle de değişir)

| Ayar | Ortam | Varsayılan | Not |
|---|---|---|---|
| `plc.host` / `plc.port` / `plc.birim_no` | `PLC_HOST` / `PLC_PORT` / `PLC_BIRIM` | 127.0.0.1 / 5020 / 1 | Gerçek PLC'de port genelde 502 |
| `adres_tabani` | `ADRES_TABANI` | 0 | PLC ekibi 1 tabanlı verirse 1 |
| `kelime_sirasi` | | yuksek-once | 32 bit değerlerde (kWh) `dusuk-once` olabilir |
| `yazma` | `YAZMA=acik` | false | Açıkken her saniye `SYS-OUT-HB` artırılır |
| `tek_register_yazma` | | fc6 | PLC yalnız FC16 kabul ediyorsa `fc16` |
| `http_port` / `http_adres` | `HTTP_PORT` / `HTTP_ADRES` | 8080 / 127.0.0.1 | Tabletler için `0.0.0.0`; o zaman yazma açıkken ağdaki herkes yazabilir |

## Henüz yok

- Tarif ve çevrim motoru: bunker paneli canlı modda ölçümleri gösterir, fan kararını PLC'nin kendi programı verir. Paneldeki proses ayarları (çalışma/durma süresi, hedef sıcaklık) henüz PLC'ye gitmiyor; PLC programı bu parametreleri Modbus'tan açarsa doğrudan yazılabilir.
- Tünel ve oda panellerinin canlı modu (sinyaller okunuyor, `/sinyaller` ekranında görünüyor).
- Buluta gönderim ve uzun süreli veritabanı; şimdilik dosyaya kayıt.
- Kişi bazında kullanıcı ve yetki: bulutta tek bir panel şifresi var.
