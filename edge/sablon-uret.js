// Arayüz dokümanının 7. bölümündeki şablonlardan adres-haritasi.csv üretir.
// PLC ekibinin listesi gelince bu dosya değil, doğrudan CSV düzenlenir.
// Çalıştırma: node sablon-uret.js  (var olan CSV'nin üzerine yazar)
'use strict';
const fs = require('fs');
const path = require('path');
const { BASLIK } = require('./harita');

// [kod eki, açıklama, alan, ofset, tip, ölçek, birim, yazma, min, max, geri bildirim eki]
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
];
const ODA = [
  ['IN-STAT', 'Durum ve kalite bitleri (yeni)', 'IR', 0, 'uint16', 1, 'bit'],
  ...[1, 2, 3, 4, 5, 6].map(k => [`IN-T${k}`, `Sıcaklık, prob ${k} (PT100)`, 'IR', k, 'int16', 0.1, '°C']),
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
];
const DEPO = [
  ['IN-STAT', 'Durum ve kalite bitleri (yeni)', 'IR', 0, 'uint16', 1, 'bit'],
  ['IN-T1', 'Depo sıcaklığı (PT100)', 'IR', 1, 'int16', 0.1, '°C'],
  ['IN-RH1', 'Bağıl nem', 'IR', 2, 'int16', 0.1, '%'],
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
  '# Ölçek: mühendislik değeri = ham × ölçek (°C × 10 → 0,1; m³/h ÷ 10 → 10). Yazma: boş = salt okunur, evet = panelden yazılabilir, servis = yalnızca servis yazar.',
  '# Bu dosya kaydedilince çalışan servis haritayı kendiliğinden yeniden yükler.',
  BASLIK.join(';'),
];
for (const [u, taban, sablon] of UNITELER) {
  for (const [ek, aciklama, alan, ofset, tip, olcek, birim, yazma = '', min = '', max = '', geri = ''] of sablon) {
    satirlar.push([`${u}-${ek}`, aciklama, alan, taban + ofset, tip, String(olcek).replace('.', ','), birim, yazma, min, max, geri ? `${u}-${geri}` : '', ''].join(';'));
  }
}
const hedef = path.join(__dirname, 'adres-haritasi.csv');
fs.writeFileSync(hedef, satirlar.join('\n') + '\n');
console.log(`${satirlar.length - 5} sinyal → ${hedef}`);
