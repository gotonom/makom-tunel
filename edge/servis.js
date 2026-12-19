// MAKOM endüstriyel bilgisayar servisi.
// PLC'leri Modbus TCP ile saniyede bir okur, değerleri panellere, /sinyaller ekranına ve buluta yayar; alarmları
// değerlendirir, reçete programlarını yürütür, her değişikliği kim-ne-zaman olarak kaydeder.
//
// Varsayılan olarak hiçbir şey yazmaz (salt okunur). Yazma ayarlar.json "yazma": true veya YAZMA=acik ile açılır;
// bu anahtar yalnız sahada değişir, buluttan açılamaz. Yazma açıkken servis her saniye watchdog sayacını
// (SYS-OUT-HB) artırır ve yalnızca haritada "evet" işaretli sinyallere, min–max aralığında yazar.
//
// Kalıcı veriler (git'e girmez): veri/ (panelden girilen bağlantı ayarları, reçeteler, programlar, alarm durumu,
// harita yedekleri) ve kayit/ (değer, olay, alarm ve değişiklik günlükleri).
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const zlib = require('zlib');
const util = require('util');
const ModbusRTU = require('modbus-serial');
const H = require('./harita');
const A = require('./alarm');
const { Receteler, sinifAl } = require('./recete');
const K = require('./kalici');
const U = require('./uretim');
const { Aktarim } = require('./aktarim');
const { Ag } = require('./ag');

const DIZIN = __dirname;
const VERI = path.resolve(DIZIN, process.env.VERI_DIZINI || 'veri');
const KAYIT = path.resolve(DIZIN, process.env.KAYIT_DIZINI || 'kayit');
const DOCS = path.join(DIZIN, '..', 'docs');
const env = process.env;

/* ---------- ayarlar ----------
   Öncelik: ortam değişkeni > panelden girilen (veri/baglanti.json) > ayarlar.json */
const ayar = JSON.parse(fs.readFileSync(path.join(DIZIN, 'ayarlar.json'), 'utf8'));
if (!ayar.plcler) ayar.plcler = [{ ad: 'ana', ...(ayar.plc || { host: '127.0.0.1', port: 502, birim_no: 1 }), kelime_sirasi: H.sira(ayar) }];
ayar.plcler = ayar.plcler.map(p => ({ ...p, kelime_sirasi: H.sira(p) }));
let panelAyar = null;
try { panelAyar = JSON.parse(fs.readFileSync(path.join(VERI, 'baglanti.json'), 'utf8')); } catch (e) { /* yoksa ayarlar.json */ }
if (panelAyar) {
  if (Array.isArray(panelAyar.plcler) && panelAyar.plcler.length) ayar.plcler = panelAyar.plcler;
  for (const k of ['adres_tabani', 'okuma_araligi_ms']) if (panelAyar[k] != null) ayar[k] = panelAyar[k];
}
const ortamGecti = [];
if (env.PLC_HOST) { ayar.plcler[0].host = env.PLC_HOST; ortamGecti.push('PLC_HOST'); }
if (env.PLC_PORT) { ayar.plcler[0].port = +env.PLC_PORT; ortamGecti.push('PLC_PORT'); }
if (env.PLC_BIRIM) { ayar.plcler[0].birim_no = +env.PLC_BIRIM; ortamGecti.push('PLC_BIRIM'); }
if (env.KELIME_SIRASI) { ayar.plcler[0].kelime_sirasi = H.sira({ sira: env.KELIME_SIRASI }); ortamGecti.push('KELIME_SIRASI'); }
if (env.ADRES_TABANI) { ayar.adres_tabani = +env.ADRES_TABANI; ortamGecti.push('ADRES_TABANI'); }
if (env.HTTP_PORT) ayar.http_port = +env.HTTP_PORT;
if (env.HTTP_ADRES) ayar.http_adres = env.HTTP_ADRES;
if (env.YAZMA) ayar.yazma = env.YAZMA === 'acik';
if (env.HARITA) ayar.harita = env.HARITA;
const HARITA = path.resolve(DIZIN, ayar.harita);
const KURALLAR = path.resolve(DIZIN, env.KURALLAR || ayar.alarm_kurallari || 'alarm-kurallari.csv');
let yerel = {};
try { yerel = JSON.parse(fs.readFileSync(path.join(DIZIN, 'ayarlar.yerel.json'), 'utf8')); } catch (e) { /* dosya yoksa bulut bağlantısı kapalı */ }
const BULUT = (env.BULUT_ADRES ?? yerel.bulut_adres ?? '').replace(/\/$/, '');
const EDGE_TOKEN = env.EDGE_TOKEN || yerel.edge_token || '';

const gun = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const ay = t => gun(t).slice(0, 7);
function ekle(dosya, satir) { try { fs.mkdirSync(KAYIT, { recursive: true }); fs.appendFileSync(path.join(KAYIT, dosya), satir); } catch (e) { /* kayıt yazılamazsa servis durmaz */ } }
const atomikYaz = (dosya, icerik) => K.yaz(dosya, icerik);

/* ---------- olay günlüğü ve değişiklik kaydı ---------- */
const akislar = new Set();      // açık /api/akis bağlantıları
// yavaş/uyuyan istemci (ör. ekranı kapanan tablet) belleği şişirmesin: 1 MB birikirse bağlantı kesilir, tarayıcı yeniden bağlanır
function yayinla(tur, veri) { const m = `event: ${tur}\ndata: ${JSON.stringify(veri)}\n\n`; for (const res of akislar) { if (res.writableLength > 1e6) { akislar.delete(res); res.destroy(); } else res.write(m); } }
const olaylar = [], bulutOlaylar = [];
function olay(tur, mesaj) {
  const t = Date.now(), o = { t, tur, mesaj };
  olaylar.unshift(o); if (olaylar.length > 200) olaylar.length = 200;
  console.log(`${new Date(t).toLocaleTimeString('tr-TR')} [${tur}] ${mesaj}`);
  ekle(`olaylar-${gun(t)}.log`, `${new Date(t).toISOString()} [${tur}] ${mesaj}\n`);
  yayinla('olay', o);
  bulutOlaylar.push(o); if (bulutOlaylar.length > 200) bulutOlaylar.shift();
}
// PLC ağı (Ethernet kablosu, adres, PLC ping): Bağlantı sayfasındaki kart ve olay kaydı için
const ag = new Ag({ arayuz: process.env.AG_ARAYUZU || ayar.ag_arayuzu || 'en0', plcler: () => ayar.plcler, olay });
// Kim, neyi, neyden neye, nereden değiştirdi. dosyaya=true ise yalnız dosyaya yazılır (program rampası gibi sık yazmalar).
const degisiklikler = []; let degSurum = 1;
function degisiklik(d, dosyaya) {
  const o = { t: Date.now(), kim: d.kim || 'saha', ...d };
  ekle(`degisiklikler-${ay(o.t)}.jsonl`, JSON.stringify(o) + '\n');
  if (dosyaya) return;
  degisiklikler.unshift(o); if (degisiklikler.length > 300) degisiklikler.length = 300;
  degSurum++; yayinla('degisiklik', o);
}
try {   // son değişiklikleri yeniden başlatmada geri yükle
  const f = path.join(KAYIT, `degisiklikler-${ay(Date.now())}.jsonl`);
  for (const l of fs.readFileSync(f, 'utf8').trim().split('\n').reverse()) { let o; try { o = JSON.parse(l); } catch (e) { continue; } if (o.tur !== 'program-yazma') degisiklikler.push(o); if (degisiklikler.length >= 300) break; }
} catch (e) { /* */ }

/* ---------- üretim kayıtları (parti, dolum/boşaltma, analiz, hasat, gözlem) ----------
   veri/uretim.jsonl: yalnız eklenen, değişmeyen günlük. Buluttan girilenler de buraya gelir; saha internetsiz
   kalsa bile bütün geçmiş burada görünür ve yeni kayıt girilebilir (bağlantı gelince buluta gider). */
const URETIM = path.join(VERI, 'uretim.jsonl');
const uretim = { liste: [], ids: new Set(), surum: 1 };
try {
  for (const l of fs.readFileSync(URETIM, 'utf8').split('\n')) { if (!l.trim()) continue; let k; try { k = JSON.parse(l); } catch (e) { continue; } if (U.bicimli(k) && !uretim.ids.has(k.id)) { uretim.liste.push(k); uretim.ids.add(k.id); } }
} catch (e) { if (e.code !== 'ENOENT') console.error(`uretim.jsonl okunamadı: ${e.message}`); }
function uretimEkle(k) {
  if (uretim.ids.has(k.id)) return false;
  fs.mkdirSync(VERI, { recursive: true });
  const fd = fs.openSync(URETIM, 'a'); try { fs.writeSync(fd, JSON.stringify(k) + '\n'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  uretim.liste.push(k); uretim.ids.add(k.id); uretim.surum++;
  yayinla('uretim', { id: k.id });
  return true;
}
function uretimKomut(b, kim, kaynak) {
  const [h, k] = U.dogrula(b, { kim, kaynak: 'saha', baglam: U.baglamKur(uretim.liste) });
  if (h) { if (b && uretim.ids.has(String(b.id || '').toLowerCase())) return [200, { tamam: true, tekrar: true }]; return [400, { hata: h }]; }
  if (!uretimEkle(k)) return [200, { tamam: true, tekrar: true }];
  degisiklik({ kim, kaynak, tur: 'uretim', kayit: k.id, unite: k.unite || undefined, mesaj: U.metin(k) });
  return [200, { tamam: true, kayit: k }];
}

/* ---------- harita ---------- */
const degerler = new Map();     // kod → { deger, ham, kalite, zaman, degisti, hata }
let harita = { sinyaller: [], hatalar: [], uyarilar: [], kodlar: new Map(), yuklendi: null, surum: 1 };
let haritaMtime = 0;
let plcler = [];
const plcAdi = s => s.plc || (plcler[0] && plcler[0].ad);
function haritaYukle(ilk) {
  let yeni;
  try { yeni = H.oku(HARITA, { tabani: ayar.adres_tabani }); haritaMtime = fs.statSync(HARITA).mtimeMs; }
  catch (e) {
    olay('hata', `Harita okunamadı: ${e.message}${harita.yuklendi ? '; eski harita kullanılıyor' : '; 10 s sonra yeniden denenecek'}`);
    harita = { ...harita, hatalar: [`Dosya okunamadı: ${e.message}`], surum: harita.surum + 1 }; yayinla('harita', {});
    if (!harita.yuklendi) { clearTimeout(haritaYukle.z); haritaYukle.z = setTimeout(() => haritaYukle(true), 10000); }
    return;
  }
  const f = H.fark(harita.sinyaller, yeni.sinyaller);
  const kodlar = new Map(yeni.sinyaller.map(s => [s.kod, s]));
  for (const k of f.silinen) degerler.delete(k);
  for (const d of f.degisen) if (d.alanlar.some(a => ['alan', 'adres', 'tip', 'olcek', 'ofset', 'plc'].includes(a.alan))) degerler.delete(d.kod);
  harita = { sinyaller: yeni.sinyaller, hatalar: yeni.hatalar, uyarilar: yeni.uyarilar, kodlar, yuklendi: Date.now(), surum: harita.surum + 1 };
  tamGonder = true;
  bloklariDagit();
  if (ilk) olay('bilgi', `Harita yüklendi: ${yeni.sinyaller.length} sinyal`);
  else olay('bilgi', `Harita yeniden yüklendi: ${yeni.sinyaller.length} sinyal (${f.eklenen.length} yeni, ${f.degisen.length} değişen, ${f.silinen.length} silinen)`);
  if (yeni.hatalar.length) olay('uyari', `Haritada ${yeni.hatalar.length} hatalı satır atlandı: ${yeni.hatalar.slice(0, 3).join(' · ')}${yeni.hatalar.length > 3 ? ' …' : ''}`);
  yayinla('harita', {});
}
function bloklariDagit() {
  const adlar = new Set(plcler.map(p => p.ad));
  const sahipsiz = harita.sinyaller.filter(s => !adlar.has(plcAdi(s)));
  for (const p of plcler) p.bloklar = H.bloklar(harita.sinyaller.filter(s => plcAdi(s) === p.ad), { azamiRegister: p.azami });
  for (const s of sahipsiz) degerler.set(s.kod, { deger: null, kalite: 'plc-yok', hata: `"${s.plc}" adlı PLC bağlantı ayarlarında yok`, zaman: Date.now() });
  harita.plcUyari = sahipsiz.length ? `${sahipsiz.length} sinyal tanımsız PLC'ye bağlı (${[...new Set(sahipsiz.map(s => s.plc))].join(', ')})` : '';
  if (harita.plcUyari) olay('uyari', harita.plcUyari);
}

/* ---------- PLC bağlantıları ---------- */
// Bağlantıyı kesin kapatır. close() yalnız FIN yollar: PLC karşılık vermezse soket yarı açık kalır ve PLC'nin
// sınırlı bağlantı yuvalarından birini tutmayı sürdürür. Açık sokette RST, henüz bağlanmamış sokette doğrudan yok etme.
function kes(c) {
  if (!c) return;
  const s = c._port && c._port._client;
  try { if (s && !s.destroyed) { if (s.connecting || typeof s.resetAndDestroy !== 'function') s.destroy(); else s.resetAndDestroy(); } } catch (e) { /* */ }
  try { c.destroy(() => {}); } catch (e) { /* */ }
}
function zamanli(p, ms, mesaj) { let z; return Promise.race([p, new Promise((_, red) => { z = setTimeout(() => red(new Error(mesaj)), ms); })]).finally(() => clearTimeout(z)); }

class Plc {
  constructor(t) {
    Object.assign(this, { ad: t.ad, host: t.host, port: +t.port, birim_no: +t.birim_no, sira: H.sira(t), azami: +t.azami_register || 120, bitSirasi: t.bit_sirasi === 'siemens' ? 'siemens' : 'lsb' });
    this.sonBasarili = 0; this.kisa = 0; this.sonraki = 0;   // art arda kısa süren bağlantıda yeniden deneme seyrelir
    this.client = null; this.zincir = Promise.resolve(); this.bloklar = []; this.calisiyor = true; this.zamanAsimi = 0;
    this.baglanti = { durum: 'bekliyor', hata: '', sonTur: null, turMs: null, tur: 0, bagliSince: null };
  }
  islem(fn) { const p = this.zincir.then(fn); this.zincir = p.catch(() => {}); return p; }   // istekler sırayla gider
  async baglan() {
    const b = this.baglanti;
    try {
      if (this.client) { const c = this.client; this.client = null; kes(c); }
      const c = new ModbusRTU();
      try { await zamanli(c.connectTCP(this.host, { port: this.port }), 4000, 'bağlantı zaman aşımı (IP veya ağ yanlış olabilir)'); }
      catch (e) { kes(c); throw e; }
      c.setID(this.birim_no); c.setTimeout(ayar.zaman_asimi_ms || 800);
      if (!this.calisiyor) { kes(c); return; }
      this.client = c; b.durum = 'bagli'; b.hata = ''; b.bagliSince = Date.now(); this.zamanAsimi = 0;
      olay('bilgi', `PLC "${this.ad}" bağlandı: ${this.host}:${this.port}, birim ${this.birim_no}`);
      // Bağlantı (servis açılışı dahil) kurulunca PLC kendi kayıtlı parametreleriyle gelmiş olabilir (elektrik kesintisinde
      // ikisi birlikte yeniden başlar): bu PLC'deki ünitelerin programları hedeflerini yeniden yazar, aradaki fark elle değişiklik sayılmaz
      recete.plcYenidenBaglandi(new Set(harita.sinyaller.filter(x => plcAdi(x) === this.ad).map(x => x.kod.split('-')[0])));
    } catch (e) {
      const ilk = b.durum !== 'baglanamadi' || b.hata !== hataTr(e);
      b.durum = 'baglanamadi'; b.hata = hataTr(e); b.bagliSince = null;
      if (ilk) olay('hata', `PLC "${this.ad}" bağlanamadı (${this.host}:${this.port}): ${hataTr(e)}`);
    }
  }
  oku(p) {
    const c = this.client, n = p.bitis - p.baslangic;
    if (!c) return Promise.reject(new Error('bağlı değil'));
    if (p.alan === 'coil') return c.readCoils(p.baslangic, n);
    if (p.alan === 'di') return c.readDiscreteInputs(p.baslangic, n);
    if (p.alan === 'ir') return c.readInputRegisters(p.baslangic, n);
    return c.readHoldingRegisters(p.baslangic, n);
  }
  async tur() {
    const t0 = Date.now(), b = this.baglanti;
    if (!this.client || !this.client.isOpen || b.durum !== 'bagli') {
      if (this.client) { const c = this.client; this.client = null; kes(c); }   // kopan bağlantı beklemeden bırakılır
      if (t0 < this.sonraki) { isaretle(this.bloklar.flatMap(x => x.sinyaller), 'baglanti-yok', b.hata, t0, this); return this.bitir(t0); }
      await this.islem(() => this.baglan());
      this.kisa = Math.min(this.kisa + 1, 4); this.sonraki = Date.now() + Math.min(10000, 500 * 2 ** this.kisa);   // 1, 2, 4, 8 s
      if (b.durum !== 'bagli') { isaretle(this.bloklar.flatMap(x => x.sinyaller), 'baglanti-yok', b.hata, t0, this); return this.bitir(t0); }
    }
    for (const blok of this.bloklar) {
      if (b.durum !== 'bagli' || !this.calisiyor) break;
      for (const p of blok.parcali ? blok.parcalar : [blok]) {
        if (p.yok && t0 - p.yok < 30000) continue;          // adres yok dediyse 30 s'de bir yeniden dene
        try {
          const r = await this.islem(() => this.oku(p));
          if (p.yok) { olay('bilgi', `${this.ad}: ${H.ALAN_ADI[p.alan]} ${adresYaz(p)} artık okunuyor`); p.yok = 0; }
          if (!this.calisiyor) break;
          dagit(p, r.data, Date.now(), this); this.zamanAsimi = 0; this.sonBasarili = Date.now();
          if (this.kisa && b.bagliSince && this.sonBasarili - b.bagliSince > 30000) this.kisa = 0;
        } catch (e) {
          if (e.modbusCode && e.modbusCode !== 2 && e.modbusCode !== 3) {
            // meşgul (06), cihaz hatası (04), ağ geçidi (0A/0B): geçici sayılır, blok bölünmez
            isaretle(p.sinyaller, 'okunamadi', e.message, Date.now(), this);
          } else if (e.modbusCode) {
            // PLC isteği reddetti: önce boşluksuz parçalara, o da reddedilirse tek tek sinyallere iner; yalnız gerçekten olmayan adres işaretlenir
            const tekTek = q => q.sinyaller.map(s => ({ alan: q.alan, baslangic: s.protokol, bitis: s.protokol + s.uzunluk, sinyaller: [s] }));
            if (p === blok && !blok.parcali && H.parcala(blok).length > 1) {
              blok.parcali = true; blok.parcalar = H.parcala(blok);
              olay('uyari', `${this.ad}: ${H.ALAN_ADI[blok.alan]} ${adresYaz(blok)} toplu okunamadı (${e.message}); ${blok.parcalar.length} parçaya bölündü`);
            } else if (p.sinyaller.length > 1 && !p.tek) {
              const yeni = tekTek(p).map(x => ({ ...x, tek: true }));
              blok.parcalar = p === blok ? yeni : blok.parcalar.flatMap(x => x === p ? yeni : [x]); blok.parcali = true;
              olay('uyari', `${this.ad}: ${H.ALAN_ADI[p.alan]} ${adresYaz(p)} okunamadı; ${yeni.length} sinyal tek tek okunacak`);
            } else {
              if (!p.yok) olay('hata', `${this.ad}: ${H.ALAN_ADI[p.alan]} ${adresYaz(p)} okunamadı: ${e.message} · ${p.sinyaller.map(s => s.kod).join(', ')}`);
              p.yok = t0; isaretle(p.sinyaller, 'adres-yok', e.message, Date.now());
            }
          } else {
            isaretle(p.sinyaller, 'okunamadi', e.message, Date.now(), this);
            if (e.name === 'TransactionTimedOutError') this.zamanAsimi++;
            if (!this.client || !this.client.isOpen || this.zamanAsimi >= 3) {
              olay('hata', `PLC "${this.ad}" bağlantısı koptu: ${e.message}`);
              b.durum = 'koptu'; b.hata = e.message; b.bagliSince = null;
              break;
            }
          }
        }
      }
    }
    return this.bitir(t0);
  }
  bitir(t0) { const b = this.baglanti; b.sonTur = Date.now(); b.turMs = b.sonTur - t0; b.tur++; }
  async dongu() {
    while (this.calisiyor) {
      const t0 = Date.now();
      try { await this.tur(); } catch (e) { olay('hata', `${this.ad} okuma turu hatası: ${e.message}`); }
      await new Promise(r => setTimeout(r, Math.max(50, (ayar.okuma_araligi_ms || 1000) - (Date.now() - t0))));
    }
  }
  durdur() { this.calisiyor = false; const c = this.client; this.client = null; kes(c); }
  async yaz(s, deger) {
    if (s.bit != null || s.alan === 'ir' || s.alan === 'di') throw new Error(`${s.kod}: ${H.ALAN_ADI[s.alan]}${s.bit != null ? ' içindeki bit' : ''} yazılamaz`);
    const kel = H.kelimeler(s, deger, { sira: this.sira });
    await this.islem(() => {
      const c = this.client; if (!c) throw new Error('PLC bağlı değil');
      if (s.alan === 'coil') return c.writeCoil(s.protokol, !!kel[0]);
      if (kel.length === 2 || ayar.tek_register_yazma === 'fc16') return c.writeRegisters(s.protokol, kel);
      return c.writeRegister(s.protokol, kel[0]);
    });
  }
}
plcler = ayar.plcler.map(t => new Plc(t));
// geri okuma denetimi ve panellere yayın: PLC döngülerinden bağımsız, saniyede bir (ilk PLC koparsa da sürer)
setInterval(() => { try { yazmaKontrol(); yayinla('degerler', anlikDurum()); } catch (e) { olay('hata', `Yayın hatası: ${e.message}`); } }, 1000);
const plcBul = ad => plcler.find(p => p.ad === ad);
function adresYaz(p) { const a = p.baslangic + ayar.adres_tabani, z = p.bitis - 1 + ayar.adres_tabani; return a === z ? `${a}` : `${a}–${z}`; }

function dagit(p, veri, simdi, plc) {
  for (const s of p.sinyaller) {
    const ofs = s.protokol - p.baslangic;
    const c = H.coz(s, veri.slice(ofs, ofs + s.uzunluk), { sira: plc.sira, bitSirasi: plc.bitSirasi });
    const o = degerler.get(s.kod);
    // parametre PLC ekranından (HMI) veya PLC programınca değiştiyse kayda geçer
    if (s.grup && s.yazma === 'evet' && o && o.kalite === 'iyi' && c.gecerli && o.deger !== c.deger && !bizimYazdik(s, c.deger))
      degisiklik({ kim: 'PLC / HMI', tur: 'parametre', kod: s.kod, onceki: o.deger, yeni: c.deger, mesaj: `${s.kod} PLC'de değişti: ${o.deger} → ${c.deger}${s.birim ? ' ' + s.birim : ''} (panel dışından)` });
    // "son değişim": dijitalde her değişim; analogda gürültü sayılmasın diye ölü bant (2 sayım ya da aralığın %0,5'i)
    const olu = s.tip === 'bool' || s.bit != null ? 0 : Math.max(2, s.min != null && s.max != null ? Math.abs((s.max - s.min) / s.olcek) * 0.005 : 0);
    const ref = o && o.refHam != null ? o.refHam : null;
    const yeni = !o || ref == null || c.ham == null || (olu ? Math.abs(c.ham - ref) >= olu : c.ham !== ref);
    degerler.set(s.kod, { deger: c.deger, ham: c.ham, kalite: c.gecerli ? 'iyi' : 'gecersiz', zaman: simdi, degisti: yeni ? simdi : o.degisti, refHam: yeni ? c.ham : ref, hata: '' });
  }
}
function isaretle(sinyaller, kalite, hata, simdi, plc) {
  if (plc && !plc.calisiyor) return;   // değiştirilen eski bağlantının geç gelen sonucu
  for (const s of sinyaller) { const o = degerler.get(s.kod) || {}; degerler.set(s.kod, { ...o, deger: null, kalite, hata, zaman: simdi }); }
}
function toplamBaglanti() {
  const b = plcler.map(p => p.baglanti), bagli = b.filter(x => x.durum === 'bagli').length;
  const ilk = b[0] || { durum: 'bekliyor' };
  return { durum: bagli === b.length ? 'bagli' : bagli ? 'kismen' : ilk.durum, hata: plcler.filter(p => p.baglanti.hata).map(p => `${p.ad}: ${p.baglanti.hata}`).join(' · '),
    sonTur: Math.max(0, ...b.map(x => x.sonTur || 0)) || null, turMs: Math.max(0, ...b.map(x => x.turMs || 0)), tur: ilk.tur || 0 };
}

/* ---------- yazma ---------- */
const yazmalar = new Map();     // kod → { istenen, zaman, durum, mesaj, kim }
const cozunurluk = s => s.tip === 'float32' ? (Math.abs(s.olcek) < 1 ? Math.abs(s.olcek) : 0.01) : s.tip === 'bool' ? 1 : Math.abs(s.olcek);
function bizimYazdik(s, deger) { const y = yazmalar.get(s.kod); return y && Date.now() - y.zaman < 20000 && Math.abs(y.istenen - deger) <= cozunurluk(s) / 2 + 1e-9; }

// Adres tabanı imzası (ayarlar.json "imza": { "kod": "SYS-IN-IMZA", "deger": 4242 }): PLC ekibinin sabit bir
// register'ı beklenen değeri okumuyorsa adres haritası kaymış olabilir (0/1 taban hatası geri okumayla yakalanmaz):
// o zaman hiçbir şey yazılmaz.
function imzaDurumu() {
  if (!ayar.imza || !ayar.imza.kod) return '';
  const d = degerler.get(ayar.imza.kod);
  if (!d || d.kalite !== 'iyi') return `Adres imzası (${ayar.imza.kod}) okunamıyor; harita doğrulanmadan yazılmaz`;
  if (d.deger !== ayar.imza.deger) return `Adres imzası tutmuyor (${ayar.imza.kod} = ${d.deger}, beklenen ${ayar.imza.deger}); adres tabanı veya harita yanlış olabilir, yazılmadı`;
  return '';
}
// Bütün yazmaların denetimi (yerel panel, bulut, reçete, program aynı kapıdan geçer)
function denetle(kod, deger, { adimDenetle = false, servis = false } = {}) {
  if (!ayar.yazma) return [403, { hata: 'Yazma kapalı: servis salt okunur. Açmak sahada yapılır (ayarlar.json "yazma": true veya YAZMA=acik).' }];
  const im = imzaDurumu(); if (im) return [409, { hata: im }];
  const s = harita.kodlar.get(kod);
  if (!s) return [404, { hata: `${kod} haritada yok` }];
  if (!(s.yazma === 'evet' || (servis && s.yazma === 'servis'))) return [403, { hata: `${kod} yazılabilir sinyaller listesinde değil` }];
  const plc = plcBul(plcAdi(s));
  if (!plc || plc.baglanti.durum !== 'bagli') return [503, { hata: `${kod}: PLC "${plcAdi(s)}" bağlı değil` }];
  const v = Number(typeof deger === 'string' ? deger.replace(',', '.') : deger);
  if (deger === '' || deger == null || !Number.isFinite(v)) return [400, { hata: `${kod}: değer sayı olmalı` }];
  if (s.tip === 'bool' && v !== 0 && v !== 1) return [400, { hata: `${kod}: 0 veya 1 olmalı` }];
  if (s.secenek && !s.secenek.some(o => o.v === v)) return [400, { hata: `${kod}: yalnız şu değerler yazılabilir: ${s.secenek.map(o => `${o.v} (${o.ad})`).join(', ')}` }];
  if ((s.min != null && v < s.min) || (s.max != null && v > s.max)) return [400, { hata: `${kod} için izin verilen aralık ${s.min}–${s.max}${s.birim ? ' ' + s.birim : ''}` }];
  const simdiki = degerler.get(kod);
  if (adimDenetle && s.adim && !(simdiki && simdiki.kalite === 'iyi')) return [409, { hata: `${kod}: şu anki değer okunamıyor; adım sınırı denetlenemediği için yazılmadı` }];
  if (adimDenetle && s.adim && Math.abs(v - simdiki.deger) > s.adim + 1e-9)
    return [400, { hata: `${kod}: bir seferde en çok ${s.adim}${s.birim ? ' ' + s.birim : ''} değiştirilebilir (şimdi ${simdiki.deger})` }];
  try { H.kelimeler(s, v); } catch (e) { return [400, { hata: e.message }]; }
  return [200, { s, v, plc, simdiki }];
}
async function yazKapi(kod, deger, { kim = 'saha', kaynak = 'saha', adimDenetle = false, servis = false, dosyaya = false, neden = '' } = {}) {
  const [d, r] = denetle(kod, deger, { adimDenetle, servis });
  if (d !== 200) return [d, r];
  const { s, v, plc, simdiki } = r;
  // Kod taşıyan komut registerı (2 = çalıştır, 6 = durdur) aynı kodla yeniden yazılır: register son komutu gösterir, cihazın o anki durumunu değil
  if (!s.secenek && simdiki && simdiki.kalite === 'iyi' && Math.abs(simdiki.deger - v) <= cozunurluk(s) / 2 + 1e-9) return [200, { atlandi: true, mesaj: 'PLC zaten bu değerde' }];
  try { await plc.yaz(s, v); }
  catch (e) {
    // zaman aşımında PLC yazmayı uygulamış olabilir: hata deme, geri okuyarak karar ver
    const belirsiz = e.name === 'TransactionTimedOutError';
    olay(belirsiz ? 'uyari' : 'hata', `${kod} ← ${v} ${belirsiz ? 'yanıtı gelmedi; geri okunarak doğrulanacak' : `yazılamadı: ${e.message}`}`);
    yazmalar.set(kod, { istenen: v, zaman: Date.now(), durum: belirsiz ? 'bekliyor' : 'hata', mesaj: belirsiz ? 'yanıt gelmedi, geri okunuyor' : e.message, kim });
    return [belirsiz ? 504 : 502, { hata: `${kod}: ${belirsiz ? 'PLC yanıt vermedi; değer geri okunarak doğrulanacak' : e.message}` }];
  }
  yazmalar.set(kod, { istenen: v, zaman: Date.now(), durum: 'bekliyor', mesaj: '', kim });
  // çalışan programın parametresine elle yazıldıysa program o parametreyi bırakır
  if (kim !== 'program') recete.elleIsaretle(kod.split('-')[0], kod, v, kim);
  const onceki = simdiki && simdiki.kalite === 'iyi' ? simdiki.deger : null;
  if (!dosyaya) olay('yazma', `${kod} ← ${v}${s.birim ? ' ' + s.birim : ''} · ${kim}${kaynak === 'bulut' ? ' (bulut)' : ''}`);
  degisiklik({ kim, kaynak, tur: dosyaya ? 'program-yazma' : 'yazma', kod, onceki, yeni: v, mesaj: `${kod}: ${onceki ?? '—'} → ${v}${s.birim ? ' ' + s.birim : ''}${neden ? ` (${neden})` : ''}` }, dosyaya);
  return [200, { tamam: true }];
}
// Toplu yazma: önce hepsi denetlenir; biri bile geçmezse hiçbiri yazılmaz.
async function topluYaz(liste, ops) {
  const girdiler = Object.entries(liste || {});
  if (!girdiler.length) return [400, { hata: 'Yazılacak değer yok' }];
  if (girdiler.length > 200) return [400, { hata: 'Bir seferde en çok 200 değer' }];
  const red = [];
  for (const [kod, v] of girdiler) { const [d, r] = denetle(kod, v, { adimDenetle: !!ops.adimDenetle }); if (d !== 200) red.push(r.hata); }
  if (red.length) return [400, { hata: red.slice(0, 5).join(' · '), hatalar: red }];
  const sonuc = {};
  for (const [kod, v] of girdiler) { const [d, r] = await yazKapi(kod, v, ops); sonuc[kod] = d < 300 ? (r.atlandi ? 'zaten' : 'yazildi') : r.hata; }
  const hata = Object.values(sonuc).filter(x => x !== 'yazildi' && x !== 'zaten');
  return [hata.length ? 207 : 200, { sonuc, hata: hata.length ? `${hata.length} değer yazılamadı: ${hata.slice(0, 3).join(' · ')}` : undefined }];
}

// PLC'nin geri bildirdiği (veya register'dan geri okunan) değer istenenle karşılaştırılır.
function yazmaKontrol() {
  const simdi = Date.now();
  for (const [kod, y] of yazmalar) {
    const s = harita.kodlar.get(kod);
    if (!s || y.durum === 'hata' || (y.durum === 'uygulandi' && simdi - y.zaman > 60000)) continue;
    const g = degerler.get(s.geri || s.kod);
    if (!g || g.kalite !== 'iyi' || g.zaman < y.zaman + 200) continue;
    const ayni = Math.abs(g.deger - y.istenen) <= cozunurluk(s) / 2 + 1e-9;
    if (ayni && y.durum !== 'uygulandi') { y.durum = 'uygulandi'; y.mesaj = ''; }
    else if (!ayni && simdi - y.zaman > 3000 && y.durum !== 'farkli' && y.durum !== 'uygulandi') {
      y.durum = 'farkli'; y.mesaj = `PLC ${g.deger}${s.birim ? ' ' + s.birim : ''} uyguluyor`;
      olay('uyari', `${kod}: istenen ${y.istenen}, PLC'nin uyguladığı ${g.deger} (PLC sınıra kırpmış veya reddetmiş olabilir)`);
    }
  }
}

// Watchdog: yazma açıksa bilgisayar her saniye SYS-OUT-HB'yi bir artırır (birden çok PLC varsa her birinin
// ...-SYS-OUT-HB sinyali). Sayaç yalnız servis gerçekten sağlıklıyken artar: o PLC'yi son 3 saniyede okuyabildiyse.
// Uzaktan kontrol buluttan istendiyse ve bulut 60 saniyedir yoksa sayaç durur: PLC güvenli moda (kendi programına) döner.
let hb = 0, uzaktanKaynak = null, hbDurdu = '';
setInterval(async () => {
  if (!ayar.yazma) return;
  const hedefler = harita.sinyaller.filter(s => /(^|-)SYS-OUT-HB$/.test(s.kod) && s.yazma === 'servis');
  if (!hedefler.length) return;
  const bulutYok = uzaktanKaynak === 'bulut' && bulut.durum !== 'kapali' && Date.now() - (bulut.son || 0) > 60000;
  if (bulutYok !== !!hbDurdu) { hbDurdu = bulutYok ? 'bulut' : ''; olay(bulutYok ? 'uyari' : 'bilgi', bulutYok ? 'Uzaktan kontrol buluttan istenmişti ve bulut 60 s\'dir yok: watchdog sayacı durduruldu, PLC kendi programına döner' : 'Bulut geri geldi: watchdog sayacı yeniden işliyor'); }
  if (bulutYok) return;
  hb = (hb + 1) & 0xffff;
  for (const s of hedefler) {
    const plc = plcBul(plcAdi(s));
    if (!plc || plc.baglanti.durum !== 'bagli' || Date.now() - plc.sonBasarili > 3000) continue;
    try { await plc.yaz(s, s.tip === 'bool' ? hb & 1 : hb); } catch (e) { /* bir sonraki saniye tekrar */ }
  }
}, 1000);

async function uzaktanIste(iste, kim = 'saha', kaynak = 'saha') {
  if (!ayar.yazma) return [403, { hata: 'Yazma kapalı: servis salt okunur.' }];
  const s = harita.kodlar.get('SYS-OUT-REQ');
  if (!s) return [404, { hata: 'SYS-OUT-REQ haritada yok' }];
  const plc = plcBul(plcAdi(s));
  if (!plc || plc.baglanti.durum !== 'bagli') return [503, { hata: 'PLC bağlı değil' }];
  // PLC yükselen kenarı bekler: istek zaten 1'de kaldıysa (ör. servis yeniden başladı) önce 0, sonra 1 yazılır
  try {
    if (iste) { await plc.yaz(s, 0); await new Promise(r => setTimeout(r, 1500)); }
    await plc.yaz(s, iste ? 1 : 0);
  } catch (e) { return [502, { hata: e.message }]; }
  uzaktanKaynak = iste ? kaynak : null;
  const m = iste ? 'Uzaktan kontrol istendi (SYS-OUT-REQ = 1)' : 'Uzaktan kontrol bırakıldı (SYS-OUT-REQ = 0)';
  olay('yazma', `${m} · ${kim}`); degisiklik({ kim, tur: 'uzaktan', mesaj: m });
  return [200, { tamam: true }];
}

/* ---------- bağlantı ayarları (panelden) ---------- */
function plcDogrula(liste) {
  if (!Array.isArray(liste) || !liste.length || liste.length > 8) return 'En az 1, en çok 8 PLC tanımlanır';
  const adlar = new Set();
  for (const [i, p] of liste.entries()) {
    const n = `PLC ${i + 1}`;
    if (!/^[A-Za-z0-9_-]{1,20}$/.test(p.ad || '')) return `${n}: ad 1–20 harf/rakam (boşluksuz) olmalı`;
    if (adlar.has(p.ad)) return `${n}: "${p.ad}" adı tekrar ediyor`; adlar.add(p.ad);
    const ip = /^(\d{1,3}\.){3}\d{1,3}$/.test(p.host || '');
    if (ip ? p.host.split('.').some(x => +x > 255) : !/^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/.test(p.host || '')) return `${n}: IP adresi geçersiz`;
    if (!(Number.isInteger(p.port) && p.port >= 1 && p.port <= 65535)) return `${n}: port 1–65535 olmalı`;
    if (!(Number.isInteger(p.birim_no) && p.birim_no >= 0 && p.birim_no <= 255)) return `${n}: birim no 0–255 olmalı`;
    if (!H.SIRALAR.includes(p.kelime_sirasi)) return `${n}: kelime sırası ${H.SIRALAR.join(', ')} olmalı`;
    if (!(Number.isInteger(p.azami_register) && p.azami_register >= 1 && p.azami_register <= 125)) return `${n}: bir istekte en çok register 1–125 olmalı`;
    if (!['lsb', 'siemens'].includes(p.bit_sirasi)) return `${n}: bit sırası lsb veya siemens olmalı`;
  }
  return null;
}
// Test adresi: haritadaki satır yeni adres tabanıyla yeniden çözülür (40001 yazımı tabandan etkilenmez)
function testAdresi(s, tabani) {
  const m = H.okuMetin(`kod;alan;adres;tip\nT;${{ coil: 'COIL', di: 'DI', ir: 'IR', hr: 'HR' }[s.alan]};${String(s.adres).split('.')[0]};${s.uzunluk === 2 ? 'uint32' : s.tip === 'bool' ? 'bool' : 'uint16'}`, { tabani });
  return m.sinyaller[0] ? m.sinyaller[0].protokol : null;
}
function testOku(c, s, prot) { return s.alan === 'coil' ? c.readCoils(prot, 1) : s.alan === 'di' ? c.readDiscreteInputs(prot, 1) : s.alan === 'ir' ? c.readInputRegisters(prot, s.uzunluk) : c.readHoldingRegisters(prot, s.uzunluk); }
const HATA_TR = { ECONNREFUSED: 'bağlantı reddedildi: bu IP\'de Modbus TCP portu açık değil (port yanlış ya da PLC\'de Modbus sunucusu kapalı)', EHOSTUNREACH: 'adrese ulaşılamıyor: bilgisayar PLC ağında değil ya da IP yanlış',
  ENETUNREACH: 'ağa ulaşılamıyor: ethernet bağlı değil ya da bilgisayarın IP ayarı PLC ağına uymuyor', ETIMEDOUT: 'zaman aşımı: PLC cevap vermiyor', ECONNRESET: 'PLC bağlantıyı kapattı (bağlantı sınırı dolmuş olabilir)' };
const hataTr = e => { const k = e && (e.code || (String(e.message).match(/E[A-Z]{4,}/) || [])[0]); return HATA_TR[k] ? `${HATA_TR[k]} (${k})` : e.message; };
function testSonuc(t, t0, s, e) {
  if (!e) return s ? { ad: t.ad, ok: true, ms: Date.now() - t0, mesaj: `Bağlandı ve ${s.kod} okundu` } : { ad: t.ad, ok: true, uyari: true, ms: Date.now() - t0, mesaj: 'Bağlandı ama haritada bu PLC\'ye ait sinyal yok; okuma denenmedi, birim no doğrulanmadı' };
  if (e.modbusCode) return { ad: t.ad, ok: true, ms: Date.now() - t0, uyari: true, mesaj: `Bağlandı; ama PLC ${s.kod} adresini reddetti (${e.message}). Adres haritası veya adres tabanı kontrol edilmeli` };
  return { ad: t.ad, ok: false, ms: Date.now() - t0, mesaj: `Bağlandı ama PLC cevap vermedi (${e.message}): birim no yanlış olabilir` };
}
// Yeni bir PLC tanımını dener ve haritadaki ilk sinyalini okur. Aynı IP ve porta zaten bağlıysak ikinci bağlantı açılmaz
// (bazı PLC'ler tek Modbus istemcisi kabul eder); deneme çalışan bağlantının sırasında yapılır.
async function plcDene(t, tabani, varsayilan) {
  const mevcut = plcler.find(p => p.host === t.host && p.port === t.port && p.baglanti.durum === 'bagli' && p.client);
  const s = harita.sinyaller.find(x => (x.plc || varsayilan) === t.ad);
  const prot = s ? testAdresi(s, tabani) : null, t0 = Date.now();
  if (mevcut && mevcut.birim_no === t.birim_no && tabani === ayar.adres_tabani && mevcut.ad === t.ad) return { ad: t.ad, ok: true, mesaj: 'Değişmedi; bağlantı çalışıyor' };
  if (mevcut) {
    try {
      await mevcut.islem(async () => {
        const c = mevcut.client; c.setID(t.birim_no);
        try { if (s && prot != null) await testOku(c, s, prot); } finally { c.setID(mevcut.birim_no); }
      });
      return testSonuc(t, t0, s);
    } catch (e) { return testSonuc(t, t0, s, e); }
  }
  const c = new ModbusRTU();
  try {
    await zamanli(c.connectTCP(t.host, { port: t.port }), 4000, 'bağlantı zaman aşımı: IP yanlış, PLC kapalı ya da bilgisayar PLC ağında değil');
    c.setID(t.birim_no); c.setTimeout(1500);
    if (!s || prot == null) return testSonuc(t, t0, null);
    try { await testOku(c, s, prot); return testSonuc(t, t0, s); } catch (e) { return testSonuc(t, t0, s, e); }
  } catch (e) { return { ad: t.ad, ok: false, ms: Date.now() - t0, mesaj: hataTr(e) }; }
  finally { kes(c); }
}
async function baglantiAyarla(b, kim) {
  const liste = (Array.isArray(b.plcler) ? b.plcler : []).map(p => ({ ad: String(p.ad || '').trim(), host: String(p.host || '').trim(), port: +p.port, birim_no: +p.birim_no,
    kelime_sirasi: p.kelime_sirasi || 'ABCD', azami_register: +(p.azami_register || 120), bit_sirasi: p.bit_sirasi || 'lsb' }));
  const h = plcDogrula(liste); if (h) return [400, { hata: h }];
  const tabani = b.adres_tabani == null ? ayar.adres_tabani : +b.adres_tabani;
  if (tabani !== 0 && tabani !== 1) return [400, { hata: 'Adres tabanı 0 veya 1' }];
  const aralik = b.okuma_araligi_ms == null ? ayar.okuma_araligi_ms : +b.okuma_araligi_ms;
  if (!(aralik >= 200 && aralik <= 60000)) return [400, { hata: 'Okuma aralığı 200–60000 ms' }];
  const sonuclar = [];
  for (const t of liste) sonuclar.push(await plcDene(t, tabani, liste[0].ad));
  const hepsi = sonuclar.every(x => x.ok);
  if (b.mod !== 'uygula') return [200, { deneme: true, sonuclar, hepsi }];
  if (!hepsi && !b.zorla) return [409, { hata: 'Bağlantı denemesi başarısız; eski ayarlar korunuyor', sonuclar }];
  const eski = ayar.plcler.map(p => `${p.ad} ${p.host}:${p.port}/${p.birim_no}`).join(', ') + ` · taban ${ayar.adres_tabani}`;
  const tabanDegisti = tabani !== ayar.adres_tabani;
  // önce diske: yazılamazsa çalışan ayar değişmez
  try { atomikYaz(path.join(VERI, 'baglanti.json'), JSON.stringify({ plcler: liste, adres_tabani: tabani, okuma_araligi_ms: aralik, kaydeden: kim, zaman: Date.now() }, null, 1)); }
  catch (e) { return [500, { hata: `Ayar diske yazılamadı (${e.message}); eski ayarlar korunuyor` }]; }
  ayar.plcler = liste; ayar.adres_tabani = tabani; ayar.okuma_araligi_ms = aralik;
  panelAyar = true;
  for (const p of plcler) p.durdur();
  plcler = liste.map(t => new Plc(t));
  degerler.clear();
  if (tabanDegisti) haritaYukle(false); else bloklariDagit();
  for (const p of plcler) p.dongu();
  const ozet = liste.map(p => `${p.ad} ${p.host}:${p.port}/${p.birim_no} ${p.kelime_sirasi}`).join(', ');
  olay('bilgi', `Bağlantı ayarları değişti (${kim}): ${ozet}, adres tabanı ${tabani}`);
  degisiklik({ kim, tur: 'baglanti', mesaj: `PLC bağlantıları: ${eski} → ${ozet} · taban ${tabani} · ${aralik} ms${!hepsi ? ' · deneme başarısızken zorla kaydedildi' : ''}` });
  if (ortamGecti.length) olay('uyari', `Servis ${ortamGecti.join(', ')} ortam değişkeniyle başlatıldı; yeniden başlatılırsa ortam değişkeni bu ayarın önüne geçer`);
  return [200, { tamam: true, sonuclar }];
}
// Yoklama: bir adresi okuyup bütün tip ve kelime sıralarıyla gösterir (PLC ekibiyle teyit için, salt okuma)
async function yokla(b) {
  const plc = plcBul(b.plc) || plcler[0];
  if (!plc || plc.baglanti.durum !== 'bagli') return [503, { hata: 'PLC bağlı değil' }];
  const adet = Math.min(16, Math.max(1, +b.adet || 2));
  const m = H.okuMetin(`kod;alan;adres\nYOKLA;${String(b.alan || '').replace(/[;\n]/g, '')};${String(b.adres || '').replace(/[;\n]/g, '')}`, { tabani: ayar.adres_tabani });
  if (!m.sinyaller.length) return [400, { hata: !b.alan && /^\d{1,4}$/.test(String(b.adres || '').trim()) ? `${b.adres} gibi kısa adreste alanı seçin (Holding, Input, Coil, Discrete) ya da 40101 gibi beş haneli yazın` : (m.hatalar[0] || 'Adres anlaşılmadı').replace(/^Satır \d+ \(YOKLA\): /, '').replace('alan sütunu boş', 'alan seçilmedi') }];
  const s = m.sinyaller[0];
  try {
    const r = await plc.islem(() => plc.oku({ alan: s.alan, baslangic: s.protokol, bitis: s.protokol + adet }));
    const veri = Array.from(r.data).slice(0, adet).map(x => typeof x === 'boolean' ? +x : x);
    return [200, { plc: plc.ad, alan: s.alan, protokol: s.protokol, adet, sira: plc.sira, ...(s.alan === 'coil' || s.alan === 'di' ? { bitler: veri } : H.yorumla(veri)) }];
  } catch (e) { return [e.modbusCode ? 400 : 502, { hata: `${e.message}${e.modbusCode === 2 ? ' (bu adres PLC\'de yok)' : ''}` }]; }
}

/* ---------- harita ve kural dosyası yönetimi (panelden) ---------- */
function yedekle(dosya, klasor) {
  const hedef = path.join(VERI, klasor); fs.mkdirSync(hedef, { recursive: true });
  const ad = `${path.basename(dosya, '.csv')}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`;
  try { fs.copyFileSync(dosya, path.join(hedef, ad)); } catch (e) { return null; }
  const liste = fs.readdirSync(hedef).filter(f => f.endsWith('.csv')).sort();
  for (const f of liste.slice(0, Math.max(0, liste.length - 30))) fs.unlinkSync(path.join(hedef, f));
  return ad;
}
function yedekler(klasor) { try { return fs.readdirSync(path.join(VERI, klasor)).filter(f => f.endsWith('.csv')).sort().reverse().map(f => ({ dosya: f, boyut: fs.statSync(path.join(VERI, klasor, f)).size })); } catch (e) { return []; } }
async function haritaKomut(b, kim) {
  const metin = String(b.csv || '');
  if (!metin.trim()) return [400, { hata: 'Harita metni boş' }];
  if (metin.length > 2e6) return [400, { hata: 'Harita çok büyük (en çok 2 MB)' }];
  const yeni = H.okuMetin(metin, { tabani: ayar.adres_tabani });
  const f = H.fark(harita.sinyaller, yeni.sinyaller);
  const varsayilan = plcler[0] && plcler[0].ad;
  const ozet = { sinyal: yeni.sinyaller.length, hatalar: yeni.hatalar, dosyaHata: yeni.hatalar.filter(h => !/^Satır \d+/.test(h)), uyarilar: yeni.uyarilar, eklenen: f.eklenen.slice(0, 300), silinen: f.silinen.slice(0, 300), degisen: f.degisen.slice(0, 300),
    sayilar: { eklenen: f.eklenen.length, silinen: f.silinen.length, degisen: f.degisen.length },
    okuma: plcler.map(p => ({ ad: p.ad, istek: H.bloklar(yeni.sinyaller.filter(s => (s.plc || varsayilan) === p.ad)).length })),
    tanimsizPlc: [...new Set(yeni.sinyaller.filter(s => s.plc && !plcBul(s.plc)).map(s => s.plc))] };
  if (b.mod !== 'uygula') return [200, { deneme: true, ...ozet }];
  if (!yeni.sinyaller.length) return [400, { hata: 'Haritada okunabilir sinyal yok; yüklenmedi', ...ozet }];
  const dosyaHata = yeni.hatalar.filter(h => !/^Satır \d+/.test(h));
  if (dosyaHata.length) return [409, { hata: `Dosya düzeyinde hata var, yüklenmedi: ${dosyaHata.join(' · ')}`, dosyaHata, ...ozet }];
  if (yeni.hatalar.length && !b.zorla) return [409, { hata: `${yeni.hatalar.length} hatalı satır var; düzeltin ya da "hatalı satırları atlayarak yükle" deyin`, ...ozet }];
  const yedek = yedekle(HARITA, 'harita-yedek');
  atomikYaz(HARITA, metin.endsWith('\n') ? metin : metin + '\n');
  haritaYukle(false);
  degisiklik({ kim, tur: 'harita', mesaj: `Adres haritası yüklendi: ${yeni.sinyaller.length} sinyal (${f.eklenen.length} yeni, ${f.degisen.length} değişen, ${f.silinen.length} silinen)${yeni.hatalar.length ? `, ${yeni.hatalar.length} hatalı satır atlandı` : ''}${yedek ? ` · eski harita yedeklendi: ${yedek}` : ''}` });
  return [200, { tamam: true, yedek, ...ozet }];
}
async function haritaGeri(b, kim) {
  const ad = path.basename(String(b.dosya || ''));
  const f = path.join(VERI, 'harita-yedek', ad);
  if (!ad.endsWith('.csv') || !fs.existsSync(f)) return [404, { hata: 'Yedek bulunamadı' }];
  return haritaKomut({ csv: fs.readFileSync(f, 'utf8'), mod: 'uygula', zorla: true }, `${kim} (yedekten: ${ad})`);
}

const alarm = new A.AlarmMotoru({ dizin: VERI, kayitDizini: KAYIT, olay });
let kurallar = { kurallar: [], hatalar: [], surum: 1, yuklendi: null };
let kuralMtime = 0;
function kurallariYukle(ilk) {
  try {
    const r = A.kurallariOku(fs.readFileSync(KURALLAR, 'utf8')); kuralMtime = fs.statSync(KURALLAR).mtimeMs;
    kurallar = { ...r, surum: kurallar.surum + 1, yuklendi: Date.now() };
    alarm.kurallariYukle(r.kurallar);
    olay(r.hatalar.length ? 'uyari' : 'bilgi', `Alarm kuralları ${ilk ? 'yüklendi' : 'yeniden yüklendi'}: ${r.kurallar.length} kural${r.hatalar.length ? `, ${r.hatalar.length} hatalı satır atlandı: ${r.hatalar.slice(0, 2).join(' · ')}` : ''}`);
  } catch (e) {
    olay('hata', `Alarm kuralları okunamadı (${path.basename(KURALLAR)}): ${e.message}${alarm.kurallarHazir ? '; eski kurallar kullanılıyor' : '; 10 s sonra yeniden denenecek'}`);
    if (!alarm.kurallarHazir) { clearTimeout(kurallariYukle.z); kurallariYukle.z = setTimeout(() => kurallariYukle(true), 10000); }
  }
  yayinla('kurallar', {});
}
async function kuralKomut(b, kim) {
  const metin = String(b.csv || '');
  if (!metin.trim() || metin.length > 5e5) return [400, { hata: 'Kural metni boş veya çok büyük' }];
  const r = A.kurallariOku(metin);
  const eslesme = r.kurallar.map(k => ({ kural: k.kural, sayi: k.tur === 'baglanti' ? plcler.filter(p => k.re.test(p.ad)).length : harita.sinyaller.filter(s => k.re.test(s.kod)).length }));
  const ozet = { kural: r.kurallar.length, hatalar: r.hatalar, eslesme, bos: eslesme.filter(x => !x.sayi).map(x => x.kural) };
  if (b.mod !== 'uygula') return [200, { deneme: true, ...ozet }];
  if (r.hatalar.length && !b.zorla) return [409, { hata: `${r.hatalar.length} hatalı satır var`, ...ozet }];
  const yedek = yedekle(KURALLAR, 'kural-yedek');
  atomikYaz(KURALLAR, metin.endsWith('\n') ? metin : metin + '\n');
  kurallariYukle(false);
  degisiklik({ kim, tur: 'kurallar', mesaj: `Alarm kuralları yüklendi: ${r.kurallar.length} kural${yedek ? ` · eski dosya yedeklendi: ${yedek}` : ''}` });
  return [200, { tamam: true, ...ozet }];
}

/* ---------- alarmlar ---------- */
alarm.dinleyici = () => { clearTimeout(alarm.yayZ); alarm.yayZ = setTimeout(() => yayinla('alarmlar', alarm.durum()), 100); };
setInterval(() => {
  try {
    alarm.degerlendir({ sinyaller: harita.sinyaller, deger: k => degerler.get(k), plcAdi, plcler: plcler.map(p => p.ad),
      plcDurum: ad => { const p = plcBul(ad); return p ? p.baglanti.durum : 'yok'; }, yazma: !!ayar.yazma, simdi: Date.now(), haritaHazir: !!harita.yuklendi,
      programSaat: u => { const p = recete.programlar[u]; return p && p.durum === 'calisiyor' ? (p.gecenMs || 0) / 3600000 : null; } });
  } catch (e) { olay('hata', `Alarm değerlendirme hatası: ${e.message}`); }
}, 1000);

/* ---------- reçeteler ve programlar ---------- */
const recete = new Receteler({ dizin: VERI, ornek: path.join(DIZIN, 'receteler.ornek.json'), olay, degisiklik: d => degisiklik(d) });
recete.dinleyici = () => yayinla('receteler', { ...recete.durum(), programlar: recete.programlar });
// reçetedeki bir parametre bu sınıfın ünitelerinde var mı, yazılabilir mi, aralıkta mı
function receteDogrula(sinif, anahtar, v) {
  const es = harita.sinyaller.filter(s => sinifAl(s.kod.split('-')[0]) === sinif && s.kod.slice(s.kod.indexOf('-') + 1) === anahtar);
  if (!es.length) return `${anahtar} bu sınıfın ünitelerinde haritada yok`;
  const s = es[0];
  if (s.yazma !== 'evet') return `${anahtar} yazılabilir değil`;
  if (s.secenek && !s.secenek.some(o => o.v === Number(v))) return `${anahtar} = ${v}; yalnız ${s.secenek.map(o => o.v).join(', ')} yazılabilir`;
  if ((s.min != null && v < s.min) || (s.max != null && v > s.max)) return `${anahtar} = ${v}; izin verilen ${s.min}–${s.max}${s.birim ? ' ' + s.birim : ''}`;
  return null;
}
async function receteKomut(b, kim, kaynak) {
  if (b.islem === 'kaydet') return recete.kaydet(b.recete || {}, kim, receteDogrula, receteEkDogrula, ifadeDogrula);
  if (b.islem === 'sil') return recete.sil(String(b.ad || ''), kim);
  if (b.islem === 'uygula') {   // bir adımın değerlerini tek seferde üniteye yaz (program başlatmadan)
    const r = recete.bul(String(b.ad || '')); if (!r) return [404, { hata: 'Reçete yok' }];
    const unite = String(b.unite || ''); if (sinifAl(unite) !== r.sinif) return [400, { hata: `Reçete ${r.sinif} sınıfı için; ${unite} uymaz` }];
    const p = recete.programlar[unite];
    if (p && (p.durum === 'calisiyor' || p.durum === 'duraklatildi')) return [409, { hata: `${unite} üzerinde program çalışıyor; önce durdurun` }];
    const a = r.adimlar[Math.max(0, Math.min(r.adimlar.length - 1, +b.adim || 0))];
    const liste = Object.fromEntries(Object.entries(a.degerler).map(([k, v]) => [`${unite}-${k}`, v]));
    const sonuc = await topluYaz(liste, { kim, kaynak, neden: `reçete "${r.ad}" v${r.surum}, adım "${a.ad}"` });
    if (sonuc[0] < 300) degisiklik({ kim, kaynak, tur: 'recete', unite, mesaj: `${unite}: "${r.ad}" v${r.surum} adım "${a.ad}" değerleri yazıldı` });
    return sonuc;
  }
  return [400, { hata: 'islem: kaydet, sil veya uygula' }];
}
async function programKomut(b, kim) {
  const unite = String(b.unite || '');
  if (!/^[A-Z]{1,4}\d{1,3}$/.test(unite)) return [400, { hata: 'Ünite gerekli' }];
  if (b.islem === 'baslat') {
    if (!ayar.yazma) return [403, { hata: 'Yazma kapalı: program PLC\'ye yazamaz. Yazma sahada açılır.' }];
    const r = recete.bul(String(b.recete || ''));
    if (r) for (const a of r.adimlar) for (const [k, v] of Object.entries(a.degerler)) { const h = receteDogrula(r.sinif, k, v); if (h) return [400, { hata: `Reçete haritayla uyuşmuyor: ${h}` }]; }
    const sonuc = recete.baslat(unite, String(b.recete || ''), b.adim, kim, b.parti);
    if (sonuc[0] === 200) alarm.blokla(unite, false, 'program başladı', 'servis');
    return sonuc;
  }
  if (b.islem === 'birak') return recete.birak(unite, String(b.kod || ''), kim);
  return recete.kontrol(unite, String(b.islem || ''), kim);
}
let programTurda = false;
setInterval(async () => {
  if (programTurda) return; programTurda = true;
  try {
    await recete.tur({ deger: k => degerler.get(k), cozunurluk: k => { const s = harita.kodlar.get(k); return s ? cozunurluk(s) : 0.1; },
      // tamsayı ve dar aralıklı parametreler (etap no, mod, dakika) sayı kodudur: rampa yapılmaz
      rampali: k => { const s = harita.kodlar.get(k); return !!s && s.tip !== 'bool' && !s.secenek && !(Math.abs(s.olcek) >= 1 && s.tip !== 'float32' && s.max - s.min <= 10); },
      yaz: (kod, v) => yazKapi(kod, v, { kim: 'program', kaynak: 'saha', dosyaya: true }),
      tut: programTut, kosul: ifadeDegerlendir, yazma: k => yazmalar.get(k), alarm: (id, v, a) => alarm.harici(id, v, a || {}) });
  } catch (e) { olay('hata', `Program yürütücü hatası: ${e.message}`); }
  finally { programTurda = false; }
}, +(env.PROGRAM_ARALIGI_MS || 15000));

// Program neden ilerleyemez: yazma kapalı, ünitenin PLC'si yok, pano Manuel, acil stop
function programTut(u) {
  if (!ayar.yazma) return 'yazma kapalı';
  if (imzaDurumu()) return imzaDurumu();
  const s = harita.sinyaller.find(x => x.kod.startsWith(u + '-')); const plc = s && plcBul(plcAdi(s));
  if (!plc || plc.baglanti.durum !== 'bagli') return 'ünitenin PLC\'si bağlı değil';
  const auto = degerler.get(`${u}-IN-AUTO`); if (auto && auto.kalite === 'iyi' && auto.deger === 0) return 'pano anahtarı Manuel';
  const es = degerler.get('SYS-IN-ESTOP'); if (es && es.kalite === 'iyi' && es.deger === 1) return 'acil stop basılı';
  return '';
}
// Adım koşulları: "{u}-IN-T[1-4] >= 57 & {u}-IN-O1 > 10" → desene uyan bütün sinyaller sağlamalı (en soğuk prob bile 57)
const glob = g => new RegExp('^' + g.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
function ifadeCoz(ifade) {
  const terimler = [];
  for (const p of String(ifade).split('&').map(x => x.trim()).filter(Boolean)) {
    const x = p.match(/^([A-Za-z0-9_.{}\-?*\[\]]+)\s*(>=|<=|!=|=|>|<)\s*(-?[\d.,]+)$/);
    if (!x) return { hata: `"${p}" anlaşılmadı (ör. {u}-IN-T[1-4] >= 57)` };
    terimler.push({ desen: x[1], op: x[2], deger: Number(x[3].replace(',', '.')) });
  }
  return terimler.length ? { terimler } : { hata: 'koşul boş' };
}
function ifadeDegerlendir(u, ifade) {
  const c = ifadeCoz(ifade); if (c.hata) return null;
  for (const t of c.terimler) {
    const re = glob(t.desen.replace(/\{u\}/g, u));
    const v = harita.sinyaller.filter(s => re.test(s.kod)).map(s => degerler.get(s.kod)).filter(d => d && d.kalite === 'iyi' && d.deger != null).map(d => d.deger);
    if (!v.length) return null;
    if (!v.every(x => t.op === '>=' ? x >= t.deger : t.op === '<=' ? x <= t.deger : t.op === '>' ? x > t.deger : t.op === '<' ? x < t.deger : t.op === '=' ? x === t.deger : x !== t.deger)) return false;
  }
  return true;
}
function ifadeDogrula(sinif, ifade) {
  const c = ifadeCoz(ifade); if (c.hata) return `koşul ${c.hata}`;
  const u = [...new Set(harita.sinyaller.map(s => s.kod.split('-')[0]))].find(x => sinifAl(x) === sinif);
  for (const t of c.terimler) if (!harita.sinyaller.some(s => glob(t.desen.replace(/\{u\}/g, u || '')).test(s.kod))) return `koşuldaki "${t.desen}" haritada hiçbir sinyale uymuyor`;
  return null;
}
// Reçete bütün olarak: sınır çiftleri ters olmasın, rampalı adımlarda ısınma/soğuma hızı sınırı aşılmasın
const RAMPA_SINIRI = { 'PAR-T-KOMPOST': { isinma: 1.5, sogutma: 2 }, ...(ayar.rampa_sinirlari || {}) };
function receteEkDogrula(sinif, adimlar) {
  const h = [], etkin = {};
  adimlar.forEach((a, i) => {
    const onceki = { ...etkin }; Object.assign(etkin, a.degerler);
    for (const k of Object.keys(etkin)) {
      const m = k.match(/^(.*)-(MIN|ALT)$/); if (!m) continue;
      const es = etkin[`${m[1]}-${m[2] === 'MIN' ? 'MAX' : 'UST'}`];
      if (es != null && etkin[k] > es) h.push(`Adım ${i + 1}: ${k} (${etkin[k]}) ${m[1]}-${m[2] === 'MIN' ? 'MAX' : 'UST'} (${es}) değerinden büyük`);
    }
    if (etkin['PAR-T-ALT'] != null && etkin['PAR-T-HEDEF'] != null && etkin['PAR-T-ALT'] > etkin['PAR-T-HEDEF']) h.push(`Adım ${i + 1}: alt limit hedeften büyük`);
    if (etkin['PAR-T-UST'] != null && etkin['PAR-T-HEDEF'] != null && etkin['PAR-T-UST'] < etkin['PAR-T-HEDEF']) h.push(`Adım ${i + 1}: üst limit hedeften küçük`);
    if (a.rampa && a.saat > 0) for (const [k, sn] of Object.entries(RAMPA_SINIRI)) {
      if (a.degerler[k] == null || onceki[k] == null) continue;
      const hiz = (a.degerler[k] - onceki[k]) / a.saat;
      if (hiz > sn.isinma) h.push(`Adım ${i + 1}: ${k} saatte ${hiz.toFixed(2)} artıyor (en çok ${sn.isinma}); süreyi uzatın`);
      if (-hiz > sn.sogutma) h.push(`Adım ${i + 1}: ${k} saatte ${(-hiz).toFixed(2)} düşüyor (en çok ${sn.sogutma}); süreyi uzatın`);
    }
  });
  return h;
}

/* ---------- geçmiş (trend) ---------- */
// Günlük değer dosyası ~30 MB; satırı JSON olarak çözmek yerine yalnız istenen kodlar aranır, dosyalar arasında
// olay döngüsüne nefes aldırılır (PLC okuması beklemesin). Eski günler .gz olarak durur.
async function gecmis(b) {
  const kodlar = (Array.isArray(b.kodlar) ? b.kodlar : []).map(String).filter(k => harita.kodlar.has(k)).slice(0, 8);
  if (!kodlar.length) return [400, { hata: 'En az bir geçerli kod' }];
  const saat = Math.min(24 * 7, Math.max(1, +b.saat || 24)), bas = Date.now() - saat * 3600000, satirlar = [];
  const re = kodlar.map(k => new RegExp(`"${k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}":(-?[\\d.eE+-]+|null)`));
  for (let t = bas; t <= Date.now() + 86400000; t += 86400000) {
    const f = path.join(KAYIT, `degerler-${gun(t)}.jsonl`);
    let m;
    try { m = await fs.promises.readFile(f, 'utf8'); }
    catch (e) { try { m = (await util.promisify(zlib.gunzip)(await fs.promises.readFile(f + '.gz'))).toString('utf8'); } catch (e2) { continue; } }
    for (const l of m.split('\n')) {
      const z = Date.parse(l.slice(6, 30)); if (!(z >= bas)) continue;
      satirlar.push([z, ...re.map(r => { const x = l.match(r); return x && x[1] !== 'null' ? +x[1] : null; })]);
    }
    await new Promise(r => setImmediate(r));
  }
  satirlar.sort((a, c) => a[0] - c[0]);
  const adim = Math.ceil(satirlar.length / 1500);
  return [200, { kodlar, satirlar: adim > 1 ? satirlar.filter((_, i) => i % adim === 0) : satirlar }];
}

/* ---------- komutlar: yerel panel ve buluttan gelen her istek buradan geçer ---------- */
const KOMUTLAR = {
  yaz: (b, k, kay) => yazKapi(String(b.kod || ''), b.deger, { kim: k, kaynak: kay, adimDenetle: true }),
  uzaktan: (b, k, kay) => uzaktanIste(!!b.iste, k, kay),
  'toplu-yaz': (b, k, kay) => topluYaz(b.degerler, { kim: k, kaynak: kay, adimDenetle: true, neden: String(b.neden || '').slice(0, 100) }),
  not: (b, k, kay) => {
    const u = String(b.unite || ''), m = String(b.metin || '').trim().slice(0, 500);
    if (!/^[A-Z]{1,4}\d{1,3}$/.test(u) || m.length < 2) return [400, { hata: 'Ünite ve not gerekli' }];
    degisiklik({ kim: k, kaynak: kay, tur: 'not', unite: u, mesaj: `${u}: ${m}` }); return [200, { tamam: true }];
  },
  'oneri-karar': (b, k, kay) => oneriKarar(b, k, kay),
  baglanti: (b, k) => baglantiAyarla(b, k),
  yokla: b => yokla(b),
  harita: (b, k) => haritaKomut(b, k),
  'harita-indir': () => { try { return [200, { csv: fs.readFileSync(HARITA, 'utf8'), dosya: path.basename(HARITA) }]; } catch (e) { return [500, { hata: e.message }]; } },
  'harita-yedekler': () => [200, { yedekler: yedekler('harita-yedek') }],
  'harita-geri': (b, k) => haritaGeri(b, k),
  kurallar: (b, k) => kuralKomut(b, k),
  'kurallar-indir': () => { try { return [200, { csv: fs.readFileSync(KURALLAR, 'utf8'), dosya: path.basename(KURALLAR) }]; } catch (e) { return [200, { csv: A.BASLIK.join(';') + '\n', dosya: path.basename(KURALLAR) }]; } },
  'alarm-onayla': (b, k) => { const n = alarm.onayla(String(b.id || ''), k); return n ? [200, { tamam: true, sayi: n }] : [404, { hata: 'Onaylanacak alarm yok' }]; },
  'alarm-raf': (b, k) => {
    const dk = +b.dakika, neden = String(b.neden || '').trim().slice(0, 200);
    if (!(dk >= 5 && dk <= 1440)) return [400, { hata: 'Raf süresi 5 dk – 24 saat' }];
    if (neden.length < 3) return [400, { hata: 'Rafa kaldırma nedeni yazın' }];
    return alarm.rafa(String(b.id || ''), dk, neden, k) ? [200, { tamam: true }] : [404, { hata: 'Alarm yok' }];
  },
  'alarm-raftan': (b, k) => alarm.raftan(String(b.id || ''), k) ? [200, { tamam: true }] : [404, { hata: 'Rafta alarm yok' }],
  'alarm-blok': (b, k) => {
    const u = String(b.unite || ''), neden = String(b.neden || '').trim().slice(0, 200);
    if (!/^[A-Z]{1,4}\d{1,3}$/.test(u)) return [400, { hata: 'Ünite gerekli' }];
    if (b.blok && neden.length < 3) return [400, { hata: 'Blokaj nedeni yazın (ör. bunker boş)' }];
    alarm.blokla(u, !!b.blok, neden, k, +b.saat || 24); return [200, { tamam: true }];
  },
  recete: (b, k, kay) => receteKomut(b, k, kay),
  program: (b, k) => programKomut(b, k),
  gecmis: b => gecmis(b),
  uretim: (b, k, kay) => uretimKomut(b, k, kay),
};
// Sahada onay: yazma açıkken buluttan gelen ve yazma kapısının kendisini değiştiren istekler (PLC adresi, yazılabilir
// satırlar veya sınırları, uzaktan kontrol isteği) hemen uygulanmaz; sahadaki yerel panelde onay bekler. Yazma kapalıyken
// bu değişiklikler PLC'ye hiçbir şey yazdıramayacağı için doğrudan uygulanır.
let oneriler = (K.oku(path.join(VERI, 'oneriler.json'), m => olay('hata', m)).veri || []).filter(o => Date.now() - o.t < 86400000);
let oneriSurum = 1;
const onerilerYaz = () => { try { atomikYaz(path.join(VERI, 'oneriler.json'), JSON.stringify(oneriler)); } catch (e) { olay('hata', `Öneriler yazılamadı: ${e.message}`); } oneriSurum++; yayinla('oneriler', oneriler); };
const ZARF_ALAN = ['alan', 'adres', 'tip', 'olcek', 'ofset', 'yazma', 'min', 'max', 'adim', 'plc', 'geri', 'secenekler'];
function haritaZarfi(yeniSinyaller) {
  const f = H.fark(harita.sinyaller, yeniSinyaller), eski = harita.kodlar, yeni = new Map(yeniSinyaller.map(s => [s.kod, s])), etki = [];
  for (const k of f.eklenen) if (yeni.get(k).yazma) etki.push(`${k} yazılabilir olarak ekleniyor`);
  for (const d of f.degisen) { const e = eski.get(d.kod), y = yeni.get(d.kod); if ((e && e.yazma) || (y && y.yazma)) { const a = d.alanlar.filter(x => ZARF_ALAN.includes(x.alan)); if (a.length) etki.push(`${d.kod}: ${a.map(x => `${x.alan} ${x.eski}→${x.yeni}`).join(', ')}`); } }
  for (const k of f.silinen) if (eski.get(k) && eski.get(k).yazma) etki.push(`${k} (yazılabilir) siliniyor`);
  return etki;
}
function zarfEtkisi(tur, b) {
  if (tur === 'baglanti' && b.mod === 'uygula') return ['PLC bağlantı ayarları (IP, port, birim, kelime sırası)'];
  if (tur === 'uzaktan' && b.iste) return ['PLC uzaktan kontrole alınacak (SYS-OUT-REQ)'];
  if (tur === 'harita' && b.mod === 'uygula') return haritaZarfi(H.okuMetin(String(b.csv || ''), { tabani: ayar.adres_tabani }).sinyaller);
  if (tur === 'harita-geri') return ['Adres haritası yedekten geri yüklenecek'];
  return [];
}
function oneriKarar(b, kim, kaynak) {
  if (kaynak !== 'saha') return [403, { hata: 'Öneriler yalnız sahadaki yerel panelden onaylanır' }];
  const o = oneriler.find(x => x.id === b.id); if (!o) return [404, { hata: 'Öneri yok ya da süresi doldu' }];
  oneriler = oneriler.filter(x => x !== o); onerilerYaz();
  if (b.karar === 'onay' && (o.tur === 'harita' || o.tur === 'harita-geri') && o.haritaSurum !== harita.surum) {
    degisiklik({ kim, tur: 'oneri', mesaj: `Buluttan gelen "${o.tur}" isteği (${o.kim}) uygulanmadı: harita o zamandan beri değişti; yeniden gönderilmeli` });
    return [409, { hata: 'Harita öneri gönderildikten sonra değişti; eski haritayla üzerine yazılmasın diye uygulanmadı. Buluttan yeniden gönderin.' }];
  }
  if (b.karar !== 'onay') { degisiklik({ kim, tur: 'oneri', mesaj: `Buluttan gelen "${o.tur}" isteği (${o.kim}) sahada reddedildi` }); return [200, { tamam: true, reddedildi: true }]; }
  degisiklik({ kim, tur: 'oneri', mesaj: `Buluttan gelen "${o.tur}" isteği (${o.kim}) sahada onaylandı: ${o.etki.slice(0, 3).join(' · ')}` });
  return komutIsle(o.tur, o.govde, `${o.kim} · sahada onaylayan: ${kim}`, 'bulut', { onayli: true });
}
async function komutIsle(tur, b, kim, kaynak, { onayli = false } = {}) {
  const f = Object.prototype.hasOwnProperty.call(KOMUTLAR, tur) ? KOMUTLAR[tur] : null;
  if (!f) return [400, { hata: `Bilinmeyen komut: ${tur}` }];
  if (kaynak === 'bulut' && ayar.yazma && !onayli) {
    const etki = zarfEtkisi(tur, b || {});
    if (etki.length) {
      const o = { id: require('crypto').randomUUID(), tur, govde: b, kim: String(kim).slice(0, 40), t: Date.now(), etki: etki.slice(0, 50), haritaSurum: harita.surum };
      oneriler.push(o); if (oneriler.length > 20) oneriler.shift(); onerilerYaz();
      olay('uyari', `Buluttan "${tur}" isteği (${o.kim}) sahada onay bekliyor: ${etki.slice(0, 2).join(' · ')}`);
      return [202, { onayBekliyor: true, mesaj: 'Yazma açıkken bu değişiklik yazma kapısını etkiliyor; sahadaki yerel panelde (Bağlantı sayfası) onaylanınca uygulanır', etki: etki.slice(0, 20) }];
    }
  }
  try { return await f(b || {}, String(kim || 'saha').slice(0, 40), kaynak); }
  catch (e) { olay('hata', `${tur} komutu hata verdi: ${e.message}`); return [500, { hata: e.message }]; }
}

/* ---------- kayıt ---------- */
setInterval(() => {
  if (!plcler.some(p => p.baglanti.durum === 'bagli')) return;
  const d = {};
  for (const [k, v] of degerler) d[k] = v.kalite === 'iyi' ? v.deger : null;
  ekle(`degerler-${gun(Date.now())}.jsonl`, JSON.stringify({ t: new Date().toISOString(), d }) + '\n');
}, (ayar.kayit_araligi_s || 60) * 1000);

// Dakikalık ölçüm özeti (AI/ML ve bulut veritabanı için): her sinyal saniyede bir örneklenir; dakika sonunda ünite
// başına bir satır yazılır: d = ortalama, m = [en düşük, en yüksek] (yalnız dakika içinde değiştiyse), n = örnek sayısı.
const dakika = new Map(); let dakikaBas = Math.floor(Date.now() / 60000) * 60000;
const yuvarla = x => Math.round(x * 1000) / 1000;
function olcumYaz(t) {
  const u = new Map();
  for (const [kod, a] of dakika) {
    const un = kod.split('-')[0]; let r = u.get(un); if (!r) u.set(un, r = { t: new Date(t).toISOString(), u: un, n: 0, d: {} });
    r.d[kod] = yuvarla(a.s / a.n); if (a.mx - a.mn > 1e-9) (r.m || (r.m = {}))[kod] = [yuvarla(a.mn), yuvarla(a.mx)]; if (a.n > r.n) r.n = a.n;
  }
  if (u.size) ekle(`olcum-${gun(t)}.jsonl`, [...u.values()].map(r => JSON.stringify(r)).join('\n') + '\n');
}
setInterval(() => {
  const simdi = Date.now(), bas = Math.floor(simdi / 60000) * 60000;
  if (bas !== dakikaBas) { olcumYaz(dakikaBas); dakika.clear(); dakikaBas = bas; }
  for (const [kod, v] of degerler) {
    if (v.kalite !== 'iyi' || v.deger == null || simdi - v.zaman > 3000) continue;
    const x = Number(v.deger); if (!Number.isFinite(x)) continue;
    const a = dakika.get(kod); if (!a) dakika.set(kod, { s: x, n: 1, mn: x, mx: x }); else { a.s += x; a.n++; if (x < a.mn) a.mn = x; if (x > a.mx) a.mx = x; }
  }
}, 1000);

// Bakım: dünkü ve daha eski değer dosyaları sıkıştırılır (~10 kat küçülür), süresi dolan günlükler silinir.
// Değerler kayit_saklama_gun (365), olay/alarm/değişiklik günlükleri 3 yıl saklanır.
async function bakim() {
  const bugun = gun(Date.now()), simdi = Date.now();
  const sakla = (ayar.kayit_saklama_gun || 365) * 86400000, uzun = 3 * 365 * 86400000;
  let dosyalar; try { dosyalar = await fs.promises.readdir(KAYIT); } catch (e) { return; }
  for (const f of dosyalar) {
    const m = f.match(/^(degerler|olcum|olaylar|alarmlar|degisiklikler)-(\d{4}-\d{2}(?:-\d{2})?)\.(jsonl|log)(\.gz)?$/); if (!m) continue;
    const tarih = Date.parse(m[2].length === 7 ? m[2] + '-28' : m[2]), tam = path.join(KAYIT, f);
    try {
      if (simdi - tarih > (m[1] === 'degerler' ? sakla : uzun)) { await fs.promises.unlink(tam); continue; }
      if ((m[1] === 'degerler' || m[1] === 'olcum') && !m[4] && m[2] < bugun) {
        await util.promisify(require('stream').pipeline)(fs.createReadStream(tam), zlib.createGzip(), fs.createWriteStream(tam + '.gz.tmp'));
        await fs.promises.rename(tam + '.gz.tmp', tam + '.gz'); await fs.promises.unlink(tam);
      }
    } catch (e) { olay('uyari', `Kayıt bakımı: ${f}: ${e.message}`); }
  }
}
setTimeout(() => bakim().catch(() => {}), 30000);
setInterval(() => bakim().catch(() => {}), 6 * 3600000);

/* ---------- bulut bağlantısı ----------
   Saha bilgisayarı buluta kendisi bağlanır (tesise dışarıdan port açılmaz). Her saniye değerleri gönderir,
   buluttaki panelin kuyruğa koyduğu komutları alır. Komutlar yerel panelden gelenlerle aynı kapıdan geçer.
   Eski komut uygulanmaz (10 s; bağlantı/harita gibi uzun işlerde 30 s). Yavaş değişen veriler (harita,
   reçeteler, alarmlar, kayıt) yalnız sürümü değişince ve bulut isteyince gider. */
const bulut = { durum: BULUT && EDGE_TOKEN ? 'bekliyor' : 'kapali', hata: '', son: 0 };
const bulutSonuclar = [];
let senkteMi = false, hemenSenk = false, bulutIste = ['harita', 'alarmlar', 'kurallar', 'receteler', 'degisiklikler', 'uretim'];
const aktarim = new Aktarim({ kayitDizini: KAYIT, veriDizini: VERI, olay });
let bulutDb = false;   // bulutta veritabanı var mı (son cevaptan)
const UZUN = new Set(['baglanti', 'harita', 'harita-geri', 'kurallar', 'toplu-yaz', 'recete', 'gecmis']);
const gorulenKomut = new Set();
let komutZinciri = Promise.resolve();
async function komutCalistir(k) {
  // aynı komut iki kez gelirse (ör. iki saha bilgisayarı aynı anahtarla) bir kez uygulanır
  if (gorulenKomut.has(k.id)) return; gorulenKomut.add(k.id); if (gorulenKomut.size > 1000) gorulenKomut.delete(gorulenKomut.values().next().value);
  let sonuc;
  const sinir = UZUN.has(k.tur) ? 30000 : 10000;
  if (!(k.yas_ms < sinir)) sonuc = [410, { hata: 'Komut çok eski; uygulanmadı' }];
  else sonuc = await komutIsle(k.tur, k.govde || {}, k.kim || 'bulut', 'bulut');
  if (sonuc[0] >= 400) olay('uyari', `Buluttan gelen komut reddedildi (${k.tur}${k.govde && k.govde.kod ? ' ' + k.govde.kod : ''}, ${k.kim || '?'}): ${sonuc[1].hata}`);
  bulutSonuclar.push({ id: k.id, kod: sonuc[0], yanit: sonuc[1] });
  hemenSenk = true;
}
function yavas(ad) {
  if (ad === 'oneriler') return oneriler.map(({ govde, ...o }) => o);
  if (ad === 'harita') return haritaOzet();
  if (ad === 'alarmlar') return alarm.durum();
  if (ad === 'kurallar') return kuralOzet();
  if (ad === 'receteler') return { ...recete.durum(), programlar: recete.programlar };
  if (ad === 'degisiklikler') return { surum: degSurum, liste: degisiklikler.slice(0, 200) };
  if (ad === 'uretim') return { surum: uretim.surum, liste: uretim.liste };
  return undefined;
}
const surumler = () => ({ harita: harita.surum, alarmlar: alarm.surum, kurallar: kurallar.surum, receteler: recete.surum, degisiklikler: degSurum, oneriler: oneriSurum, uretim: uretim.surum });
// Değerler buluta fark olarak gider (yalnız değişenler); tam liste 5 dakikada bir, bulut isteyince ve hatadan sonra.
// 1000 sinyalin tamamı saniyede ~50 KB, günde ~4 GB eder; tesisin interneti mobil hat olabilir.
const gonderilen = new Map();   // kod → bulutun aldığı son değer (JSON)
let tamGonder = true, sonTam = 0;
function anlikFark() {
  const a = anlikDurum(), tam = tamGonder || Date.now() - sonTam > 300000, d = {}, yeni = [];
  for (const [k, v] of Object.entries(a.d)) { const j = JSON.stringify(v); if (tam || gonderilen.get(k) !== j) { d[k] = v; yeni.push([k, j]); } }
  return { anlik: { ...a, d, tam }, yeni, tam };
}
async function senk() {
  if (senkteMi) return; senkteMi = true;
  const olaylarGiden = bulutOlaylar.splice(0), sonuclarGiden = bulutSonuclar.splice(0), istenen = bulutIste;
  const fark = anlikFark();
  try {
    const govde = { ayar: ayarOzet(), anlik: fark.anlik, olaylar: olaylarGiden, sonuclar: sonuclarGiden, surumler: surumler(), ek: {} };
    Object.assign(govde, aktarim.paket(bulutDb, uretim.liste.filter(k => k.seq == null)) || {});
    for (const ad of istenen) { const v = yavas(ad); if (v !== undefined) govde.ek[ad] = v; }
    const sikistirilmis = await util.promisify(zlib.gzip)(Buffer.from(JSON.stringify(govde)));
    const r = await fetch(`${BULUT}/api/edge/senk`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip', Authorization: `Bearer ${EDGE_TOKEN}` }, body: sikistirilmis, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}${r.status === 401 ? ' (EDGE_TOKEN yanlış)' : ''}`);
    const j = await r.json();
    if (fark.tam) { gonderilen.clear(); sonTam = Date.now(); }
    for (const [k, v] of fark.yeni) gonderilen.set(k, v);
    tamGonder = Array.isArray(j.iste) && j.iste.includes('anlik');
    bulutIste = Array.isArray(j.iste) ? j.iste.filter(x => x !== 'anlik') : [];
    if (bulut.durum !== 'bagli') olay('bilgi', `Buluta bağlanıldı: ${BULUT}`);
    bulut.durum = 'bagli'; bulut.hata = ''; bulut.son = Date.now();
    if (!!j.db !== bulutDb) { bulutDb = !!j.db; olay('bilgi', bulutDb ? 'Bulut veritabanı açık: ölçüm, olay ve üretim kayıtları aktarılıyor' : 'Bulutta veritabanı yok: kayıtlar sahada birikiyor'); if (!bulutDb) aktarim.hata(); }
    aktarim.onay(j);
    let yeni = 0;
    for (const k of j.uretimYeni || []) { if (U.bicimli(k) && Number.isFinite(k.seq)) { if (uretimEkle(k)) yeni++; if (k.seq > aktarim.uretimSeq) aktarim.uretimSeq = k.seq; } }
    if ((j.uretimYeni || []).length) aktarim.kaydet();
    if (yeni) olay('bilgi', `Buluttan ${yeni} üretim kaydı geldi`);
    // komutlar sırayla çalışır (iki bağlantı değişikliği gönderildiği sırayla uygulanır)
    for (const k of j.komutlar || []) komutZinciri = komutZinciri.then(() => komutCalistir(k)).catch(e => olay('hata', `Komut hatası: ${e.message}`));
  } catch (e) {
    bulutOlaylar.unshift(...olaylarGiden); bulutSonuclar.unshift(...sonuclarGiden); aktarim.hata();
    if (bulutOlaylar.length > 200) bulutOlaylar.splice(0, bulutOlaylar.length - 200);
    if (bulut.durum !== 'hata' || bulut.hata !== e.message) { bulut.durum = 'hata'; bulut.hata = e.message; olay('hata', `Buluta ulaşılamadı: ${e.message} · kontrol sahada sürüyor`); }
    // bulut neyi kaçırdıysa bir sonraki cevabında kendisi ister; burada her şeyi yeniden göndermek zayıf hatta senkronu kilitler
  } finally { senkteMi = false; }
}
if (BULUT && EDGE_TOKEN) {
  (function bulutDongu() { senk().finally(() => { const h = hemenSenk; hemenSenk = false; setTimeout(bulutDongu, h ? 50 : 1000); }); })();
}

/* ---------- durum ---------- */
function anlikDurum() {
  const d = {};
  for (const [k, v] of degerler) d[k] = [v.deger, v.ham, v.kalite, v.degisti, v.hata || ''];
  return { t: Date.now(), baglanti: toplamBaglanti(), plcDurum: plcler.map(p => ({ ad: p.ad, host: p.host, port: p.port, birim_no: p.birim_no, kelime_sirasi: p.sira, ...p.baglanti })),
    d, yazmalar: Object.fromEntries(yazmalar), programlar: recete.ozet(), alarmSayisi: alarmSayisi(), ag: ag.ozet() };
}
function alarmSayisi() { const a = [...alarm.aktif.values()].filter(x => !x.raf); return { toplam: a.length, onaysiz: a.filter(x => !x.onay).length, kritik: a.filter(x => x.oncelik === 'kritik' && x.durum === 'aktif').length }; }
function ayarOzet() {
  return { plc: ayar.plcler[0], plcler: ayar.plcler, adres_tabani: ayar.adres_tabani, kelime_sirasi: ayar.plcler[0] && ayar.plcler[0].kelime_sirasi, yazma: !!ayar.yazma,
    okuma_araligi_ms: ayar.okuma_araligi_ms, ortamGecti, panelden: !!panelAyar };
}
function haritaOzet() {
  return { surum: harita.surum, dosya: path.basename(HARITA), yuklendi: harita.yuklendi, hatalar: harita.hatalar, uyarilar: harita.uyarilar, plcUyari: harita.plcUyari || '',
    istek: plcler.reduce((n, p) => n + p.bloklar.length, 0),
    sinyaller: harita.sinyaller.map(s => ({ kod: s.kod, aciklama: s.aciklama, alan: s.alan, adres: s.adres, protokol: s.protokol, tip: s.tip, olcek: s.olcek, ofset: s.ofset, birim: s.birim,
      yazma: s.yazma, min: s.min, max: s.max, adim: s.adim, secenek: s.secenek || undefined, geri: s.geri, grup: s.grup, plc: plcAdi(s), kart: s.kart, mtanim: s.mtanim || undefined, mkayit: s.mkayit || undefined, merisim: s.merisim || undefined })) };
}
function kuralOzet() { return { surum: kurallar.surum, dosya: path.basename(KURALLAR), yuklendi: kurallar.yuklendi, hatalar: kurallar.hatalar, kurallar: kurallar.kurallar.map(({ re, terimler, ...k }) => k) }; }
function tamDurum() {
  return { servis: 'makom-edge', surum: 2, ben: { kim: 'saha', rol: 'yonetici', yerel: true }, ayar: ayarOzet(), harita: haritaOzet(), kurallar: kuralOzet(),
    alarmlar: alarm.durum(), receteler: { ...recete.durum(), programlar: recete.programlar }, degisiklikler: { surum: degSurum, liste: degisiklikler.slice(0, 200) },
    oneriler: oneriler.map(({ govde, ...o }) => o),
    olaylar: olaylar.slice(0, 50), bulutBag: { adres: BULUT, durum: bulut.durum, hata: bulut.hata, son: bulut.son, db: bulutDb }, ...anlikDurum() };
}

/* ---------- HTTP: paneller, sayfalar, API ---------- */
const TIPLER = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.json': 'application/json', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const SAYFALAR = { '/tesis': 'tesis.html', '/uretim': 'uretim.html', '/uretim.js': 'uretim.js', '/sinyaller': 'sinyaller.html', '/ayarlar': 'ayarlar.html', '/baglanti': 'baglanti.html', '/alarmlar': 'alarmlar.html', '/unite': 'unite.html', '/kayit': 'kayit.html', '/ortak.js': 'ortak.js', '/ortak.css': 'ortak.css', '/canli-bar.js': 'canli-bar.js' };
function dosyaGonder(res, dosya) {
  fs.readFile(dosya, (e, buf) => {
    if (e) { res.writeHead(404); return res.end('Bulunamadı'); }
    res.writeHead(200, { 'Content-Type': TIPLER[path.extname(dosya)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(buf);
  });
}
function json(res, kod, veri) { res.writeHead(kod, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(veri)); }
function govdeOku(req, sinir = 3e6) {
  return new Promise((ok, red) => {
    const p = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > sinir) { red(new Error('Gövde çok büyük')); req.destroy(); } else p.push(c); });
    req.on('end', () => { try { const b = Buffer.concat(p).toString('utf8'); ok(b ? JSON.parse(b) : {}); } catch (e) { red(new Error('JSON okunamadı')); } });
  });
}

// Yerel panel yalnız bu bilgisayardan açılıyorsa başka alan adıyla gelen istek reddedilir (DNS rebinding: kötü bir site
// tarayıcıyı bu servise yönlendirip girişsiz paneli kullanamasın)
const YEREL = ['127.0.0.1', 'localhost', '::1'].includes(ayar.http_adres || '127.0.0.1');
const izinliHost = new Set([`127.0.0.1:${ayar.http_port}`, `localhost:${ayar.http_port}`, `[::1]:${ayar.http_port}`]);
http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (YEREL && url.startsWith('/api/') && !izinliHost.has(String(req.headers.host || '').toLowerCase())) { res.writeHead(403); return res.end('Yalnız bu bilgisayardan'); }
  try {
    if (req.method === 'GET' && url === '/api/durum') return json(res, 200, tamDurum());
    if (req.method === 'GET' && url === '/api/kayit') return json(res, 200, { kaynak: 'saha', kayitlar: degisiklikler.map(x => ({ t: x.t, akis: 'degisiklik', tur: x.tur, kod: x.kod, kim: x.kim, mesaj: x.mesaj, kaynak: x.kaynak })) });
    if (req.method === 'GET' && url === '/api/uretim') return json(res, 200, { surum: uretim.surum, kayitlar: uretim.liste, aktarim: { db: bulutDb, bulut: bulut.durum, ...aktarim.durum(), bekleyen: uretim.liste.filter(k => k.seq == null && !aktarim.uretimAck.has(k.id)).length } });
    if (req.method === 'GET' && url === '/api/akis') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`event: degerler\ndata: ${JSON.stringify(anlikDurum())}\n\n`);
      akislar.add(res); req.on('close', () => akislar.delete(res));
      return;
    }
    if (req.method === 'POST' && url.startsWith('/api/')) {
      // başka bir sitenin tarayıcı üzerinden bu servise istek atmasına karşı: yalnız JSON ve aynı köken
      if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') return json(res, 415, { hata: 'JSON bekleniyor' });
      const kok = req.headers.origin; if (kok && kok !== `http://${req.headers.host}`) return json(res, 403, { hata: 'Başka kökenden istek' });
      const b = await govdeOku(req);
      const tur = url === '/api/yaz' ? 'yaz' : url === '/api/uzaktan' ? 'uzaktan' : url.startsWith('/api/komut/') ? url.slice('/api/komut/'.length) : null;
      if (!tur) return json(res, 404, { hata: 'Bulunamadı' });
      const [k, v] = await komutIsle(tur, b, 'saha', 'saha');
      return json(res, k, v);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    // Yönetim sayfaları /admin altında: ana sayfa Kontrol Merkezi (gerçek veriyle), şemalı paneller ve canlı sayfalar.
    // Simülasyon (/index.html, /bunker.html, /tunel.html, /oda.html) ayrı kalır ve hep simülasyondur.
    if (url === '/' || url === '/admin/') { res.writeHead(302, { Location: '/admin' }); return res.end(); }
    if (url === '/admin' || url.startsWith('/admin/')) {
      const a = url.slice(6).replace(/\/$/, ''), sema = { '': 'index.html', '/bunker': 'bunker.html', '/tunel': 'tunel.html', '/oda': 'oda.html' }[a];
      if (sema) return dosyaGonder(res, path.join(DOCS, sema));
      if (SAYFALAR[a] && !a.includes('.')) return dosyaGonder(res, path.join(DIZIN, SAYFALAR[a]));
      res.writeHead(302, { Location: '/admin' }); return res.end();
    }
    if (SAYFALAR[url] && !url.includes('.')) { res.writeHead(302, { Location: '/admin' + url }); return res.end(); }   // eski adresler
    if (SAYFALAR[url]) return dosyaGonder(res, path.join(DIZIN, SAYFALAR[url]));
    if (url === '/sinyaller.html') return dosyaGonder(res, path.join(DIZIN, 'sinyaller.html'));
    const ad = path.normalize(url).replace(/^([/\\])+/, '');
    if (ad.includes('..')) { res.writeHead(400); return res.end(); }
    return dosyaGonder(res, path.join(DOCS, ad.endsWith('.html') || ad.startsWith('og') ? ad : ad + '.html'));
  } catch (e) { if (!res.headersSent) json(res, 400, { hata: e.message }); }
}).listen(ayar.http_port, ayar.http_adres || '127.0.0.1', () => {
  ag.basla();
  olay('bilgi', `Servis açık: http://${ayar.http_adres || '127.0.0.1'}:${ayar.http_port}/sinyaller · ${ayar.yazma ? 'YAZMA AÇIK' : 'salt okunur'} · PLC: ${ayar.plcler.map(p => `${p.ad} ${p.host}:${p.port}`).join(', ')}${panelAyar ? ' (panelden girilen ayar)' : ''}`);
  if (ortamGecti.length && panelAyar) olay('uyari', `${ortamGecti.join(', ')} ortam değişkeni panelden girilen bağlantı ayarının önüne geçti`);
});

haritaYukle(true);
kurallariYukle(true);
fs.watchFile(HARITA, { interval: 1000 }, s => { if (s.mtimeMs && s.mtimeMs !== haritaMtime) haritaYukle(false); });
fs.watchFile(KURALLAR, { interval: 1000 }, s => { if (s.mtimeMs && s.mtimeMs !== kuralMtime) kurallariYukle(false); });
for (const p of plcler) p.dongu();
function kapat(kod, neden) {
  olay(kod ? 'hata' : 'bilgi', `Servis kapatılıyor: ${neden}`);
  for (const p of plcler) p.durdur();
  try { alarm.diskeYaz(); recete.pYaz(); } catch (e) { /* */ }
  setTimeout(() => process.exit(kod), 300);
}
process.on('SIGINT', () => kapat(0, 'SIGINT'));
process.on('SIGTERM', () => kapat(0, 'SIGTERM'));
// Beklenmedik hata: kaydedip çık; işletim sistemi hizmeti (kurulum/ klasörü) servisi yeniden başlatır
process.on('uncaughtException', e => { console.error(e); kapat(1, `beklenmedik hata: ${e.stack || e.message}`); });
process.on('unhandledRejection', e => { console.error(e); kapat(1, `yakalanmamış söz: ${(e && e.stack) || e}`); });
