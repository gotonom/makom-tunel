// Adres haritası: CSV dosyasını okur, doğrular ve Modbus okuma bloklarına böler.
// Servis ve sahte PLC aynı dosyayı kullanır; PLC ekibinin listesi gelince yalnızca CSV değişir.
'use strict';
const fs = require('fs');

const ALANLAR = { coil: 'coil', '0x': 'coil', co: 'coil', di: 'di', '1x': 'di', discreteinput: 'di',
  ir: 'ir', '3x': 'ir', inputregister: 'ir', hr: 'hr', '4x': 'hr', holdingregister: 'hr' };
const ALAN_ADI = { coil: 'Coil', di: 'Discrete Input', ir: 'Input Register', hr: 'Holding Register' };
const ONEK = { coil: 0, di: 1, ir: 3, hr: 4 };           // 40001 gibi beş haneli yazımın ilk hanesi
const TIPLER = ['bool', 'int16', 'uint16', 'uint32', 'int32'];
const BASLIK = ['kod', 'aciklama', 'alan', 'adres', 'tip', 'olcek', 'birim', 'yazma', 'min', 'max', 'geri_bildirim', 'kart_kanal'];

function sayi(s) { if (s == null || String(s).trim() === '') return null; const v = Number(String(s).trim().replace(',', '.')); return Number.isFinite(v) ? v : NaN; }

// CSV: ; ile ayrılmış (Türkçe Excel'in "CSV (noktalı virgülle ayrılmış)" kaydı); virgül veya sekme de olur. # ile başlayan satırlar yorum.
function oku(dosya, { tabani = 0 } = {}) {
  const metin = fs.readFileSync(dosya, 'utf8').replace(/^﻿/, '');
  const satirlar = metin.split(/\r?\n/);
  const hatalar = [], sinyaller = [];
  let baslik = null, ayrac = ';';
  satirlar.forEach((ham, i) => {
    const satir = ham.trim();
    if (!satir || satir.startsWith('#')) return;
    if (!baslik && !satir.includes(';') && satir.includes(',')) ayrac = ',';   // İngilizce Excel virgülle kaydeder
    if (!baslik && !satir.includes(';') && satir.includes('\t')) ayrac = '\t';
    const h = satir.split(ayrac).map(s => s.trim().replace(/^"(.*)"$/, '$1'));
    if (!baslik) { baslik = h.map(s => s.toLowerCase()); const eksik = ['kod', 'alan', 'adres', 'tip'].filter(k => !baslik.includes(k)); if (eksik.length) hatalar.push(`Başlık satırında ${eksik.join(', ')} sütunu yok`); return; }
    const r = {}; baslik.forEach((k, j) => { r[k] = h[j] ?? ''; });
    const n = i + 1, kod = r.kod;
    if (!kod) return;
    const alan = ALANLAR[(r.alan || '').toLowerCase().replace(/[\s_-]/g, '')];
    if (!alan) { hatalar.push(`Satır ${n} (${kod}): alan "${r.alan}" tanınmadı (Coil, DI, IR, HR)`); return; }
    const tip = (r.tip || (alan === 'coil' || alan === 'di' ? 'bool' : 'int16')).toLowerCase();
    if (!TIPLER.includes(tip)) { hatalar.push(`Satır ${n} (${kod}): tip "${r.tip}" tanınmadı (${TIPLER.join(', ')})`); return; }
    if ((alan === 'coil' || alan === 'di') !== (tip === 'bool')) { hatalar.push(`Satır ${n} (${kod}): ${ALAN_ADI[alan]} alanı ile ${tip} tipi uyuşmuyor`); return; }
    let adres = sayi(r.adres);
    if (adres == null || Number.isNaN(adres) || adres < 0 || !Number.isInteger(adres)) { hatalar.push(`Satır ${n} (${kod}): adres "${r.adres}" geçersiz`); return; }
    // 30101 / 40001 yazımı: ilk hane alanı söyler, geri kalanı 1 tabanlı adrestir
    let protokol;
    if (adres >= 10001 && adres <= 49999 && Math.floor(adres / 10000) === ONEK[alan]) protokol = adres % 10000 - 1;
    else protokol = adres - tabani;
    if (protokol < 0 || protokol > 65535) { hatalar.push(`Satır ${n} (${kod}): adres ${adres}, ${tabani} tabanlı sayılınca aralık dışında`); return; }
    const olcek = sayi(r.olcek) ?? 1;
    if (Number.isNaN(olcek) || olcek === 0) { hatalar.push(`Satır ${n} (${kod}): ölçek "${r.olcek}" geçersiz`); return; }
    const yazma = (r.yazma || '').toLowerCase();
    if (yazma && !['evet', 'servis'].includes(yazma)) { hatalar.push(`Satır ${n} (${kod}): yazma sütunu boş, "evet" veya "servis" olmalı`); return; }
    if (yazma && (alan === 'ir' || alan === 'di')) { hatalar.push(`Satır ${n} (${kod}): ${ALAN_ADI[alan]} PLC'den okunur, yazılamaz`); return; }
    sinyaller.push({ kod, aciklama: r.aciklama || '', alan, adres, protokol, tip, olcek, birim: r.birim || '',
      yazma: yazma || '', min: sayi(r.min), max: sayi(r.max), geri: r.geri_bildirim || '', kart: r.kart_kanal || '',
      uzunluk: tip === 'uint32' || tip === 'int32' ? 2 : 1, satir: n });
  });
  // aynı kod veya çakışan adres
  const kodlar = new Map(), dolu = new Map();
  for (const s of sinyaller) {
    if (kodlar.has(s.kod)) hatalar.push(`Satır ${s.satir}: ${s.kod} kodu satır ${kodlar.get(s.kod)} ile aynı`);
    kodlar.set(s.kod, s.satir);
    for (let k = 0; k < s.uzunluk; k++) {
      const a = `${s.alan}:${s.protokol + k}`;
      if (dolu.has(a)) hatalar.push(`Satır ${s.satir} (${s.kod}): ${ALAN_ADI[s.alan]} ${s.adres} adresi ${dolu.get(a)} ile çakışıyor`);
      else dolu.set(a, s.kod);
    }
  }
  for (const s of sinyaller) if (s.geri && !kodlar.has(s.geri)) hatalar.push(`Satır ${s.satir} (${s.kod}): geri bildirim kodu ${s.geri} haritada yok`);
  return { sinyaller, hatalar };
}

// Yakın adresleri tek istekte okur (register: en çok 120, bit: en çok 1000; aradaki boşluk en çok 60).
function bloklar(sinyaller, { bosluk = 60 } = {}) {
  const sonuc = [];
  for (const alan of ['coil', 'di', 'ir', 'hr']) {
    const azami = alan === 'ir' || alan === 'hr' ? 120 : 1000;
    const liste = sinyaller.filter(s => s.alan === alan).sort((a, b) => a.protokol - b.protokol);
    let b = null;
    for (const s of liste) {
      const son = s.protokol + s.uzunluk;
      if (b && s.protokol - b.bitis <= bosluk && son - b.baslangic <= azami) { b.bitis = Math.max(b.bitis, son); b.sinyaller.push(s); }
      else { b = { alan, baslangic: s.protokol, bitis: son, sinyaller: [s] }; sonuc.push(b); }
    }
  }
  return sonuc;
}

// Bir bloğu boşluksuz parçalara ayırır; PLC boşluklu okumayı reddederse bunlar tek tek okunur.
function parcala(blok) {
  const p = []; let c = null;
  for (const s of blok.sinyaller) {
    const son = s.protokol + s.uzunluk;
    if (c && s.protokol <= c.bitis && son - c.baslangic <= 120) { c.bitis = Math.max(c.bitis, son); c.sinyaller.push(s); }
    else { c = { alan: blok.alan, baslangic: s.protokol, bitis: son, sinyaller: [s] }; p.push(c); }
  }
  return p;
}

// Ham register(ler)den mühendislik değeri; geçersiz (0x8000) ise null.
function coz(s, kelimeler, { yuksekOnce = true } = {}) {
  if (s.tip === 'bool') return { ham: kelimeler[0] ? 1 : 0, deger: kelimeler[0] ? 1 : 0, gecerli: true };
  if (s.uzunluk === 2) {
    const [a, b] = yuksekOnce ? kelimeler : [kelimeler[1], kelimeler[0]];
    let ham = (a * 65536 + b) >>> 0;
    if (s.tip === 'int32') ham = ham | 0;
    return { ham, deger: yuvarla(ham * s.olcek), gecerli: true };
  }
  const w = kelimeler[0] & 0xffff;
  if (s.tip === 'int16') {
    if (w === 0x8000) return { ham: -32768, deger: null, gecerli: false };
    const ham = (w << 16) >> 16;
    return { ham, deger: yuvarla(ham * s.olcek), gecerli: true };
  }
  return { ham: w, deger: yuvarla(w * s.olcek), gecerli: true };
}
// Mühendislik değerinden yazılacak register
function kodla(s, deger) {
  if (s.tip === 'bool') return deger ? 1 : 0;
  const ham = Math.round(deger / s.olcek);
  if (s.tip === 'int16' && (ham < -32767 || ham > 32767)) throw new Error(`${s.kod}: ${deger} int16 aralığına sığmıyor`);
  if (s.tip === 'uint16' && (ham < 0 || ham > 65535)) throw new Error(`${s.kod}: ${deger} uint16 aralığına sığmıyor`);
  return ham & 0xffff;
}
function yuvarla(v) { return Math.round(v * 1000) / 1000; }

module.exports = { oku, bloklar, parcala, coz, kodla, ALAN_ADI, BASLIK };
