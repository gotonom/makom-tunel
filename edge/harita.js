// Adres haritası: CSV dosyasını (veya Excel'den kopyalanan tabloyu) okur, doğrular ve Modbus okuma bloklarına böler.
// Servis ve sahte PLC aynı dosyayı kullanır; PLC ekibinin listesi gelince yalnızca CSV değişir.
//
// PLC ekibinin listesi farklı başlıklarla gelebilir (Address, Data Type, Description, Tag…): başlık eş anlamlıları tanınır.
// Tipler: bool, int16 (INT), uint16 (UINT/WORD), int32 (DINT), uint32 (UDINT/DWORD), float32 (REAL).
// Adres: 101, 40001 / 30101 (ilk hane alanı söyler), 400001 (6 haneli), 40010.3 veya 110.3 (register içindeki bit, salt okunur).
'use strict';
const fs = require('fs');

const ALANLAR = { coil: 'coil', '0x': 'coil', co: 'coil', coils: 'coil', di: 'di', '1x': 'di', discreteinput: 'di', discreteinputs: 'di',
  ir: 'ir', '3x': 'ir', inputregister: 'ir', inputregisters: 'ir', hr: 'hr', '4x': 'hr', holdingregister: 'hr', holdingregisters: 'hr', holding: 'hr' };
const ALAN_ADI = { coil: 'Coil', di: 'Discrete Input', ir: 'Input Register', hr: 'Holding Register' };
const ONEK = { 0: 'coil', 1: 'di', 3: 'ir', 4: 'hr' };
const TIP_ES = { bool: 'bool', bit: 'bool', boolean: 'bool', int16: 'int16', int: 'int16', short: 'int16', sint16: 'int16',
  uint16: 'uint16', uint: 'uint16', word: 'uint16', ushort: 'uint16', int32: 'int32', dint: 'int32', long: 'int32',
  uint32: 'uint32', udint: 'uint32', dword: 'uint32', ulong: 'uint32', float32: 'float32', float: 'float32', real: 'float32' };
const TIPLER = ['bool', 'int16', 'uint16', 'int32', 'uint32', 'float32'];
const BASLIK = ['kod', 'aciklama', 'alan', 'adres', 'tip', 'olcek', 'ofset', 'birim', 'yazma', 'min', 'max', 'geri_bildirim', 'adim', 'grup', 'plc', 'kart_kanal', 'secenekler', 'plc_tanim', 'plc_kayit', 'plc_erisim'];
// Başlık eş anlamlıları (küçük harf, boşluk/alt çizgi/tire atılmış hâliyle karşılaştırılır)
const ES_AD = {
  kod: ['kod', 'tag', 'tagname', 'etiket', 'name', 'isim', 'ad', 'sinyal', 'signal', 'degisken', 'değişken'],
  aciklama: ['aciklama', 'açıklama', 'description', 'desc', 'comment', 'yorum', 'not'],
  alan: ['alan', 'area', 'registertype', 'fc', 'function', 'fonksiyon', 'bolge', 'bölge'],
  adres: ['adres', 'address', 'register', 'reg', 'modbusaddress', 'modbusadres'],
  tip: ['tip', 'type', 'datatype', 'veritipi', 'dtype'],
  olcek: ['olcek', 'ölçek', 'scale', 'scaling', 'carpan', 'çarpan', 'multiplier', 'gain', 'katsayi', 'katsayı', 'factor', 'faktor', 'faktör', 'resolution', 'cozunurluk', 'çözünürlük'],
  ofset: ['ofset', 'offset'],
  birim: ['birim', 'unit', 'units', 'eu', 'engunit', 'engineeringunit'],
  yazma: ['yazma', 'write', 'rw', 'access', 'erisim', 'erişim', 'readwrite'],
  min: ['min', 'minimum', 'altsinir', 'altsınır'],
  max: ['max', 'maximum', 'ustsinir', 'üstsınır'],
  geri_bildirim: ['geribildirim', 'geri', 'feedback', 'readback'],
  grup: ['grup', 'group', 'kategori', 'category'],
  plc: ['plc', 'device', 'cihaz', 'station', 'istasyon'],
  kart_kanal: ['kartkanal', 'kart', 'kanal', 'io', 'iokanal', 'card'],
  adim: ['adim', 'adım', 'maxadim', 'maxstep', 'step'],
  secenekler: ['secenekler', 'seçenekler', 'secenek', 'seçenek', 'izinlidegerler', 'izinlideğerler', 'enum', 'values'],
  // PLC ekibinin kendi listesindeki yazım (yalnız gösterim; okuma ve yazmayı etkilemez)
  plc_tanim: ['plctanim', 'plctanım', 'makomtanim'], plc_kayit: ['plckayit', 'plckayıt', 'makomregister'], plc_erisim: ['plcerisim', 'plcerişim', 'makomokuyaz'],
};
const ES = new Map();
for (const [k, l] of Object.entries(ES_AD)) for (const a of l) ES.set(a, k);
// "Scale (x0.1)", "Address (dec)" gibi ekli başlıklar: tam eşleşme yoksa başı tutan en uzun eş anlamlı
function baslikBul(x) {
  const z = sade(x); if (ES.has(z)) return ES.get(z);
  let en = null; for (const [a, k] of ES) if (a.length >= 4 && z.startsWith(a) && (!en || a.length > en[0].length)) en = [a, k];
  return en ? en[1] : z;
}
const sade = s => String(s).toLocaleLowerCase('tr').replace(/ı/g, 'i').replace(/[\s_\-./()]/g, '');
for (const [k, v] of [...ES]) ES.set(sade(k), v);

function sayi(s) { if (s == null || String(s).trim() === '') return null; const v = Number(String(s).trim().replace(/\s/g, '').replace(',', '.')); return Number.isFinite(v) ? v : NaN; }

// Tırnak içindeki ayracı bozmayan satır bölücü ("Sıcaklık; prob 1" gibi açıklamalar için)
function bol(satir, ayrac) {
  const h = []; let c = '', tirnak = false;
  for (let i = 0; i < satir.length; i++) {
    const ch = satir[i];
    if (tirnak) { if (ch === '"') { if (satir[i + 1] === '"') { c += '"'; i++; } else tirnak = false; } else c += ch; }
    else if (ch === '"' && c.trim() === '') tirnak = true;
    else if (ch === ayrac) { h.push(c.trim()); c = ''; }
    else c += ch;
  }
  h.push(c.trim());
  return h;
}

// Erişim sütunu: boş/R/okuma = salt okunur, evet/RW/W = panelden yazılabilir, servis = yalnız servis yazar
function yazmaCoz(v) {
  const x = sade(v || '');
  if (!x || ['hayir', 'r', 'ro', 'read', 'readonly', 'okuma', 'oku', '0', 'no'].includes(x)) return '';
  if (['evet', 'rw', 'w', 'readwrite', 'write', 'yaz', 'yazma', 'okumayazma', '1', 'yes', 'e'].includes(x)) return 'evet';
  if (x === 'servis') return 'servis';
  return null;
}

function okuMetin(metin, { tabani = 0 } = {}) {
  metin = String(metin).replace(/^﻿/, '');
  const satirlar = metin.split(/\r?\n/);
  const hatalar = [], uyarilar = [], sinyaller = [];
  let baslik = null, ayrac = ';', ilkSatir = false, ayracSifirla = false, olcekYok = false;
  const atlanan = [];
  satirlar.forEach((ham, i) => {
    const satir = ham.replace(/\s+$/, '');
    if (!satir.trim() || satir.trim().startsWith('#')) return;
    if (!baslik) {
      // ayraç: başlık satırında en çok geçen
      const say = c => satir.split(c).length - 1;
      ayrac = [';', '\t', ','].sort((a, b) => say(b) - say(a))[0];
    }
    const h = bol(satir, ayrac);
    if (!baslik) {
      const aday = h.map(baslikBul);
      // başlığın üstündeki başlık/açıklama satırları atlanır (dışa aktarımlarda olur); ilk 10 satırda kod ve adres arayan satır başlıktır
      if (!(aday.includes('kod') && aday.includes('adres')) && i < 10 && !ilkSatir) { atlanan.push(satir.slice(0, 60)); ayracSifirla = true; return; }
      ilkSatir = true;
      baslik = aday;
      const eksik = ['kod', 'adres'].filter(k => !baslik.includes(k));
      if (eksik.length) hatalar.push(`Başlık satırında ${eksik.join(', ')} sütunu yok (bulunan: ${h.join(', ')})`);
      if (atlanan.length) uyarilar.push(`Başlıktan önceki ${atlanan.length} satır atlandı: ${atlanan.join(' | ')}`);
      if (!baslik.includes('olcek')) olcekYok = true;
      const tanimsiz = h.filter((x, j) => x && !BASLIK.includes(baslik[j]));
      if (tanimsiz.length) uyarilar.push(`Tanınmayan sütunlar yok sayıldı: ${tanimsiz.join(', ')}`);
      return;
    }
    const r = {}; baslik.forEach((k, j) => { if (r[k] == null || r[k] === '') r[k] = h[j] ?? ''; });
    const n = i + 1, hamKod = (r.kod || '').trim();
    if (!hamKod) return;
    // "B1 Sıcaklık" gibi adlar: boşluk → -, Türkçe harf → Latin (kodlar adreste, desenlerde ve dosya adlarında kullanılır)
    const kod = hamKod.replace(/[çÇğĞıİöÖşŞüÜ]/g, c => ({ ç: 'c', Ç: 'C', ğ: 'g', Ğ: 'G', ı: 'i', İ: 'I', ö: 'o', Ö: 'O', ş: 's', Ş: 'S', ü: 'u', Ü: 'U' })[c]).replace(/\s+/g, '-');
    if (kod !== hamKod && /^[A-Za-z0-9_.\-]{1,60}$/.test(kod)) uyarilar.push(`Satır ${n}: "${hamKod}" kodu "${kod}" olarak kullanıldı`);
    if (!/^[A-Za-z0-9_.\-]{1,60}$/.test(kod)) { hatalar.push(`Satır ${n}: kod "${kod}" yalnız harf, rakam, - _ . içerebilir`); return; }

    // adres: 101 / 40001 / 400001 / 110.3 / 40010.3
    let adresHam = String(r.adres || '').trim().replace(/\s/g, '');
    if (/^\d{1,3},\d{3}$/.test(adresHam)) { uyarilar.push(`Satır ${n} (${kod}): adres "${adresHam}" binlik ayraçlı okundu: ${adresHam.replace(',', '')}`); adresHam = adresHam.replace(',', ''); }
    let bit = null;
    const bm = adresHam.match(/^(\d+)[.:/](\d{1,2})$/);
    if (bm) { adresHam = bm[1]; bit = +bm[2]; if (bit > 15) { hatalar.push(`Satır ${n} (${kod}): bit ${bit} 0–15 arasında olmalı`); return; } }
    const alanSade = sade(r.alan || '').replace(/^fc0?/, 'fc');
    let alan = r.alan ? (ALANLAR[alanSade] || ALANLAR[alanSade.replace(/[0134]x$/, '')] || { fc1: 'coil', fc2: 'di', fc3: 'hr', fc4: 'ir', 1: 'coil', 2: 'di', 3: 'hr', 4: 'ir', fc5: 'coil', fc6: 'hr', fc15: 'coil', fc16: 'hr' }[alanSade]) : null;
    if (r.alan && !alan) { hatalar.push(`Satır ${n} (${kod}): alan "${r.alan}" tanınmadı (Coil, DI, IR, HR)`); return; }
    // Diğer yazımlar: 0x1064 / 1064H (onaltılık), %MW100 %IW5 %M10 %I3 (Schneider), D100 M5 X3 Y2 (Delta DVP)
    let dogrudan = null;
    const hx = adresHam.match(/^0x([0-9a-f]+)$/i) || adresHam.match(/^([0-9a-f]+)h$/i);
    const sc = adresHam.match(/^%(MW|IW|M|I|Q|QW)(\d+)$/i);
    const dl = !sc && adresHam.match(/^([DMXY])(\d+)$/i);
    if (hx) dogrudan = { prot: parseInt(hx[1], 16) };
    else if (sc) { const t = sc[1].toUpperCase(); dogrudan = { prot: +sc[2], alan: { MW: 'hr', IW: 'ir', M: 'coil', I: 'di', Q: 'coil', QW: 'hr' }[t] }; }
    else if (dl) { const t = dl[1].toUpperCase(), d = +dl[2]; dogrudan = { prot: { D: 4096, M: 2048, X: 1024, Y: 1280 }[t] + (t === 'X' || t === 'Y' ? parseInt(dl[2], 8) : d), alan: { D: 'hr', M: 'coil', X: 'di', Y: 'coil' }[t] }; uyarilar.push(`Satır ${n} (${kod}): ${adresHam} Delta DVP yazımı olarak çevrildi (D0 = 4096, M0 = 2048); PLC modeline göre teyit edin`); }
    if (dogrudan) {
      if (dogrudan.alan && alan && dogrudan.alan !== alan && !(dogrudan.alan === 'coil' && alan === 'coil')) { hatalar.push(`Satır ${n} (${kod}): adres ${adresHam} ${ALAN_ADI[dogrudan.alan]} gösteriyor ama alan ${ALAN_ADI[alan]}`); return; }
      alan = alan || dogrudan.alan;
      if (!alan) { hatalar.push(`Satır ${n} (${kod}): alan sütunu boş; Coil, DI, IR veya HR yazın`); return; }
      adresHam = String(dogrudan.prot + tabani);
    }
    if (!/^\d+$/.test(adresHam)) { hatalar.push(`Satır ${n} (${kod}): adres "${r.adres}" geçersiz`); return; }
    const adres = +adresHam;
    let protokol;
    const bolen = adresHam.length === 5 ? 10000 : adresHam.length === 6 ? 100000 : 0;
    const onekAlan = bolen && !dogrudan ? ONEK[Math.floor(adres / bolen)] : null;
    // 3xxxx / 4xxxx yazımı ile farklı alan çelişkidir; 0xxxx / 1xxxx ise çoğu zaman düz protokol adresidir (12000 gibi)
    if ((onekAlan === 'ir' || onekAlan === 'hr') && adres % bolen > 0 && alan && onekAlan !== alan) {
      hatalar.push(`Satır ${n} (${kod}): adres ${adresHam} ${ALAN_ADI[onekAlan]} yazımı gibi ama alan ${ALAN_ADI[alan]}; alanı düzeltin ya da adresi protokol adresi olarak yazın`); return;
    }
    if (onekAlan && adres % bolen > 0 && (!alan || onekAlan === alan)) {
      alan = onekAlan;
      protokol = adres % bolen - 1;
    } else {
      if (!alan) { hatalar.push(`Satır ${n} (${kod}): alan sütunu boş ve adres (${adresHam}) alanı söylemiyor; Coil, DI, IR veya HR yazın`); return; }
      protokol = adres - tabani;
    }
    if (protokol < 0 || protokol > 65535) { hatalar.push(`Satır ${n} (${kod}): adres ${adres}, ${tabani} tabanlı sayılınca aralık dışında`); return; }

    const tipHam = sade(r.tip || '');
    let tip = tipHam ? TIP_ES[tipHam] : (alan === 'coil' || alan === 'di' || bit != null ? 'bool' : 'int16');
    if (!tip) { hatalar.push(`Satır ${n} (${kod}): tip "${r.tip}" tanınmadı (${TIPLER.join(', ')}, INT, DINT, REAL…)`); return; }
    if (bit != null) {
      if (alan !== 'ir' && alan !== 'hr') { hatalar.push(`Satır ${n} (${kod}): bit adresi (.${bit}) yalnız register alanında olur`); return; }
      tip = 'bool';
    } else if ((alan === 'coil' || alan === 'di') !== (tip === 'bool')) { hatalar.push(`Satır ${n} (${kod}): ${ALAN_ADI[alan]} alanı ile ${tip} tipi uyuşmuyor`); return; }

    const olcek = sayi(r.olcek) ?? 1, ofset = sayi(r.ofset) ?? 0;
    if (Number.isNaN(olcek) || olcek === 0) { hatalar.push(`Satır ${n} (${kod}): ölçek "${r.olcek}" geçersiz`); return; }
    if (Number.isNaN(ofset)) { hatalar.push(`Satır ${n} (${kod}): ofset "${r.ofset}" geçersiz`); return; }
    const yazma = yazmaCoz(r.yazma);
    if (yazma == null) { hatalar.push(`Satır ${n} (${kod}): yazma sütunu "${r.yazma}" anlaşılmadı (boş, evet veya servis)`); return; }
    if (yazma && (alan === 'ir' || alan === 'di')) { hatalar.push(`Satır ${n} (${kod}): ${ALAN_ADI[alan]} PLC'den okunur, yazılamaz`); return; }
    if (yazma && bit != null) { hatalar.push(`Satır ${n} (${kod}): register içindeki bit yazılmaz (diğer bitleri bozabilir); PLC ekibinden ayrı coil veya register isteyin`); return; }
    for (const [ad, v] of [['min', r.min], ['max', r.max]]) if (/^-?\d{1,3}\.\d{3}$/.test(String(v || '').trim())) uyarilar.push(`Satır ${n} (${kod}): ${ad} "${v}" binlik ayraçlı mı (${String(v).replace('.', '')}) yoksa ondalık mı (${v})? ${sayi(v)} olarak okundu`);
    if (tip === 'uint16' && /°C/.test(r.birim || '')) uyarilar.push(`Satır ${n} (${kod}): °C değeri uint16 (WORD); eksi sıcaklık 6500 gibi görünür, PLC'de INT ise tipi int16 yapın`);
    if (ofset && Math.abs(ofset) >= 1000 && Number.isInteger(ofset)) uyarilar.push(`Satır ${n} (${kod}): ofset ${ofset} register ofseti gibi duruyor; bu sütun mühendislik değerine eklenir (değer = ham × ölçek + ofset)`);
    const min = sayi(r.min), max = sayi(r.max), adim = sayi(r.adim);
    if (Number.isNaN(min) || Number.isNaN(max)) { hatalar.push(`Satır ${n} (${kod}): min/max sayı olmalı`); return; }
    if (Number.isNaN(adim) || (adim != null && adim <= 0)) { hatalar.push(`Satır ${n} (${kod}): adım (bir yazmada en çok değişim) pozitif sayı olmalı`); return; }
    if (min != null && max != null && min > max) { hatalar.push(`Satır ${n} (${kod}): min (${min}) max'tan (${max}) büyük`); return; }
    // Seçenekler: "2=Çalıştır|6=Durdur" → register yalnız bu değerleri taşır (kodlu komut/durum); yazılabilirse yalnız bunlar yazılır
    let secenek = null;
    if (String(r.secenekler || '').trim()) {
      secenek = String(r.secenekler).split('|').map(p => { const m = p.trim().match(/^(-?\d+)\s*(?:=\s*(.+))?$/); return m ? { v: +m[1], ad: (m[2] || m[1]).trim() } : null; });
      if (secenek.includes(null) || !secenek.length) { hatalar.push(`Satır ${n} (${kod}): seçenekler "${r.secenekler}" anlaşılmadı (ör. 2=Çalıştır|6=Durdur)`); return; }
      if (new Set(secenek.map(o => o.v)).size !== secenek.length) { hatalar.push(`Satır ${n} (${kod}): seçeneklerde aynı değer iki kez var`); return; }
      if (tip === 'bool' || tip === 'float32') { hatalar.push(`Satır ${n} (${kod}): seçenekler yalnız tam sayı register'da olur (tip ${tip})`); return; }
      if (olcek !== 1 || ofset !== 0) { hatalar.push(`Satır ${n} (${kod}): seçenekli register'da ölçek 1 ve ofset boş olmalı (değerler ham kodlardır)`); return; }
      if (min != null || max != null || adim != null) { hatalar.push(`Satır ${n} (${kod}): seçenekli register'da min, max ve adım boş bırakılır; izinli değerler seçeneklerdir`); return; }
    }
    if (yazma === 'evet' && tip !== 'bool' && !secenek && (min == null || max == null)) { hatalar.push(`Satır ${n} (${kod}): yazılabilir sinyalde min ve max zorunlu (PLC'ye aralık dışı değer gitmesin)`); return; }
    sinyaller.push({ kod, aciklama: r.aciklama || '', alan, adres: bit != null ? `${adres}.${bit}` : adres, protokol, bit, tip, olcek, ofset,
      birim: r.birim || '', yazma, min, max, adim, secenek, secenekler: secenek ? secenek.map(o => `${o.v}=${o.ad}`).join('|') : '', geri: r.geri_bildirim || '', grup: r.grup || '', plc: r.plc || '', kart: r.kart_kanal || '',
      mtanim: r.plc_tanim || '', mkayit: r.plc_kayit || '', merisim: r.plc_erisim || '',
      uzunluk: ['uint32', 'int32', 'float32'].includes(tip) ? 2 : 1, satir: n });
  });
  // aynı kod veya çakışan adres (register içindeki bitler o register'ın tamamıyla çakışabilir; ikisi de okunur)
  const kodlar = new Map(), dolu = new Map(), atla = new Set();
  for (const s of sinyaller) {
    if (kodlar.has(s.kod)) { hatalar.push(`Satır ${s.satir}: ${s.kod} kodu satır ${kodlar.get(s.kod)} ile aynı; ikincisi atlandı`); atla.add(s); continue; }
    kodlar.set(s.kod, s.satir);
    for (let k = 0; k < s.uzunluk; k++) {
      const a = `${s.plc}|${s.alan}:${s.protokol + k}${s.bit != null ? '.' + s.bit : ''}`;
      if (dolu.has(a)) { hatalar.push(`Satır ${s.satir} (${s.kod}): ${ALAN_ADI[s.alan]} ${s.adres} adresi ${dolu.get(a)} ile çakışıyor; bu satır atlandı`); atla.add(s); break; }
      dolu.set(a, s.kod);
    }
  }
  for (const s of sinyaller) if (s.geri && !kodlar.has(s.geri)) { hatalar.push(`Satır ${s.satir} (${s.kod}): geri bildirim kodu ${s.geri} haritada yok; yazılan register geri okunacak`); s.geri = ''; }
  if (olcekYok && sinyaller.some(s => s.tip !== 'bool' && (s.yazma || /°C/.test(s.birim)))) hatalar.push('Ölçek sütunu bulunamadı: bütün değerler ×1 okunur (°C×10 gelen sıcaklık 10 kat görünür, yazılan hedef 10 kat küçük gider). "olcek" sütunu ekleyin');
  for (const s of sinyaller) if (s.uzunluk === 2 && s.protokol % 2 === 1) uyarilar.push(`Satır ${s.satir} (${s.kod}): 32 bit değer tek adreste (${s.adres}) başlıyor; çoğu PLC çift adreste başlatır, adresi PLC ekibiyle teyit edin`);
  return { sinyaller: sinyaller.filter(s => !atla.has(s)), hatalar, uyarilar };
}

function oku(dosya, opt) { return okuMetin(fs.readFileSync(dosya, 'utf8'), opt); }

// Yakın adresleri tek istekte okur (register: en çok 120, bit: en çok 1000; aradaki boşluk en çok 60).
function bloklar(sinyaller, { bosluk = 60, azamiRegister = 120 } = {}) {
  const sonuc = [];
  for (const alan of ['coil', 'di', 'ir', 'hr']) {
    const azami = alan === 'ir' || alan === 'hr' ? azamiRegister : 1000;
    const liste = sinyaller.filter(s => s.alan === alan).sort((a, b) => a.protokol - b.protokol);
    let b = null;
    for (const s of liste) {
      const son = s.protokol + s.uzunluk;
      if (b && s.protokol - b.bitis <= bosluk && Math.max(b.bitis, son) - b.baslangic <= azami) { b.bitis = Math.max(b.bitis, son); b.sinyaller.push(s); }
      else { b = { alan, baslangic: s.protokol, bitis: son, sinyaller: [s], azami }; sonuc.push(b); }
    }
  }
  return sonuc;
}

// Bir bloğu boşluksuz parçalara ayırır; PLC boşluklu okumayı reddederse bunlar tek tek okunur.
function parcala(blok) {
  const p = []; let c = null;
  for (const s of blok.sinyaller) {
    const son = s.protokol + s.uzunluk;
    if (c && s.protokol <= c.bitis && Math.max(c.bitis, son) - c.baslangic <= (blok.azami || 120)) { c.bitis = Math.max(c.bitis, son); c.sinyaller.push(s); }
    else { c = { alan: blok.alan, baslangic: s.protokol, bitis: son, sinyaller: [s] }; p.push(c); }
  }
  return p;
}

const tampon = Buffer.alloc(4);
// Kelime sırası: ABCD (yüksek kelime önce, Big-endian), CDAB (düşük kelime önce, Modicon), BADC / DCBA (bayt çevrik)
const SIRALAR = ['ABCD', 'CDAB', 'BADC', 'DCBA'];
const cevir = w => ((w & 0xff) << 8) | ((w >> 8) & 0xff);
function sira(o) { const x = (o && (o.sira || o.kelime_sirasi)) || 'ABCD'; return x === 'yuksek-once' ? 'ABCD' : x === 'dusuk-once' ? 'CDAB' : SIRALAR.includes(x) ? x : 'ABCD'; }
function hiLo(kel, sr) { // okunan iki kelimeden [yüksek, düşük]
  let [a, b] = sr === 'CDAB' || sr === 'DCBA' ? [kel[1], kel[0]] : [kel[0], kel[1]];
  if (sr === 'BADC' || sr === 'DCBA') { a = cevir(a); b = cevir(b); }
  return [a & 0xffff, b & 0xffff];
}
function yerlestir(hi, lo, sr) { // [yüksek, düşük] → PLC'ye yazılacak iki kelime
  if (sr === 'BADC' || sr === 'DCBA') { hi = cevir(hi); lo = cevir(lo); }
  return sr === 'CDAB' || sr === 'DCBA' ? [lo, hi] : [hi, lo];
}
// Ham register(ler)den mühendislik değeri; geçersiz (int16'da 0x8000, float'ta NaN) ise null.
function coz(s, kelimeler, opt = {}) {
  if (s.bit != null) { const b = opt.bitSirasi === 'siemens' ? (s.bit + 8) % 16 : s.bit; const v = (kelimeler[0] >> b) & 1; return { ham: v, deger: v, gecerli: true }; }
  if (s.tip === 'bool') return { ham: kelimeler[0] ? 1 : 0, deger: kelimeler[0] ? 1 : 0, gecerli: true };
  const ol = v => yuvarla(v * s.olcek + (s.ofset || 0));
  if (s.uzunluk === 2) {
    const [a, b] = hiLo(kelimeler, sira(opt));
    if (s.tip === 'float32') {
      tampon.writeUInt16BE(a & 0xffff, 0); tampon.writeUInt16BE(b & 0xffff, 2);
      const f = tampon.readFloatBE(0);
      if (!Number.isFinite(f)) return { ham: null, deger: null, gecerli: false };
      return { ham: yuvarla(f), deger: ol(f), gecerli: true };
    }
    let ham = (a * 65536 + b) >>> 0;
    if (s.tip === 'int32') ham = ham | 0;
    return { ham, deger: ol(ham), gecerli: true };
  }
  const w = kelimeler[0] & 0xffff;
  if (s.tip === 'int16') {
    if (w === 0x8000) return { ham: -32768, deger: null, gecerli: false };
    // MAKOM PLC'si bağlı olmayan / kopuk prob için 0x8001 (-32767) gönderir; 0x7FFF taşmadır. İkisi de ölçüm değildir.
    if (w === 0x8001 || w === 0x7fff) return { ham: (w << 16) >> 16, deger: null, gecerli: false };
    const ham = (w << 16) >> 16;
    return { ham, deger: ol(ham), gecerli: true };
  }
  return { ham: w, deger: ol(w), gecerli: true };
}

// Mühendislik değerinden yazılacak register(lar). bool için [0|1].
function kelimeler(s, deger, opt = {}) {
  const sr = sira(opt);
  if (s.tip === 'bool') return [deger ? 1 : 0];
  const hamF = (deger - (s.ofset || 0)) / s.olcek;
  if (s.tip === 'float32') {
    tampon.writeFloatBE(hamF, 0);
    return yerlestir(tampon.readUInt16BE(0), tampon.readUInt16BE(2), sr);
  }
  const ham = Math.round(hamF);
  const sinir = { int16: [-32767, 32767], uint16: [0, 65535], int32: [-2147483648, 2147483647], uint32: [0, 4294967295] }[s.tip];
  if (ham < sinir[0] || ham > sinir[1]) throw new Error(`${s.kod}: ${deger} ${s.tip} aralığına sığmıyor`);
  if (s.uzunluk === 2) { const u = ham >>> 0; return yerlestir(u >>> 16, u & 0xffff, sr); }
  return [ham & 0xffff];
}
function kodla(s, deger) { return kelimeler(s, deger)[0]; }
function yuvarla(v) { return Math.round(v * 1000) / 1000; }

// İki harita arasındaki fark: panelde "12 yeni, 3 adres değişti" özeti için
const FARK_ALANLAR = ['alan', 'adres', 'tip', 'olcek', 'ofset', 'birim', 'yazma', 'min', 'max', 'adim', 'geri', 'grup', 'plc', 'aciklama', 'kart', 'secenekler'];
function fark(eski, yeni) {
  const e = new Map(eski.map(s => [s.kod, s])), y = new Map(yeni.map(s => [s.kod, s]));
  const eklenen = [], silinen = [], degisen = [];
  for (const [k, s] of y) {
    const o = e.get(k);
    if (!o) { eklenen.push(k); continue; }
    const ne = FARK_ALANLAR.filter(a => String(o[a] ?? '') !== String(s[a] ?? ''));
    if (ne.length) degisen.push({ kod: k, alanlar: ne.map(a => ({ alan: a, eski: o[a] ?? '', yeni: s[a] ?? '' })) });
  }
  for (const k of e.keys()) if (!y.has(k)) silinen.push(k);
  return { eklenen, silinen, degisen };
}

// Haritayı CSV olarak geri yazar (panelden indirme için)
function csv(sinyaller) {
  const q = v => { const x = v == null ? '' : String(v); return /[;"\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const sayiYaz = v => v == null || v === '' ? '' : String(v).replace('.', ',');
  const satir = s => [s.kod, s.aciklama, { coil: 'COIL', di: 'DI', ir: 'IR', hr: 'HR' }[s.alan], s.adres, s.tip, sayiYaz(s.olcek), s.ofset ? sayiYaz(s.ofset) : '',
    s.birim, s.yazma, sayiYaz(s.min), sayiYaz(s.max), s.geri, sayiYaz(s.adim), s.grup, s.plc, s.kart, s.secenekler || ''].map(q).join(';');
  return [BASLIK.join(';'), ...sinyaller.map(satir)].join('\n') + '\n';
}

// Yoklama: ham kelimeleri bütün tip ve sıralarla yorumlar (PLC ekibiyle adres/tip/sıra teyidi için)
function yorumla(kel) {
  const w = kel.map(x => x & 0xffff);
  const sonuc = { ham: w, hex: w.map(x => '0x' + x.toString(16).padStart(4, '0')), int16: w.map(x => (x << 16) >> 16), uint16: w };
  if (w.length >= 2) {
    sonuc.siralar = {};
    for (const sr of SIRALAR) {
      const [hi, lo] = hiLo(w, sr);
      tampon.writeUInt16BE(hi, 0); tampon.writeUInt16BE(lo, 2);
      sonuc.siralar[sr] = { uint32: tampon.readUInt32BE(0), int32: tampon.readInt32BE(0), float32: yuvarla(tampon.readFloatBE(0)) };
    }
  }
  return sonuc;
}

module.exports = { SIRALAR, yorumla, sira, oku, okuMetin, bloklar, parcala, coz, kodla, kelimeler, fark, csv, ALAN_ADI, BASLIK, TIPLER };
