// Arayüz dokümanının 7. bölümündeki şablonlardan adres-haritasi.csv üretir.
// PLC ekibinin listesi gelince bu dosya değil, doğrudan CSV düzenlenir.
// Çalıştırma: node sablon-uret.js  (var olan CSV'nin üzerine yazar)
'use strict';
const fs = require('fs');
const path = require('path');
const { BASLIK } = require('./harita');
const A = require('./alarm');

// [kod eki, açıklama, alan, ofset, tip, ölçek, birim, yazma, min, max, geri bildirim eki, grup]
// Parametreler (PAR-…) PLC programının kullandığı ayarlardır; grup sütunu dolu satırlar Ayarlar sayfasında görünür.
// Adresleri şablondur (her ünitede HR 20'den başlar); PLC ekibinin listesi gelince değişir.
const BUNKER = [
  ['IN-STAT', 'Durum ve kalite bitleri (yeni)', 'IR', 0, 'uint16', 1, 'bit'],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map(k => [`IN-T${k}`, `Kompost sıcaklığı, prob ${k} (PT100)`, 'IR', k, 'int16', 0.1, '°C']),
  ['IN-P1', 'Statik basınç', 'IR', 9, 'int16', 1, 'Pa'],
  ['IN-O1', 'O₂', 'IR', 10, 'int16', 0.1, '%'],
  ['IN-Q1', 'Hava debisi', 'IR', 11, 'int16', 10, 'm³/h'],
  ['IN-F1', 'Mevcut fan hızı', 'IR', 12, 'int16', 0.1, '%'],
  ['IN-KW', 'Fan anlık gücü (yeni)', 'IR', 13, 'int16', 0.1, 'kW'],
  ['IN-K1', 'Fan enerji sayacı', 'IR', 14, 'uint32', 1, 'kWh'],
  ['IN-F1-APP', 'Uygulanan fan hızı hedefi (yeni)', 'IR', 16, 'int16', 0.1, '%'],
  ['IN-S1', 'Fan çalışıyor', 'DI', 0, 'bool', 1, ''],
  ['IN-FLT', 'Sürücü arızası (yeni)', 'DI', 1, 'bool', 1, ''],
  ['IN-AUTO', 'Pano anahtarı Otomatik konumda (yeni)', 'DI', 2, 'bool', 1, ''],
  ['OUT-S1', 'Fan çalıştır isteği', 'COIL', 0, 'bool', 1, '', 'evet', 0, 1],
  ['OUT-F1', 'Hedef fan hızı', 'HR', 0, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-F1-APP'],
  ['PAR-MOD', 'Çalışma modu (0 sürekli fan, 1 otomatik çevrim, 2 fan kapalı)', 'HR', 20, 'int16', 1, '', 'evet', 0, 2, '', 'Etap'],
  ['PAR-FAN-CALISMA', 'Fan çalışma süresi (temel)', 'HR', 21, 'int16', 1, 'dk', 'evet', 1, 7, '', 'Fan çevrimi'],
  ['PAR-FAN-DURMA', 'Fan durma süresi', 'HR', 22, 'int16', 1, 'dk', 'evet', 5, 60, '', 'Fan çevrimi'],
  ['PAR-FAN-HIZ', 'Çevrimde fan hızı', 'HR', 23, 'int16', 0.1, '%', 'evet', 20, 100, '', 'Fan çevrimi'],
  ['PAR-T-HEDEF', 'Kompost hedef sıcaklığı', 'HR', 24, 'int16', 0.1, '°C', 'evet', 40, 85, '', 'Sıcaklık'],
  ['PAR-T-UST', 'Kompost üst limiti (çevrimi uzatır)', 'HR', 25, 'int16', 0.1, '°C', 'evet', 40, 90, '', 'Sıcaklık'],
  ['PAR-T-ALT', 'Kompost alt limiti', 'HR', 26, 'int16', 0.1, '°C', 'evet', 20, 85, '', 'Sıcaklık'],
  ['PAR-O2-MIN', 'En düşük O₂ (altında çevrimi uzatır)', 'HR', 27, 'int16', 0.1, '%', 'evet', 1, 21, '', 'Sıcaklık'],
];
const TUNEL = [
  ['IN-STAT', 'Durum ve kalite bitleri (yeni)', 'IR', 0, 'uint16', 1, 'bit'],
  ...[1, 2, 3, 4].map(k => [`IN-T${k}`, `Kompost sıcaklığı, prob ${k} (PT100)`, 'IR', k, 'int16', 0.1, '°C']),
  ['IN-T5', 'Giriş (taze) hava sıcaklığı', 'IR', 5, 'int16', 0.1, '°C'],
  ['IN-T6', 'Baca sıcaklığı', 'IR', 6, 'int16', 0.1, '°C'],
  ['IN-T7', 'Dönüş havası sıcaklığı', 'IR', 7, 'int16', 0.1, '°C'],
  ['IN-T8', 'Dış hava sıcaklığı', 'IR', 8, 'int16', 0.1, '°C'],
  ['IN-RH1', 'Bağıl nem', 'IR', 9, 'int16', 0.1, '%'],
  ['IN-O1', 'O₂', 'IR', 10, 'int16', 0.1, '%'],
  ['IN-P1', 'Statik basınç', 'IR', 11, 'int16', 1, 'Pa'],
  ['IN-N1', 'NH₃ (dönüş havası)', 'IR', 12, 'int16', 0.1, 'ppm'],
  ['IN-Q1', 'Hava debisi', 'IR', 13, 'int16', 10, 'm³/h'],
  ['IN-D-A-FB', 'Giriş damperi gerçek konumu (yeni)', 'IR', 14, 'int16', 0.1, '%'],
  ['IN-D-B-FB', 'Dönüş damperi gerçek konumu (yeni)', 'IR', 15, 'int16', 0.1, '%'],
  ['IN-F1-A', 'Fan A mevcut hız', 'IR', 16, 'int16', 0.1, '%'],
  ['IN-KW-A', 'Fan A anlık güç (yeni)', 'IR', 17, 'int16', 0.1, 'kW'],
  ['IN-K1-A', 'Fan A enerji sayacı', 'IR', 18, 'uint32', 1, 'kWh'],
  ['IN-F1-B', 'Fan B mevcut hız', 'IR', 20, 'int16', 0.1, '%'],
  ['IN-KW-B', 'Fan B anlık güç (yeni)', 'IR', 21, 'int16', 0.1, 'kW'],
  ['IN-K1-B', 'Fan B enerji sayacı', 'IR', 22, 'uint32', 1, 'kWh'],
  ['IN-F1-A-APP', 'Uygulanan fan A hedefi (yeni)', 'IR', 24, 'int16', 0.1, '%'],
  ['IN-F1-B-APP', 'Uygulanan fan B hedefi (yeni)', 'IR', 25, 'int16', 0.1, '%'],
  ['IN-D-A-APP', 'Uygulanan giriş damperi hedefi (yeni)', 'IR', 26, 'int16', 0.1, '%'],
  ['IN-D-B-APP', 'Uygulanan dönüş damperi hedefi (yeni)', 'IR', 27, 'int16', 0.1, '%'],
  ['IN-S1-A', 'Fan A çalışıyor', 'DI', 0, 'bool', 1, ''],
  ['IN-S1-B', 'Fan B çalışıyor', 'DI', 1, 'bool', 1, ''],
  ['IN-FLT-A', 'Fan A sürücü arızası (yeni)', 'DI', 2, 'bool', 1, ''],
  ['IN-FLT-B', 'Fan B sürücü arızası (yeni)', 'DI', 3, 'bool', 1, ''],
  ['IN-AUTO', 'Pano anahtarı Otomatik konumda (yeni)', 'DI', 4, 'bool', 1, ''],
  ['OUT-S1-A', 'Fan A çalıştır isteği', 'COIL', 0, 'bool', 1, '', 'evet', 0, 1],
  ['OUT-S1-B', 'Fan B çalıştır isteği', 'COIL', 1, 'bool', 1, '', 'evet', 0, 1],
  ['OUT-F1-A', 'Fan A hedef hız', 'HR', 0, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-F1-A-APP'],
  ['OUT-F1-B', 'Fan B hedef hız', 'HR', 1, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-F1-B-APP'],
  ['OUT-D-A', 'Giriş damperi hedef konumu', 'HR', 2, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-D-A-APP'],
  ['OUT-D-B', 'Dönüş damperi hedef konumu', 'HR', 3, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-D-B-APP'],
  ['PAR-ETAP', 'Etap (1 dolum, 2 ısınma, 3 pastörizasyon, 4 kondisyon, 5 soğutma, 6 misel)', 'HR', 20, 'int16', 1, '', 'evet', 0, 9, '', 'Etap'],
  ['PAR-T-KOMPOST', 'Kompost hedef sıcaklığı', 'HR', 21, 'int16', 0.1, '°C', 'evet', 15, 62, '', 'Sıcaklık'],
  ['PAR-T-HAVA-MIN', 'Giriş havası en düşük', 'HR', 22, 'int16', 0.1, '°C', 'evet', 10, 65, '', 'Sıcaklık'],
  ['PAR-T-HAVA-MAX', 'Giriş havası en yüksek', 'HR', 23, 'int16', 0.1, '°C', 'evet', 10, 70, '', 'Sıcaklık'],
  ['PAR-TAZE-MIN', 'En az taze hava', 'HR', 24, 'int16', 0.1, '%', 'evet', 0, 100, '', 'Hava'],
  ['PAR-TAZE-MAX', 'En çok taze hava', 'HR', 25, 'int16', 0.1, '%', 'evet', 0, 100, '', 'Hava'],
  ['PAR-FAN-HIZ', 'Sirkülasyon fan hızı', 'HR', 26, 'int16', 0.1, '%', 'evet', 20, 100, '', 'Hava'],
  ['PAR-O2-MIN', 'O₂ en az (altında taze hava artar)', 'HR', 27, 'int16', 0.1, '%', 'evet', 1, 21, '', 'Hava'],
];
const ODA = [
  ['IN-STAT', 'Durum ve kalite bitleri (yeni)', 'IR', 0, 'uint16', 1, 'bit'],
  ['IN-T1', 'Hava sıcaklığı (PT100)', 'IR', 1, 'int16', 0.1, '°C'],
  ...[2, 3, 4, 5, 6].map(k => [`IN-T${k}`, `Kompost sıcaklığı, prob ${k - 1} (PT100)`, 'IR', k, 'int16', 0.1, '°C']),
  ['IN-C1', 'CO₂', 'IR', 7, 'int16', 1, 'ppm'],
  ['IN-RH1', 'Bağıl nem', 'IR', 8, 'int16', 0.1, '%'],
  ['IN-Q1', 'Hava debisi', 'IR', 9, 'int16', 10, 'm³/h'],
  ['IN-F1', 'Mevcut fan hızı', 'IR', 10, 'int16', 0.1, '%'],
  ['IN-KW', 'Fan anlık gücü (yeni)', 'IR', 11, 'int16', 0.1, 'kW'],
  ['IN-K1', 'Fan enerji sayacı', 'IR', 12, 'uint32', 1, 'kWh'],
  ['IN-D-A-FB', 'Giriş damperi gerçek konumu (yeni)', 'IR', 14, 'int16', 0.1, '%'],
  ['IN-D-B-FB', 'Dönüş damperi gerçek konumu (yeni)', 'IR', 15, 'int16', 0.1, '%'],
  ['IN-F1-APP', 'Uygulanan fan hedefi (yeni)', 'IR', 16, 'int16', 0.1, '%'],
  ['IN-D-A-APP', 'Uygulanan giriş damperi hedefi (yeni)', 'IR', 17, 'int16', 0.1, '%'],
  ['IN-D-B-APP', 'Uygulanan dönüş damperi hedefi (yeni)', 'IR', 18, 'int16', 0.1, '%'],
  ['IN-H-APP', 'Uygulanan ısıtma hedefi (yeni)', 'IR', 19, 'int16', 0.1, '%'],
  ['IN-C-APP', 'Uygulanan soğutma hedefi (yeni)', 'IR', 20, 'int16', 0.1, '%'],
  ['IN-S1', 'Fan çalışıyor', 'DI', 0, 'bool', 1, ''],
  ['IN-FLT', 'Sürücü arızası (yeni)', 'DI', 1, 'bool', 1, ''],
  ['IN-AUTO', 'Pano anahtarı Otomatik konumda (yeni)', 'DI', 2, 'bool', 1, ''],
  ['IN-H-RUN', 'Isıtma çalışıyor (yeni)', 'DI', 3, 'bool', 1, ''],
  ['IN-C-RUN', 'Soğutma çalışıyor (yeni)', 'DI', 4, 'bool', 1, ''],
  ['OUT-S1', 'Fan çalıştır isteği', 'COIL', 0, 'bool', 1, '', 'evet', 0, 1],
  ['OUT-F1', 'Hedef fan hızı', 'HR', 0, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-F1-APP'],
  ['OUT-D-A', 'Giriş damperi hedef konumu', 'HR', 1, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-D-A-APP'],
  ['OUT-D-B', 'Dönüş damperi hedef konumu', 'HR', 2, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-D-B-APP'],
  ['OUT-H', 'Isıtma hedefi', 'HR', 3, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-H-APP'],
  ['OUT-C', 'Soğutma hedefi', 'HR', 4, 'int16', 0.1, '%', 'evet', 0, 100, 'IN-C-APP'],
  ['PAR-ETAP', 'Etap (1 toprak örtü miseli, 2 şoklama, 3 hasat, 4 sulama arası, 5 temizlik)', 'HR', 20, 'int16', 1, '', 'evet', 0, 9, '', 'Etap'],
  ['PAR-KOMPOST-T', 'Kompost üst sınırı (aşılırsa soğutma)', 'HR', 26, 'int16', 0.1, '°C', 'evet', 15, 30, '', 'İklim'],
  ['PAR-HAVA-T', 'Hedef hava sıcaklığı', 'HR', 21, 'int16', 0.1, '°C', 'evet', 10, 30, '', 'İklim'],
  ['PAR-RH', 'Hedef bağıl nem', 'HR', 22, 'int16', 0.1, '%', 'evet', 60, 100, '', 'İklim'],
  ['PAR-CO2', 'Hedef CO₂', 'HR', 23, 'int16', 1, 'ppm', 'evet', 400, 20000, '', 'İklim'],
  ['PAR-FAN-MIN', 'En düşük fan hızı', 'HR', 24, 'int16', 0.1, '%', 'evet', 20, 100, '', 'Hava'],
  ['PAR-TAZE-MIN', 'En az taze hava', 'HR', 25, 'int16', 0.1, '%', 'evet', 0, 100, '', 'Hava'],
];
const DEPO = [
  ['IN-STAT', 'Durum ve kalite bitleri (yeni)', 'IR', 0, 'uint16', 1, 'bit'],
  ['IN-T1', 'Depo sıcaklığı (PT100)', 'IR', 1, 'int16', 0.1, '°C'],
  ['IN-RH1', 'Bağıl nem', 'IR', 2, 'int16', 0.1, '%'],
  ['PAR-T', 'Hedef depo sıcaklığı', 'HR', 20, 'int16', 0.1, '°C', 'evet', -2, 10, '', 'İklim'],
];
const SISTEM = [
  ['IN-HB', 'PLC canlılık sayacı', 'IR', 0, 'uint16', 1, ''],
  ['IN-REMOTE', 'PLC bilgisayarın hedeflerini uyguluyor', 'DI', 0, 'bool', 1, ''],
  ['IN-SAFE', 'PLC güvenli modda', 'DI', 1, 'bool', 1, ''],
  ['IN-ESTOP', 'Acil stop basılı (yeni)', 'DI', 2, 'bool', 1, ''],
  ['OUT-REQ', 'Uzaktan kontrol isteği', 'COIL', 0, 'bool', 1, '', 'servis', 0, 1],
  ['OUT-HB', 'Bilgisayar canlılık sayacı', 'HR', 0, 'uint16', 1, '', 'servis', 0, 65535],
];

const UNITELER = [
  ['SYS', 0, SISTEM],
  ['B1', 100, BUNKER], ['B2', 150, BUNKER], ['B3', 200, BUNKER],
  ['R1', 300, TUNEL], ['R2', 350, TUNEL], ['R3', 400, TUNEL], ['R4', 450, TUNEL],
  ['S1', 500, DEPO],
  ...Array.from({ length: 20 }, (_, i) => [`O${String(i + 1).padStart(2, '0')}`, 1000 + i * 50, ODA]),
];

const satirlar = [
  '# MAKOM PLC adres haritası — AgriTonom PLC arayüz dokümanı Bölüm 7 şablonlarından üretildi.',
  '# Adresler 0 tabanlı protokol adresidir (ayarlar.json: adres_tabani). 30101 / 40001 gibi beş haneli yazım da kabul edilir.',
  '# Ölçek: mühendislik değeri = ham × ölçek + ofset (°C × 10 → 0,1; m³/h ÷ 10 → 10). Tip: bool, int16, uint16, int32, uint32, float32 (INT, DINT, REAL de olur).',
  '# Yazma: boş = salt okunur, evet = panelden yazılabilir (min ve max zorunlu), servis = yalnızca servis yazar. Adım: bir yazmada en çok değişim (boş = sınırsız).',
  '# Grup: dolu satırlar Ayarlar sayfasında o başlık altında görünür (PLC parametreleri). PLC: boş = ilk PLC; birden çok PLC varsa bağlantı ayarındaki adı.',
  '# Bu dosya kaydedilince çalışan servis haritayı kendiliğinden yeniden yükler.',
  BASLIK.join(';'),
];
for (const [u, taban, sablon] of UNITELER) {
  for (const [ek, aciklama, alan, ofset, tip, olcek, birim, yazma = '', min = '', max = '', geri = '', grup = ''] of sablon) {
    const r = { kod: `${u}-${ek}`, aciklama: aciklama.replace(' (yeni)', ''), alan, adres: taban + ofset, tip, olcek: String(olcek).replace('.', ','), ofset: '', birim, yazma, min, max, geri_bildirim: geri ? `${u}-${geri}` : '', adim: '', grup, plc: '', kart_kanal: '' };
    satirlar.push(BASLIK.map(k => r[k] ?? '').join(';'));
  }
}
const hedef = path.join(__dirname, 'adres-haritasi.csv');
fs.writeFileSync(hedef, satirlar.join('\n') + '\n');
console.log(`${satirlar.filter(x => !x.startsWith('#')).length - 1} sinyal → ${hedef}`);

/* ---------- alarm kuralları ----------
   Eşikler başlangıç değeridir: MAKOM'un proses değerleriyle güncellenir. Desen: * herhangi, ? tek karakter.
   Mantar odası ve tünelde alarmlar çoğunlukla reçetedeki hedefe göre sapmadır (hedef etap etap değişir). */
const K = [
  // [kural, kod deseni, tür, eşik, histerezis, gecikme s, bırakma s, öncelik, mesaj, yapılacak, koşul, referans]
  ['PLC-BAGLANTI', '*', 'baglanti', '', '', 10, 0, 'kritik', 'PLC {kod} ile bağlantı yok', 'Ağ kablosu, switch ve PLC beslemesini kontrol edin; PLC kendi programıyla çalışmaya devam eder', '', ''],
  ['PLC-SAYAC-DONDU', 'SYS-IN-HB', 'donuk', 10, '', 0, 0, 'kritik', 'PLC canlılık sayacı {esik} s\'dir değişmiyor: PLC programı durmuş olabilir', 'PLC ekibini arayın; panodaki PLC durum ışıklarına bakın', '', ''],
  ['ACIL-STOP', 'SYS-IN-ESTOP', 'esit', 1, '', 0, 0, 'kritik', 'Acil stop basılı', 'Acil stop nedenini bulun; güvenli olunca sahada kurtarın', '', ''],
  ['GUVENLI-MOD', 'SYS-IN-SAFE', 'esit', 1, '', 15, 0, 'yuksek', 'PLC güvenli modda: bilgisayarın hedeflerini uygulamıyor', 'Sinyaller ekranından uzaktan kontrol isteyin; watchdog sayacını kontrol edin', '@yazma=1', ''],
  ['PROB-ARIZA', '*-IN-T?', 'kalite', '', '', 30, 0, 'yuksek', '{unite}: {aciklama} okunamıyor ({deger})', 'Prob kablosu ve bağlantısını kontrol edin; ortalama bu prob olmadan hesaplanır', '', ''],
  ['SENSOR-ARIZA', '*-IN-[ORCNPQ]*', 'kalite', '', '', 60, 0, 'orta', '{unite}: {aciklama} okunamıyor ({deger})', 'Sensörü ve kablosunu kontrol edin', '', ''],
  ['SURUCU-ARIZA', '*-IN-FLT*', 'esit', 1, '', 0, 0, 'kritik', '{unite}: {aciklama}', 'Sürücü panosundaki hata kodunu okuyun; fanı sahada sıfırlayın', '', ''],
  ['PANO-MANUEL', '*-IN-AUTO', 'esit', 0, '', 120, 0, 'dusuk', '{unite}: pano anahtarı Manuel konumda; PLC bu üniteyi yönetmiyor', 'İş bittiyse anahtarı Otomatik konuma alın', '', ''],
  ['FAN-CALISMIYOR', 'B?-IN-S1', 'esit', 0, '', 30, 0, 'yuksek', '{unite}: fan çalıştır isteği var ama fan çalışmıyor', 'Sürücüyü, kontaktörü ve pano anahtarını kontrol edin', '{u}-OUT-S1=1 & SYS-IN-REMOTE=1', ''],
  ['TUNEL-FAN-A', 'R?-IN-S1-A', 'esit', 0, '', 30, 0, 'kritik', '{unite}: fan A çalıştır isteği var ama çalışmıyor', 'Pastörizasyonda fan durması kompostu bozar: sürücüyü hemen kontrol edin', '{u}-OUT-S1-A=1 & SYS-IN-REMOTE=1', ''],
  ['TUNEL-FAN-B', 'R?-IN-S1-B', 'esit', 0, '', 30, 0, 'kritik', '{unite}: fan B çalıştır isteği var ama çalışmıyor', 'Sürücüyü hemen kontrol edin', '{u}-OUT-S1-B=1 & SYS-IN-REMOTE=1', ''],
  ['ODA-FAN', 'O??-IN-S1', 'esit', 0, '', 60, 0, 'yuksek', '{unite}: fan çalıştır isteği var ama çalışmıyor', 'Sürücüyü ve pano anahtarını kontrol edin', '{u}-OUT-S1=1 & SYS-IN-REMOTE=1', ''],
  ['BUNKER-SICAK', 'B?-IN-T?', 'ust', 85, 2, 300, 0, 'yuksek', '{unite}: {aciklama} {deger} °C (üst sınır {esik})', 'Fan çevrimini ve O₂ değerini kontrol edin', '', ''],
  ['BUNKER-SOGUK', 'B?-IN-T?', 'alt', 45, 2, 1800, 0, 'orta', '{unite}: {aciklama} {deger} °C (alt sınır {esik})', 'Kompost reçetesini ve nemi kontrol edin', '{u}-PAR-MOD=1 & @adim_saat>=12', ''],
  ['BUNKER-O2', 'B?-IN-O1', 'alt', 5, 1, 1800, 0, 'orta', '{unite}: O₂ %{deger} (en az %{esik})', 'Fan çevrimini uzatın; spigot hatlarını kontrol edin', '{u}-PAR-MOD=1', ''],
  ['TUNEL-ASIRI-SICAK', 'R?-IN-T[1-4]', 'ust', 64, 1, 300, 0, 'kritik', '{unite}: kompost {deger} °C (en çok {esik}); faydalı mikroorganizmalar zarar görür', 'Taze hava ve soğutmayı artırın; reçeteyi kontrol edin', '', ''],
  ['TUNEL-SAPMA', 'R?-IN-T1', 'sapma', 4, 1, 1800, 300, 'orta', '{unite}: kompost {deger} °C, hedef {ref} °C', 'Hava sıcaklığı sınırlarını ve taze hava oranını kontrol edin', '', '{u}-PAR-T-KOMPOST'],
  ['TUNEL-PROB-FARKI', 'R?-IN-T[1-4]', 'yayilim', 4, 1, 1800, 0, 'orta', '{unite}: kompost probları arasında {deger} °C fark', 'Düzensiz hava akışı veya sıkışma: dolumu ve hava kanallarını kontrol edin', '', ''],
  ['TUNEL-O2', 'R?-IN-O1', 'alt', 8, 1, 600, 0, 'yuksek', '{unite}: O₂ %{deger} (en az %{esik})', 'Taze hava oranını artırın', '', ''],
  ['TUNEL-NH3-SOGUTMA', 'R?-IN-N1', 'ust', 10, 2, 900, 0, 'yuksek', '{unite}: soğutmada NH₃ {deger} ppm; tohumlamaya hazır değil', 'Kondisyonu uzatın; NH₃ 5–8 ppm altına inmeden tohumlamayın', '{u}-PAR-ETAP=5', ''],
  ['TUNEL-FAZ3-SICAK', 'R?-IN-T[1-4]', 'ust', 27, 0.5, 600, 0, 'yuksek', '{unite}: misel gelişiminde kompost {deger} °C', 'Taze hava ve soğutmayı artırın', '{u}-PAR-ETAP=6', ''],
  ['TUNEL-FAZ3-KRITIK', 'R?-IN-T[1-4]', 'ust', 29, 0.5, 600, 0, 'kritik', '{unite}: misel gelişiminde kompost {deger} °C: misel zarar görür', 'Hemen soğutun', '{u}-PAR-ETAP=6', ''],
  ['ODA-KOMPOST-SICAK', 'O??-IN-T[2-6]', 'ust', 28, 0.5, 600, 0, 'yuksek', '{unite}: {aciklama} {deger} °C', 'Hava sıcaklığını düşürün, taze havayı artırın', '', ''],
  ['ODA-KOMPOST-KRITIK', 'O??-IN-T[2-6]', 'ust', 30, 0.5, 600, 0, 'kritik', '{unite}: {aciklama} {deger} °C: misel zarar görür', 'Hemen soğutun', '', ''],
  ['ODA-HAVA-SAPMA', 'O??-IN-T1', 'sapma', 2, 0.5, 1800, 300, 'orta', '{unite}: hava {deger} °C, hedef {ref} °C', 'Isıtma/soğutma vanalarını ve damperleri kontrol edin', '', '{u}-PAR-HAVA-T'],
  ['ODA-NEM-SAPMA', 'O??-IN-RH1', 'sapma', 6, 1, 1800, 300, 'orta', '{unite}: nem %{deger}, hedef %{ref}', 'Nemlendirme ve taze hava oranını kontrol edin', '', '{u}-PAR-RH'],
  ['ODA-CO2-YUKSEK', 'O??-IN-C1', 'ust-sapma', 400, 100, 1800, 300, 'orta', '{unite}: CO₂ {deger} ppm, hedef {ref} ppm', 'Taze hava damperini kontrol edin', '{u}-PAR-ETAP>=2', '{u}-PAR-CO2'],
  ['ODA-CO2-COK', 'O??-IN-C1', 'ust', 15000, 500, 300, 0, 'yuksek', '{unite}: CO₂ {deger} ppm (en çok {esik})', 'Odaya girmeden önce havalandırın', '', ''],
  ['DEPO-SICAK', 'S?-IN-T1', 'ust', 6, 0.5, 1800, 0, 'yuksek', 'Soğuk depo {deger} °C (en çok {esik} °C): ürün kalitesi düşer', 'Soğutma grubunu ve kapıyı kontrol edin (yükleme sırasında kısa yükselme normaldir)', '', ''],
  ['DEPO-DONMA', 'S?-IN-T1', 'alt', -0.5, 0.5, 900, 0, 'yuksek', 'Soğuk depo {deger} °C: donma riski', 'Termostat ayarını kontrol edin', '', ''],
];
const kHedef = path.join(__dirname, 'alarm-kurallari.csv');
const kq = v => { const x = String(v ?? ''); return /[;"]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
fs.writeFileSync(kHedef, [
  '# MAKOM alarm kuralları. Bir kural kod desenine uyan her sinyal için ayrı alarm üretir (* herhangi, ? tek karakter, [1-4] aralık).',
  '# Tür: ust, alt, esit, kalite (sensör okunamıyor), donuk (eşik saniye değişmiyor), sapma (referanstan uzaklık), baglanti (PLC).',
  '# yayilim: bir ünitede desene uyan sinyallerin en büyüğü − en küçüğü; ust-sapma / alt-sapma: referansın üstü / altı. @adim_saat: ünitedeki programın adımında geçen saat.',
  '# Gecikme: koşul bu kadar saniye sürmeden alarm gelmez. Bırakma: koşul bu kadar saniye kalkmış olmadan alarm kapanmaz. Histerezis: eşikten bu kadar geri dönmeli.',
  '# Koşul: "{u}-OUT-S1=1 & SYS-IN-REMOTE=1" gibi; {u} ünite (B1, O03). @yazma=1 yalnız yazma açıkken. Öncelik: kritik, yuksek, orta, dusuk.',
  '# Eşikler başlangıç değeridir; MAKOM ile gözden geçirilir. Bu dosya kaydedilince servis kuralları yeniden yükler.',
  A.BASLIK.join(';'),
  ...K.map(r => r.map(kq).join(';')),
].join('\n') + '\n');
const kontrol = A.kurallariOku(fs.readFileSync(kHedef, 'utf8'));
console.log(`${kontrol.kurallar.length} alarm kuralı → ${kHedef}${kontrol.hatalar.length ? ' · HATA: ' + kontrol.hatalar.join(' · ') : ''}`);

/* ---------- örnek reçeteler (MAKOM'un değerleriyle değiştirilecek) ---------- */
const R = { receteler: [
  { ad: 'Faz I · standart fermentasyon', sinif: 'B', surum: 1, aciklama: 'Bunker paneli etapları: dolum, üç fermentasyon, boşaltma. Süreler ve sıcaklıklar MAKOM ile teyit edilecek.', kaydeden: 'şablon', zaman: Date.now(), adimlar: [
    { ad: 'Dolum', saat: 24, rampa: false, degerler: { 'PAR-MOD': 0, 'PAR-FAN-HIZ': 100 } },
    { ad: 'Fermentasyon 1', saat: 60, rampa: false, degerler: { 'PAR-MOD': 1, 'PAR-FAN-CALISMA': 5, 'PAR-FAN-DURMA': 25, 'PAR-FAN-HIZ': 100, 'PAR-T-HEDEF': 72, 'PAR-T-UST': 78, 'PAR-T-ALT': 60, 'PAR-O2-MIN': 8 } },
    { ad: 'Fermentasyon 2', saat: 60, rampa: false, degerler: { 'PAR-MOD': 1, 'PAR-FAN-CALISMA': 5, 'PAR-FAN-DURMA': 25, 'PAR-FAN-HIZ': 100, 'PAR-T-HEDEF': 76, 'PAR-T-UST': 80, 'PAR-T-ALT': 65, 'PAR-O2-MIN': 8 } },
    { ad: 'Fermentasyon 3', saat: 72, rampa: false, degerler: { 'PAR-MOD': 1, 'PAR-FAN-CALISMA': 5, 'PAR-FAN-DURMA': 25, 'PAR-FAN-HIZ': 100, 'PAR-T-HEDEF': 74, 'PAR-T-UST': 80, 'PAR-T-ALT': 65, 'PAR-O2-MIN': 8 } },
    { ad: 'Boşaltma', saat: 0, rampa: false, degerler: { 'PAR-MOD': 2 } },
  ] },
  { ad: 'Faz II · pastörizasyon ve kondisyon', sinif: 'R', surum: 1, aciklama: 'Isınma ≤1,5 °C/saat, 58–59 °C pastörizasyon, 47–48 °C kondisyon, ≤2 °C/saat soğutma. Değerler MAKOM ile teyit edilecek.', kaydeden: 'şablon', zaman: Date.now(), adimlar: [
    { ad: 'Dolum ve dengeleme', saat: 12, rampa: false, degerler: { 'PAR-ETAP': 1, 'PAR-T-KOMPOST': 48, 'PAR-T-HAVA-MIN': 40, 'PAR-T-HAVA-MAX': 50, 'PAR-TAZE-MIN': 10, 'PAR-TAZE-MAX': 40, 'PAR-FAN-HIZ': 60, 'PAR-O2-MIN': 12 } },
    { ad: 'Isınma', saat: 8, rampa: true, degerler: { 'PAR-ETAP': 2, 'PAR-T-KOMPOST': 58, 'PAR-T-HAVA-MIN': 50, 'PAR-T-HAVA-MAX': 60, 'PAR-TAZE-MIN': 5, 'PAR-TAZE-MAX': 20 } },
    { ad: 'Pastörizasyon', saat: 10, rampa: false, sayac: '{u}-IN-T[1-4] >= 57', degerler: { 'PAR-ETAP': 3, 'PAR-T-KOMPOST': 58.5, 'PAR-T-HAVA-MIN': 56, 'PAR-T-HAVA-MAX': 60, 'PAR-TAZE-MIN': 5, 'PAR-TAZE-MAX': 15 } },
    { ad: 'Kondisyona iniş', saat: 8, rampa: true, degerler: { 'PAR-ETAP': 4, 'PAR-T-KOMPOST': 48, 'PAR-T-HAVA-MIN': 44, 'PAR-T-HAVA-MAX': 50, 'PAR-TAZE-MIN': 10, 'PAR-TAZE-MAX': 40 } },
    { ad: 'Kondisyon', saat: 72, rampa: false, gecis: '{u}-IN-N1 < 8', degerler: { 'PAR-ETAP': 4, 'PAR-T-KOMPOST': 47, 'PAR-T-HAVA-MIN': 42, 'PAR-T-HAVA-MAX': 50, 'PAR-TAZE-MIN': 15, 'PAR-TAZE-MAX': 60, 'PAR-O2-MIN': 14 } },
    { ad: 'Soğutma', saat: 12, rampa: true, degerler: { 'PAR-ETAP': 5, 'PAR-T-KOMPOST': 25, 'PAR-T-HAVA-MIN': 18, 'PAR-T-HAVA-MAX': 30, 'PAR-TAZE-MIN': 30, 'PAR-TAZE-MAX': 100 } },
  ] },
  { ad: 'Yetiştirme · üç flush', sinif: 'O', surum: 1, aciklama: 'Faz III kompostla: toprak örtü miseli, şoklama, üç flush ve aralarında sulama. Değerler örnektir; MAKOM ile teyit edilecek.', kaydeden: 'şablon', zaman: Date.now(), adimlar: [
    { ad: 'Toprak örtü miseli (case run)', saat: 8 * 24, rampa: false, degerler: { 'PAR-ETAP': 1, 'PAR-HAVA-T': 23, 'PAR-KOMPOST-T': 26, 'PAR-RH': 95, 'PAR-CO2': 5000, 'PAR-FAN-MIN': 30, 'PAR-TAZE-MIN': 5 } },
    { ad: 'Şoklama (pinning)', saat: 48, rampa: true, degerler: { 'PAR-ETAP': 2, 'PAR-HAVA-T': 18, 'PAR-KOMPOST-T': 22, 'PAR-RH': 92, 'PAR-CO2': 1200, 'PAR-FAN-MIN': 50, 'PAR-TAZE-MIN': 30 } },
    { ad: '1. flush', saat: 7 * 24, rampa: false, degerler: { 'PAR-ETAP': 3, 'PAR-HAVA-T': 17.5, 'PAR-RH': 88, 'PAR-CO2': 1000, 'PAR-FAN-MIN': 50, 'PAR-TAZE-MIN': 30 } },
    { ad: 'Sulama arası', saat: 3 * 24, rampa: false, degerler: { 'PAR-ETAP': 4, 'PAR-HAVA-T': 18, 'PAR-RH': 90, 'PAR-CO2': 1200 } },
    { ad: '2. flush', saat: 7 * 24, rampa: false, degerler: { 'PAR-ETAP': 3, 'PAR-HAVA-T': 17.5, 'PAR-RH': 88, 'PAR-CO2': 1000 } },
    { ad: 'Sulama arası', saat: 3 * 24, rampa: false, degerler: { 'PAR-ETAP': 4, 'PAR-HAVA-T': 18, 'PAR-RH': 90, 'PAR-CO2': 1200 } },
    { ad: '3. flush', saat: 6 * 24, rampa: false, degerler: { 'PAR-ETAP': 3, 'PAR-HAVA-T': 17.5, 'PAR-RH': 88, 'PAR-CO2': 1000 } },
    { ad: 'Boşaltma ve temizlik', saat: 0, rampa: false, degerler: { 'PAR-ETAP': 5 } },
  ] },
  { ad: 'Faz III · misel gelişimi (tünel)', sinif: 'R', surum: 1, aciklama: 'Tohumlanmış kompost tünelde; kompost 24–26 °C, 27 °C üstü alarm. Değerler MAKOM ile teyit edilecek.', kaydeden: 'şablon', zaman: Date.now(), adimlar: [
    { ad: 'Misel gelişimi', saat: 16 * 24, rampa: false, degerler: { 'PAR-ETAP': 6, 'PAR-T-KOMPOST': 25, 'PAR-T-HAVA-MIN': 18, 'PAR-T-HAVA-MAX': 24, 'PAR-TAZE-MIN': 5, 'PAR-TAZE-MAX': 30, 'PAR-FAN-HIZ': 50, 'PAR-O2-MIN': 14 } },
    { ad: 'Boşaltma', saat: 0, rampa: false, degerler: { 'PAR-ETAP': 0 } },
  ] },
  { ad: 'Soğuk depo', sinif: 'S', surum: 1, aciklama: 'Mantar depolama.', kaydeden: 'şablon', zaman: Date.now(), adimlar: [
    { ad: 'Depolama', saat: 0, rampa: false, degerler: { 'PAR-T': 2 } },
  ] },
] };
fs.writeFileSync(path.join(__dirname, 'receteler.ornek.json'), JSON.stringify(R, null, 1) + '\n');
console.log(`${R.receteler.length} örnek reçete → receteler.ornek.json`);
