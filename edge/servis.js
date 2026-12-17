// MAKOM endüstriyel bilgisayar servisi.
// PLC'yi Modbus TCP ile saniyede bir okur, değerleri panellere ve /sinyaller ekranına yayar.
// Varsayılan olarak hiçbir şey yazmaz (salt okunur). Yazma ayarlar.json "yazma": true veya YAZMA=acik ile açılır;
// o zaman her saniye watchdog sayacını (SYS-OUT-HB) artırır ve yalnızca haritada "evet" işaretli sinyallere yazar.
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const ModbusRTU = require('modbus-serial');
const H = require('./harita');

const DIZIN = __dirname;
const ayar = JSON.parse(fs.readFileSync(path.join(DIZIN, 'ayarlar.json'), 'utf8'));
const env = process.env;
if (env.PLC_HOST) ayar.plc.host = env.PLC_HOST;
if (env.PLC_PORT) ayar.plc.port = +env.PLC_PORT;
if (env.PLC_BIRIM) ayar.plc.birim_no = +env.PLC_BIRIM;
if (env.ADRES_TABANI) ayar.adres_tabani = +env.ADRES_TABANI;
if (env.HTTP_PORT) ayar.http_port = +env.HTTP_PORT;
if (env.HTTP_ADRES) ayar.http_adres = env.HTTP_ADRES;
if (env.YAZMA) ayar.yazma = env.YAZMA === 'acik';
if (env.HARITA) ayar.harita = env.HARITA;
const HARITA = path.resolve(DIZIN, ayar.harita);
const DOCS = path.join(DIZIN, '..', 'docs');
const KAYIT = path.join(DIZIN, 'kayit');
const yuksekOnce = ayar.kelime_sirasi !== 'dusuk-once';
// Gizli değerler git'e girmeyen ayarlar.yerel.json dosyasında ya da ortam değişkeninde durur.
let yerel = {};
try { yerel = JSON.parse(fs.readFileSync(path.join(DIZIN, 'ayarlar.yerel.json'), 'utf8')); } catch (e) { /* dosya yoksa bulut bağlantısı kapalı */ }
const BULUT = (env.BULUT_ADRES ?? yerel.bulut_adres ?? (ayar.bulut && ayar.bulut.adres) ?? '').replace(/\/$/, '');
const EDGE_TOKEN = env.EDGE_TOKEN || yerel.edge_token || '';

/* ---------- olay günlüğü ---------- */
const olaylar = [];
function olay(tur, mesaj) {
  const t = Date.now();
  olaylar.unshift({ t, tur, mesaj });
  if (olaylar.length > 200) olaylar.length = 200;
  console.log(`${new Date(t).toLocaleTimeString('tr-TR')} [${tur}] ${mesaj}`);
  try { fs.mkdirSync(KAYIT, { recursive: true }); fs.appendFileSync(path.join(KAYIT, `olaylar-${gun(t)}.log`), `${new Date(t).toISOString()} [${tur}] ${mesaj}\n`); } catch (e) { /* kayıt yazılamazsa servis durmaz */ }
  yayinla('olay', { t, tur, mesaj });
  bulutOlaylar.push({ t, tur, mesaj }); if (bulutOlaylar.length > 200) bulutOlaylar.shift();
}
const bulutOlaylar = [];
function gun(t) { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

/* ---------- harita ---------- */
let harita = { sinyaller: [], hatalar: [], bloklar: [], kodlar: new Map(), yuklendi: null };
function haritaYukle(ilk) {
  let yeni;
  try { yeni = H.oku(HARITA, { tabani: ayar.adres_tabani }); }
  catch (e) { olay('hata', `Harita okunamadı: ${e.message}`); harita.hatalar = [`Dosya okunamadı: ${e.message}`]; yayinla('harita', {}); return; }
  const onceki = harita.kodlar;
  const kodlar = new Map(yeni.sinyaller.map(s => [s.kod, s]));
  let eklenen = 0, silinen = 0, degisen = 0;
  for (const [k, s] of kodlar) { const o = onceki.get(k); if (!o) eklenen++; else if (o.protokol !== s.protokol || o.alan !== s.alan || o.tip !== s.tip || o.olcek !== s.olcek) degisen++; }
  for (const k of onceki.keys()) if (!kodlar.has(k)) { silinen++; degerler.delete(k); }
  // adresi değişen sinyalin eski değeri gösterilmesin
  for (const [k, s] of kodlar) { const o = onceki.get(k); if (o && (o.protokol !== s.protokol || o.alan !== s.alan || o.tip !== s.tip || o.olcek !== s.olcek)) degerler.delete(k); }
  harita = { sinyaller: yeni.sinyaller, hatalar: yeni.hatalar, bloklar: H.bloklar(yeni.sinyaller), kodlar, yuklendi: Date.now() };
  if (ilk) olay('bilgi', `Harita yüklendi: ${yeni.sinyaller.length} sinyal, ${harita.bloklar.length} okuma isteği`);
  else olay('bilgi', `Harita yeniden yüklendi: ${yeni.sinyaller.length} sinyal (${eklenen} yeni, ${degisen} değişen, ${silinen} silinen)`);
  if (yeni.hatalar.length) olay('uyari', `Haritada ${yeni.hatalar.length} hatalı satır atlandı: ${yeni.hatalar.slice(0, 3).join(' · ')}${yeni.hatalar.length > 3 ? ' …' : ''}`);
  yayinla('harita', {});
}

/* ---------- PLC bağlantısı ---------- */
const client = new ModbusRTU();
let zincir = Promise.resolve();
// Okuma ve yazmalar sırayla gider; PLC'ye aynı anda iki istek gönderilmez.
function islem(fn) { const p = zincir.then(fn); zincir = p.catch(() => {}); return p; }

const degerler = new Map();     // kod → { deger, ham, kalite, zaman, degisti, hata }
const baglanti = { durum: 'bekliyor', hata: '', sonTur: null, turMs: null, ardisikHata: 0, tur: 0, bagliSince: null };
let ardisikZamanAsimi = 0;

async function baglan() {
  try {
    if (client.isOpen) await new Promise(r => client.close(r));
    await client.connectTCP(ayar.plc.host, { port: ayar.plc.port });
    client.setID(ayar.plc.birim_no);
    client.setTimeout(ayar.zaman_asimi_ms);
    baglanti.durum = 'bagli'; baglanti.hata = ''; baglanti.bagliSince = Date.now(); ardisikZamanAsimi = 0;
    olay('bilgi', `PLC'ye bağlanıldı: ${ayar.plc.host}:${ayar.plc.port}, birim ${ayar.plc.birim_no}`);
  } catch (e) {
    const ilk = baglanti.durum !== 'baglanamadi' || baglanti.hata !== e.message;
    baglanti.durum = 'baglanamadi'; baglanti.hata = e.message; baglanti.bagliSince = null;
    if (ilk) olay('hata', `PLC'ye bağlanılamadı (${ayar.plc.host}:${ayar.plc.port}): ${e.message}`);
  }
}

function okuIstek(p) {
  const n = p.bitis - p.baslangic;
  if (p.alan === 'coil') return client.readCoils(p.baslangic, n);
  if (p.alan === 'di') return client.readDiscreteInputs(p.baslangic, n);
  if (p.alan === 'ir') return client.readInputRegisters(p.baslangic, n);
  return client.readHoldingRegisters(p.baslangic, n);
}

function dagit(p, veri, simdi) {
  for (const s of p.sinyaller) {
    const ofs = s.protokol - p.baslangic;
    const c = H.coz(s, veri.slice(ofs, ofs + s.uzunluk), { yuksekOnce });
    const o = degerler.get(s.kod);
    const degisti = !o || o.ham !== c.ham ? simdi : o.degisti;
    degerler.set(s.kod, { deger: c.deger, ham: c.ham, kalite: c.gecerli ? 'iyi' : 'gecersiz', zaman: simdi, degisti, hata: '' });
  }
}
function isaretle(sinyaller, kalite, hata, simdi) {
  for (const s of sinyaller) { const o = degerler.get(s.kod) || {}; degerler.set(s.kod, { ...o, deger: null, kalite, hata, zaman: simdi }); }
}

async function tur() {
  const t0 = Date.now();
  if (!client.isOpen || baglanti.durum !== 'bagli') {
    await islem(baglan);
    if (baglanti.durum !== 'bagli') { isaretle(harita.sinyaller, 'baglanti-yok', baglanti.hata, t0); return bitir(t0); }
  }
  let hataVar = false;
  for (const b of harita.bloklar) {
    if (baglanti.durum !== 'bagli') break;
    for (const p of b.parcali ? b.parcalar : [b]) {
      if (p.yok && t0 - p.yok < 30000) continue;          // adres yok dediyse 30 s'de bir yeniden dene
      try {
        const r = await islem(() => okuIstek(p));
        if (p.yok) { olay('bilgi', `${H.ALAN_ADI[p.alan]} ${adresYaz(p)} artık okunuyor`); p.yok = 0; }
        dagit(p, r.data, Date.now()); ardisikZamanAsimi = 0;
      } catch (e) {
        if (e.modbusCode) {
          // PLC isteği reddetti: blok boşluklu ise parça parça dene, değilse bu adresler PLC'de yok
          // önce boşluksuz parçalara, o da reddedilirse tek tek sinyallere iner; yalnız gerçekten olmayan adres işaretlenir
          const tekTek = q => q.sinyaller.map(s => ({ alan: q.alan, baslangic: s.protokol, bitis: s.protokol + s.uzunluk, sinyaller: [s] }));
          if (p === b && !b.parcali && H.parcala(b).length > 1) {
            b.parcali = true; b.parcalar = H.parcala(b);
            olay('uyari', `${H.ALAN_ADI[b.alan]} ${adresYaz(b)} toplu okunamadı (${e.message}); ${b.parcalar.length} parçaya bölündü`);
          } else if (p.sinyaller.length > 1) {
            const yeni = tekTek(p);
            b.parcalar = p === b ? yeni : b.parcalar.flatMap(x => x === p ? yeni : [x]); b.parcali = true;
            olay('uyari', `${H.ALAN_ADI[p.alan]} ${adresYaz(p)} okunamadı; ${yeni.length} sinyal tek tek okunacak`);
          } else {
            if (!p.yok) olay('hata', `${H.ALAN_ADI[p.alan]} ${adresYaz(p)} okunamadı: ${e.message} · ${p.sinyaller.map(s => s.kod).slice(0, 4).join(', ')}${p.sinyaller.length > 4 ? ' …' : ''}`);
            p.yok = t0; isaretle(p.sinyaller, 'adres-yok', e.message, Date.now());
          }
        } else {
          hataVar = true; isaretle(p.sinyaller, 'okunamadi', e.message, Date.now());
          if (e.name === 'TransactionTimedOutError') ardisikZamanAsimi++;
          if (!client.isOpen || ardisikZamanAsimi >= 3) {
            olay('hata', `PLC bağlantısı koptu: ${e.message}`);
            baglanti.durum = 'koptu'; baglanti.hata = e.message; baglanti.bagliSince = null;
            break;
          }
        }
      }
    }
  }
  baglanti.ardisikHata = hataVar ? baglanti.ardisikHata + 1 : 0;
  yazmaKontrol();
  return bitir(t0);
}
function adresYaz(p) { const a = p.baslangic + ayar.adres_tabani, z = p.bitis - 1 + ayar.adres_tabani; return a === z ? `${a}` : `${a}–${z}`; }
function bitir(t0) {
  baglanti.sonTur = Date.now(); baglanti.turMs = baglanti.sonTur - t0; baglanti.tur++;
  yayinla('degerler', anlikDurum());
}

async function dongu() {
  const t0 = Date.now();
  try { await tur(); } catch (e) { olay('hata', `Okuma turu hatası: ${e.message}`); }
  setTimeout(dongu, Math.max(50, ayar.okuma_araligi_ms - (Date.now() - t0)));
}

/* ---------- yazma ---------- */
const yazmalar = new Map();     // kod → { istenen, zaman, durum, mesaj }
const sonYazilan = new Map();

async function yaz(s, deger) {
  await islem(() => {
    if (s.uzunluk === 2) {
      const ham = Math.round(deger / s.olcek) >>> 0, hi = ham >>> 16, lo = ham & 0xffff;
      return client.writeRegisters(s.protokol, yuksekOnce ? [hi, lo] : [lo, hi]);
    }
    const ham = H.kodla(s, deger);
    if (s.alan === 'coil') return client.writeCoil(s.protokol, !!ham);
    return ayar.tek_register_yazma === 'fc16' ? client.writeRegisters(s.protokol, [ham]) : client.writeRegister(s.protokol, ham);
  });
}

async function kullaniciYazar(kod, deger, kaynak = 'yerel') {
  if (!ayar.yazma) return [403, { hata: 'Yazma kapalı: servis salt okunur modda. Açmak için ayarlar.json "yazma": true veya YAZMA=acik.' }];
  const s = harita.kodlar.get(kod);
  if (!s) return [404, { hata: `${kod} haritada yok` }];
  if (s.yazma !== 'evet') return [403, { hata: `${kod} yazılabilir sinyaller listesinde değil` }];
  if (baglanti.durum !== 'bagli') return [503, { hata: 'PLC bağlı değil' }];
  const v = Number(deger);
  if (!Number.isFinite(v)) return [400, { hata: 'Değer sayı olmalı' }];
  if ((s.min != null && v < s.min) || (s.max != null && v > s.max)) return [400, { hata: `${kod} için izin verilen aralık ${s.min}–${s.max}` }];
  if (sonYazilan.get(kod) === v) return [200, { atlandi: true, mesaj: 'Aynı değer zaten yazıldı' }];
  try { await yaz(s, v); }
  catch (e) { olay('hata', `${kod} ← ${v} yazılamadı: ${e.message}`); yazmalar.set(kod, { istenen: v, zaman: Date.now(), durum: 'hata', mesaj: e.message }); return [502, { hata: e.message }]; }
  sonYazilan.set(kod, v);
  yazmalar.set(kod, { istenen: v, zaman: Date.now(), durum: s.geri ? 'bekliyor' : 'yazildi', mesaj: '' });
  olay('yazma', `${kod} ← ${v}${s.birim ? ' ' + s.birim : ''}${kaynak === 'bulut' ? ' (bulut paneli)' : ''}`);
  return [200, { tamam: true }];
}

// PLC'nin geri bildirdiği uygulanan değer, istenenle karşılaştırılır.
function yazmaKontrol() {
  const simdi = Date.now();
  for (const [kod, y] of yazmalar) {
    const s = harita.kodlar.get(kod);
    if (!s || !s.geri || y.durum === 'hata') continue;
    const g = degerler.get(s.geri);
    if (!g || g.kalite !== 'iyi' || g.zaman < y.zaman) continue;
    const ayni = Math.abs(g.deger - y.istenen) <= Math.abs(s.olcek) / 2 + 1e-9;
    if (ayni && y.durum !== 'uygulandi') { y.durum = 'uygulandi'; y.mesaj = ''; }
    else if (!ayni && simdi - y.zaman > 3000 && y.durum !== 'farkli') {
      y.durum = 'farkli'; y.mesaj = `PLC ${g.deger}${s.birim ? ' ' + s.birim : ''} uyguluyor`;
      olay('uyari', `${kod}: istenen ${y.istenen}, PLC'nin uyguladığı ${g.deger} (sınıra kırpılmış olabilir)`);
    }
  }
}

// Watchdog: yazma açıksa bilgisayar her saniye SYS-OUT-HB'yi bir artırır.
let hb = 0;
setInterval(async () => {
  const s = harita.kodlar.get('SYS-OUT-HB');
  if (!ayar.yazma || !s || baglanti.durum !== 'bagli') return;
  hb = (hb + 1) & 0xffff;
  try { await yaz(s, hb); } catch (e) { /* bir sonraki saniye tekrar */ }
}, 1000);

async function uzaktanIste(iste, kaynak = 'yerel') {
  if (!ayar.yazma) return [403, { hata: 'Yazma kapalı: servis salt okunur modda.' }];
  const s = harita.kodlar.get('SYS-OUT-REQ');
  if (!s) return [404, { hata: 'SYS-OUT-REQ haritada yok' }];
  if (baglanti.durum !== 'bagli') return [503, { hata: 'PLC bağlı değil' }];
  // PLC yükselen kenarı bekler: istek zaten 1'de kaldıysa (ör. servis yeniden başladı) önce 0, sonra 1 yazılır
  try {
    if (iste) { await yaz(s, 0); await new Promise(r => setTimeout(r, 1500)); }
    await yaz(s, iste ? 1 : 0);
  } catch (e) { return [502, { hata: e.message }]; }
  olay('yazma', (iste ? 'Uzaktan kontrol istendi (SYS-OUT-REQ = 1), operatör onayıyla' : 'Uzaktan kontrol bırakıldı (SYS-OUT-REQ = 0)') + (kaynak === 'bulut' ? ' · bulut paneli' : ''));
  return [200, { tamam: true }];
}

/* ---------- kayıt ---------- */
setInterval(() => {
  if (baglanti.durum !== 'bagli') return;
  const d = {};
  for (const [k, v] of degerler) d[k] = v.kalite === 'iyi' ? v.deger : null;
  try { fs.mkdirSync(KAYIT, { recursive: true }); fs.appendFileSync(path.join(KAYIT, `degerler-${gun(Date.now())}.jsonl`), JSON.stringify({ t: new Date().toISOString(), d }) + '\n'); }
  catch (e) { olay('hata', `Kayıt yazılamadı: ${e.message}`); }
}, (ayar.kayit_araligi_s || 60) * 1000);

/* ---------- bulut bağlantısı ----------
   Saha bilgisayarı buluta kendisi bağlanır (tesise dışarıdan port açılmaz). Her saniye değerleri gönderir,
   buluttaki panelin kuyruğa koyduğu komutları alır. Komutlar burada, yerel panelden gelenlerle aynı kapıdan
   geçer: yazma kapalıysa, sinyal listede yoksa veya değer aralık dışındaysa reddedilir. 10 saniyeden eski
   komut uygulanmaz. */
const bulut = { durum: BULUT && EDGE_TOKEN ? 'bekliyor' : 'kapali', hata: '', son: 0 };
const bulutSonuclar = [];
let haritaGonder = true, senkteMi = false, hemenSenk = false;

async function komutCalistir(k) {
  let sonuc;
  if (!(k.yas_ms < 10000)) sonuc = [410, { hata: 'Komut 10 saniyeden eski; uygulanmadı' }];
  else if (k.tur === 'yaz') sonuc = await kullaniciYazar(String(k.kod || ''), k.deger, 'bulut');
  else if (k.tur === 'uzaktan') sonuc = await uzaktanIste(!!k.iste, 'bulut');
  else sonuc = [400, { hata: `Bilinmeyen komut: ${k.tur}` }];
  if (sonuc[0] >= 400) olay('uyari', `Buluttan gelen komut reddedildi (${k.tur} ${k.kod || ''}): ${sonuc[1].hata}`);
  bulutSonuclar.push({ id: k.id, kod: sonuc[0], yanit: sonuc[1] });
  hemenSenk = true;
}

async function senk() {
  if (senkteMi) return; senkteMi = true;
  const olaylarGiden = bulutOlaylar.splice(0), sonuclarGiden = bulutSonuclar.splice(0);
  try {
    const td = tamDurum();
    const govde = { ayar: td.ayar, anlik: anlikDurum(), olaylar: olaylarGiden, sonuclar: sonuclarGiden, haritaSurum: harita.yuklendi };
    if (haritaGonder) govde.harita = td.harita;
    const r = await fetch(`${BULUT}/api/edge/senk`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${EDGE_TOKEN}` }, body: JSON.stringify(govde), signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 401 ? ' (EDGE_TOKEN yanlış)' : ''}`);
    const j = await r.json();
    haritaGonder = !!j.haritaIste;
    if (bulut.durum !== 'bagli') olay('bilgi', `Buluta bağlanıldı: ${BULUT}`);
    bulut.durum = 'bagli'; bulut.hata = ''; bulut.son = Date.now();
    for (const k of j.komutlar || []) komutCalistir(k);
  } catch (e) {
    bulutOlaylar.unshift(...olaylarGiden); bulutSonuclar.unshift(...sonuclarGiden);
    if (bulutOlaylar.length > 200) bulutOlaylar.splice(0, bulutOlaylar.length - 200);
    if (bulut.durum !== 'hata' || bulut.hata !== e.message) { bulut.durum = 'hata'; bulut.hata = e.message; olay('hata', `Buluta ulaşılamadı: ${e.message} · kontrol sahada sürüyor`); }
    haritaGonder = true;
  } finally { senkteMi = false; }
}
if (BULUT && EDGE_TOKEN) {
  (function bulutDongu() { senk().finally(() => { const h = hemenSenk; hemenSenk = false; setTimeout(bulutDongu, h ? 50 : 1000); }); })();
}

/* ---------- HTTP: paneller, /sinyaller, API ---------- */
function anlikDurum() {
  const d = {};
  for (const [k, v] of degerler) d[k] = [v.deger, v.ham, v.kalite, v.degisti, v.hata || ''];
  return { t: Date.now(), baglanti, d, yazmalar: Object.fromEntries(yazmalar) };
}
function tamDurum() {
  return {
    servis: 'makom-edge', surum: 1,
    ayar: { plc: ayar.plc, adres_tabani: ayar.adres_tabani, kelime_sirasi: ayar.kelime_sirasi, yazma: !!ayar.yazma, okuma_araligi_ms: ayar.okuma_araligi_ms },
    harita: { dosya: path.basename(HARITA), yuklendi: harita.yuklendi, hatalar: harita.hatalar, istek: harita.bloklar.length,
      sinyaller: harita.sinyaller.map(s => ({ kod: s.kod, aciklama: s.aciklama, alan: s.alan, adres: s.adres, protokol: s.protokol, tip: s.tip, olcek: s.olcek, birim: s.birim, yazma: s.yazma, min: s.min, max: s.max, geri: s.geri, kart: s.kart })) },
    olaylar: olaylar.slice(0, 50),
    bulutBag: { adres: BULUT, durum: bulut.durum, hata: bulut.hata, son: bulut.son },
    ...anlikDurum(),
  };
}

const akislar = new Set();
function yayinla(tur, veri) {
  const m = `event: ${tur}\ndata: ${JSON.stringify(veri)}\n\n`;
  for (const res of akislar) res.write(m);
}

const TIPLER = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.json': 'application/json' };
function dosyaGonder(res, dosya) {
  fs.readFile(dosya, (e, buf) => {
    if (e) { res.writeHead(404); return res.end('Bulunamadı'); }
    res.writeHead(200, { 'Content-Type': TIPLER[path.extname(dosya)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(buf);
  });
}
function json(res, kod, veri) { res.writeHead(kod, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(veri)); }
function govde(req) {
  return new Promise((ok, red) => {
    let b = ''; req.on('data', c => { b += c; if (b.length > 10000) { red(new Error('Gövde çok büyük')); req.destroy(); } });
    req.on('end', () => { try { ok(b ? JSON.parse(b) : {}); } catch (e) { red(new Error('JSON okunamadı')); } });
  });
}

http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (req.method === 'GET' && url === '/api/durum') return json(res, 200, tamDurum());
    if (req.method === 'GET' && url === '/api/akis') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: degerler\ndata: ${JSON.stringify(anlikDurum())}\n\n`);
      akislar.add(res); req.on('close', () => akislar.delete(res));
      return;
    }
    if (req.method === 'POST' && url === '/api/yaz') { const b = await govde(req); const [k, v] = await kullaniciYazar(String(b.kod || ''), b.deger); return json(res, k, v); }
    if (req.method === 'POST' && url === '/api/uzaktan') { const b = await govde(req); const [k, v] = await uzaktanIste(!!b.iste); return json(res, k, v); }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (url === '/sinyaller' || url === '/sinyaller.html') return dosyaGonder(res, path.join(DIZIN, 'sinyaller.html'));
    if (url === '/' ) return dosyaGonder(res, path.join(DOCS, 'index.html'));
    const ad = path.normalize(url).replace(/^([/\\])+/, '');
    if (ad.includes('..')) { res.writeHead(400); return res.end(); }
    const dosya = path.join(DOCS, ad.endsWith('.html') || ad.startsWith('og') ? ad : ad + '.html');
    return dosyaGonder(res, dosya);
  } catch (e) { return json(res, 400, { hata: e.message }); }
}).listen(ayar.http_port, ayar.http_adres || '127.0.0.1', () => {
  olay('bilgi', `Servis açık: http://${ayar.http_adres || '127.0.0.1'}:${ayar.http_port}/sinyaller · ${ayar.yazma ? 'YAZMA AÇIK' : 'salt okunur'}`);
});

haritaYukle(true);
fs.watchFile(HARITA, { interval: 1000 }, (s, o) => { if (s.mtimeMs !== o.mtimeMs) haritaYukle(false); });
dongu();
process.on('SIGINT', () => { olay('bilgi', 'Servis kapatılıyor'); client.close(() => process.exit(0)); setTimeout(() => process.exit(0), 500); });
