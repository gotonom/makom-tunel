// Sahte PLC: gerçek PLC gelmeden servisi denemek için Modbus TCP sunucusu.
// Adresleri servisle aynı adres-haritasi.csv'den alır ve basit bir fizik modeliyle değerleri üretir.
// PLC'de olacak kuralları da taklit eder: watchdog (10 s), güvenli mod, uzaktan kontrol isteği,
// bunker fanında 7 dk sınırı, fan hızında %20–100 sınırı, odada ısıtma–soğutma kilidi.
//
// Çalıştırma: node sahte-plc.js        (Modbus 5020, arıza paneli http://127.0.0.1:5021)
// Ortam: MODBUS_PORT, KONTROL_PORT, HIZ (simülasyon hızı, 1 = gerçek zaman), SIKI=1 (haritada olmayan adres istisna döner),
//        SIRA=ABCD|CDAB|BADC|DCBA (32 bit kelime sırası), PLC_AD (birden çok PLC denemesi: SIKI ile yalnız o PLC'nin satırlarını sunar)
'use strict';
const fs = require('fs');
const path = require('path');
const http = require('http');
const ModbusRTU = require('modbus-serial');
const H = require('./harita');

const ayar = JSON.parse(fs.readFileSync(path.join(__dirname, 'ayarlar.json'), 'utf8'));
const HARITA = path.resolve(__dirname, process.env.HARITA || ayar.harita);
const PORT = +(process.env.MODBUS_PORT || 5020);
const KPORT = +(process.env.KONTROL_PORT || 5021);
let HIZ = +(process.env.HIZ || 1);
const SIKI = process.env.SIKI === '1';
const SIRA = H.sira({ sira: process.env.SIRA || 'ABCD' });
const PLC_AD = process.env.PLC_AD || '';
const BOYUT = 2100;

const bellek = { coil: new Uint8Array(BOYUT), di: new Uint8Array(BOYUT), ir: new Uint16Array(BOYUT), hr: new Uint16Array(BOYUT) };
let kodlar = new Map(), dolu = { coil: new Set(), di: new Set(), ir: new Set(), hr: new Set() };

function haritaYukle() {
  const { sinyaller, hatalar } = H.oku(HARITA, { tabani: ayar.adres_tabani });
  kodlar = new Map(sinyaller.map(s => [s.kod, s]));
  dolu = { coil: new Set(), di: new Set(), ir: new Set(), hr: new Set() };
  const ait = s => !PLC_AD || (s.plc || process.env.ILK_PLC || 'ana') === PLC_AD;
  for (const s of sinyaller) if (ait(s)) for (let k = 0; k < s.uzunluk; k++) dolu[s.alan].add(s.protokol + k);
  // parametrelerin ilk değerleri: PLC açılışta kendi kayıtlı ayarlarıyla gelir
  for (const s of sinyaller) if (s.grup && s.yazma === 'evet' && al(s.kod) === 0) { const v = VARSAYILAN[s.kod.slice(s.kod.indexOf('-') + 1)]; if (v != null) koy(s.kod, v); else if (s.min != null) koy(s.kod, s.min); }
  console.log(`Sahte PLC haritası: ${sinyaller.length} sinyal${hatalar.length ? `, ${hatalar.length} hatalı satır` : ''}`);
}

const VARSAYILAN = { 'PAR-MOD': 1, 'PAR-FAN-CALISMA': 5, 'PAR-FAN-DURMA': 25, 'PAR-FAN-HIZ': 100, 'PAR-T-HEDEF': 72, 'PAR-T-UST': 78, 'PAR-T-ALT': 60, 'PAR-O2-MIN': 8,
  'PAR-ETAP': 4, 'PAR-T-KOMPOST': 47, 'PAR-T-HAVA-MIN': 42, 'PAR-T-HAVA-MAX': 50, 'PAR-TAZE-MIN': 15, 'PAR-TAZE-MAX': 60,
  'PAR-HAVA-T': 18, 'PAR-RH': 88, 'PAR-CO2': 1200, 'PAR-FAN-MIN': 50, 'PAR-T': 2, 'PAR-KOMPOST-T': 26 };
/* ---------- haritadaki koda göre okuma/yazma ---------- */
function koy(kod, deger) {
  const s = kodlar.get(kod); if (!s || s.protokol + s.uzunluk > BOYUT) return;
  if (s.alan === 'coil' || s.alan === 'di') { bellek[s.alan][s.protokol] = deger ? 1 : 0; return; }
  if (s.bit != null) { const w = bellek[s.alan][s.protokol]; bellek[s.alan][s.protokol] = deger ? w | (1 << s.bit) : w & ~(1 << s.bit); return; }
  if (deger == null) { if (s.tip === 'float32') { bellek[s.alan][s.protokol] = 0x7fc0; bellek[s.alan][s.protokol + 1] = 0; } else bellek[s.alan][s.protokol] = 0x8000; return; }
  let kel;
  try { kel = H.kelimeler(s, kirp(deger, -1e9, 1e9), { sira: SIRA }); } catch (e) { return; }
  kel.forEach((w, i) => { bellek[s.alan][s.protokol + i] = w; });
}
function al(kod) {
  const s = kodlar.get(kod); if (!s || s.protokol + s.uzunluk > BOYUT) return null;
  if (s.alan === 'coil' || s.alan === 'di') return bellek[s.alan][s.protokol];
  return H.coz(s, Array.from(bellek[s.alan].subarray(s.protokol, s.protokol + s.uzunluk)), { sira: SIRA }).deger;
}

/* ---------- arıza enjeksiyonu ---------- */
const enj = { gecersiz: new Set(), ariza: new Set(), manuel: new Set(), estop: false };

/* ---------- sistem: watchdog ve uzaktan kontrol ---------- */
const sys = { hb: 0, pcHb: null, pcHbZaman: 0, req: 0, safe: true, remote: false };
function sistem(simdi) {
  sys.hb = (sys.hb + 1) & 0xffff; koy('SYS-IN-HB', sys.hb);
  const pc = al('SYS-OUT-HB');
  if (pc !== sys.pcHb) { sys.pcHb = pc; sys.pcHbZaman = simdi; }
  const canli = simdi - sys.pcHbZaman < 10000 && sys.pcHbZaman > 0;
  const req = al('SYS-OUT-REQ') ? 1 : 0;
  if (!canli && !sys.safe) { sys.safe = true; console.log('Watchdog: bilgisayar sayacı 10 s değişmedi → güvenli mod'); }
  if (sys.safe && canli && req && !sys.req) { sys.safe = false; console.log('Uzaktan kontrol isteği (yükselen kenar) → uzaktan kontrol'); }
  if (enj.estop) sys.safe = true;
  sys.req = req;
  sys.remote = !sys.safe && req === 1;
  koy('SYS-IN-SAFE', sys.safe); koy('SYS-IN-REMOTE', sys.remote); koy('SYS-IN-ESTOP', enj.estop);
}

/* ---------- üniteler ---------- */
const durum = {};
const gurultu = a => (Math.random() - 0.5) * 2 * a;
const yaklas = (v, h, oran) => v + (h - v) * Math.min(1, oran);
const kirp = (v, a, b) => Math.max(a, Math.min(b, v));
const disHava = t => 12 + 4 * Math.sin(2 * Math.PI * ((t / 3600000) % 24 - 9) / 24);
function uzaktan(u) { return sys.remote && !enj.manuel.has(u) && !enj.estop; }
// Fan hızı hedefi: PLC %20'nin altına ve %100'ün üstüne çıkmaz; çalıştır isteği yoksa 0
function fanHedef(u, coilKod, hrKod, yerel) {
  if (enj.estop || enj.ariza.has(u)) return { calis: false, hedef: 0, uygulanan: uzaktan(u) ? kirp(al(hrKod) ?? 0, 20, 100) : yerel };
  if (!uzaktan(u)) return { calis: yerel > 0, hedef: yerel, uygulanan: yerel };
  const uyg = kirp(al(hrKod) ?? 0, 20, 100);
  return { calis: !!al(coilKod), hedef: al(coilKod) ? uyg : 0, uygulanan: uyg };
}
function problar(u, kodlar, degerler, stat) {
  let bit = 0;
  kodlar.forEach((k, i) => { if (enj.gecersiz.has(k)) { koy(k, null); bit |= 1 << i; } else koy(k, degerler[i]); });
  if (enj.ariza.has(u)) bit |= 1 << 15;
  koy(`${u}-IN-STAT`, bit | stat);
}

function bunker(u, dt, simdi) {
  const b = durum[u] ||= { T: 58 + gurultu(6), off: [-1.6, -0.7, 0.3, 0.9, 1.3, 0.6, -0.3, -1.1], faz: Math.random() * 1500, acik: 0, kilit: 0, f: 0, o2: 15, kwh: 1800 + Math.random() * 400 };
  // PLC'nin kendi programı: parametrelerdeki çalışma/durma süresi ve hız (varsayılan 5 dk / 25 dk, %100)
  const run = (al(`${u}-PAR-FAN-CALISMA`) || 5) * 60, stop = (al(`${u}-PAR-FAN-DURMA`) || 25) * 60, mod = al(`${u}-PAR-MOD`) ?? 1, hiz = al(`${u}-PAR-FAN-HIZ`) || 100;
  b.faz = (b.faz + dt) % (run + stop);
  const yerel = mod === 0 ? 100 : mod === 2 ? 0 : b.faz < run ? hiz : 0;
  let { calis, hedef, uygulanan } = fanHedef(u, `${u}-OUT-S1`, `${u}-OUT-F1`, yerel);
  // 7 dk sınırı: kesintisiz en çok 7 dk, sonra en az 3 dk durur
  if (b.kilit > 0) { b.kilit -= dt; calis = false; }
  if (calis && b.acik >= 420) { b.kilit = 180; calis = false; console.log(`${u}: 7 dk sınırı, fan durduruldu`); }
  if (!calis) hedef = 0;
  b.acik = calis ? b.acik + dt : 0;
  b.f = yaklas(b.f, hedef, dt / 10);                       // sürücü rampası ~10 s
  const k = b.f / 100, dk = dt / 60;
  b.T += (0.02 * (95 - b.T) - 0.08 * k * (b.T - disHava(simdi))) * dk + gurultu(0.02);
  b.o2 = k > 0.05 ? yaklas(b.o2, 20, dk * 2 * k) : Math.max(2, b.o2 - 0.4 * dk);
  const kw = 24 * k ** 3;
  b.kwh += kw * dt / 3600;
  problar(u, [1, 2, 3, 4, 5, 6, 7, 8].map(i => `${u}-IN-T${i}`), b.off.map(o => b.T + o + gurultu(0.05)), 0);
  koy(`${u}-IN-P1`, 4800 * k * k + gurultu(k ? 15 : 0)); koy(`${u}-IN-O1`, b.o2); koy(`${u}-IN-Q1`, 12000 * k);
  koy(`${u}-IN-F1`, b.f); koy(`${u}-IN-KW`, kw); koy(`${u}-IN-K1`, Math.floor(b.kwh)); koy(`${u}-IN-F1-APP`, uygulanan);
  koy(`${u}-IN-S1`, b.f > 1); koy(`${u}-IN-FLT`, enj.ariza.has(u)); koy(`${u}-IN-AUTO`, !enj.manuel.has(u));
}

function tunel(u, dt, simdi) {
  const r = durum[u] ||= { T: 50 + gurultu(3), fa: 0, fb: 0, da: 30, db: 70, nh3: 30 + gurultu(5), kwa: 2400, kwb: 2100 };
  const A = fanHedef(u, `${u}-OUT-S1-A`, `${u}-OUT-F1-A`, 70), B = fanHedef(u, `${u}-OUT-S1-B`, `${u}-OUT-F1-B`, 0);
  const daH = uzaktan(u) ? kirp(al(`${u}-OUT-D-A`) ?? 30, 0, 100) : 30, dbH = uzaktan(u) ? kirp(al(`${u}-OUT-D-B`) ?? 70, 0, 100) : 70;
  r.fa = yaklas(r.fa, A.calis ? A.hedef : 0, dt / 10); r.fb = yaklas(r.fb, B.calis ? B.hedef : 0, dt / 10);
  r.da = r.da + kirp(daH - r.da, -dt * 100 / 150, dt * 100 / 150);    // Belimo 150 s tam açma
  r.db = r.db + kirp(dbH - r.db, -dt * 100 / 150, dt * 100 / 150);
  const k = (r.fa + r.fb) / 200, dk = dt / 60, dis = disHava(simdi);
  const tH = al(`${u}-PAR-T-KOMPOST`) || 50;
  r.T += (0.02 * (tH - r.T) - 0.002 * k * (r.da / 100) * (r.T - dis)) * dk + gurultu(0.01);
  r.nh3 = Math.max(2, r.nh3 - 0.004 * dk * (0.5 + r.da / 100));
  const kwa = 30 * (r.fa / 100) ** 3, kwb = 30 * (r.fb / 100) ** 3;
  r.kwa += kwa * dt / 3600; r.kwb += kwb * dt / 3600;
  problar(u, [1, 2, 3, 4].map(i => `${u}-IN-T${i}`), [-0.8, 0.2, 0.6, -0.3].map(o => r.T + o + gurultu(0.05)), 0);
  koy(`${u}-IN-T5`, dis + 2 + gurultu(0.1)); koy(`${u}-IN-T6`, r.T - 4 + gurultu(0.1)); koy(`${u}-IN-T7`, r.T - 1.5 + gurultu(0.1)); koy(`${u}-IN-T8`, dis + gurultu(0.1));
  koy(`${u}-IN-RH1`, 92 + gurultu(1)); koy(`${u}-IN-O1`, 19 - k + gurultu(0.1)); koy(`${u}-IN-P1`, 4000 * k * k); koy(`${u}-IN-N1`, r.nh3);
  koy(`${u}-IN-Q1`, 18000 * k); koy(`${u}-IN-D-A-FB`, r.da); koy(`${u}-IN-D-B-FB`, r.db);
  koy(`${u}-IN-F1-A`, r.fa); koy(`${u}-IN-KW-A`, kwa); koy(`${u}-IN-K1-A`, Math.floor(r.kwa));
  koy(`${u}-IN-F1-B`, r.fb); koy(`${u}-IN-KW-B`, kwb); koy(`${u}-IN-K1-B`, Math.floor(r.kwb));
  koy(`${u}-IN-F1-A-APP`, A.uygulanan); koy(`${u}-IN-F1-B-APP`, B.uygulanan); koy(`${u}-IN-D-A-APP`, daH); koy(`${u}-IN-D-B-APP`, dbH);
  koy(`${u}-IN-S1-A`, r.fa > 1); koy(`${u}-IN-S1-B`, r.fb > 1); koy(`${u}-IN-FLT-A`, enj.ariza.has(u)); koy(`${u}-IN-FLT-B`, false); koy(`${u}-IN-AUTO`, !enj.manuel.has(u));
}

function oda(u, dt, simdi) {
  const o = durum[u] ||= { T: 18 + gurultu(1.5), co2: 1200 + gurultu(300), rh: 88, f: 0, da: 40, db: 60, kwh: 600 + Math.random() * 200 };
  const F = fanHedef(u, `${u}-OUT-S1`, `${u}-OUT-F1`, 60);
  const daH = uzaktan(u) ? kirp(al(`${u}-OUT-D-A`) ?? 40, 0, 100) : 40, dbH = uzaktan(u) ? kirp(al(`${u}-OUT-D-B`) ?? 60, 0, 100) : 60;
  let h = uzaktan(u) ? kirp(al(`${u}-OUT-H`) ?? 0, 0, 100) : 0, c = uzaktan(u) ? kirp(al(`${u}-OUT-C`) ?? 0, 0, 100) : 30;
  if (h > 0 && c > 0) h = 0;                                // ısıtma–soğutma kilidi: soğutma kazanır
  o.f = yaklas(o.f, F.calis ? F.hedef : 0, dt / 10);
  o.da = o.da + kirp(daH - o.da, -dt * 100 / 150, dt * 100 / 150); o.db = o.db + kirp(dbH - o.db, -dt * 100 / 150, dt * 100 / 150);
  const dk = dt / 60, k = o.f / 100;
  // PLC'nin iklim kontrolü hedeflere yaklaştırır (ısıtma/soğutma çıkışları bilgisayardan gelmiyorsa)
  const tH = al(`${u}-PAR-HAVA-T`) || 18, cH = al(`${u}-PAR-CO2`) || 1200, rH = al(`${u}-PAR-RH`) || 88;
  o.T += (0.03 * (tH - o.T) + (h - c) / 100 * 0.08 * k) * dk + gurultu(0.01);
  o.co2 = kirp(o.co2 + 0.03 * (cH - o.co2) * dk + gurultu(3), 400, 20000);
  o.rh = kirp(o.rh + 0.05 * (rH - o.rh) * dk + gurultu(0.2), 60, 99);
  const kw = 2.2 * k ** 3; o.kwh += kw * dt / 3600;
  problar(u, [1, 2, 3, 4, 5, 6].map(i => `${u}-IN-T${i}`), [-0.4, 0, 0.3, 0.5, -0.2, 0.1].map(x => o.T + x + gurultu(0.05)), 0);
  koy(`${u}-IN-C1`, o.co2); koy(`${u}-IN-RH1`, o.rh); koy(`${u}-IN-Q1`, 6000 * k); koy(`${u}-IN-F1`, o.f); koy(`${u}-IN-KW`, kw); koy(`${u}-IN-K1`, Math.floor(o.kwh));
  koy(`${u}-IN-D-A-FB`, o.da); koy(`${u}-IN-D-B-FB`, o.db);
  koy(`${u}-IN-F1-APP`, F.uygulanan); koy(`${u}-IN-D-A-APP`, daH); koy(`${u}-IN-D-B-APP`, dbH); koy(`${u}-IN-H-APP`, h); koy(`${u}-IN-C-APP`, c);
  koy(`${u}-IN-S1`, o.f > 1); koy(`${u}-IN-FLT`, enj.ariza.has(u)); koy(`${u}-IN-AUTO`, !enj.manuel.has(u)); koy(`${u}-IN-H-RUN`, h > 0 && o.f > 1); koy(`${u}-IN-C-RUN`, c > 0 && o.f > 1);
}

function depo(u) {
  const d = durum[u] ||= { T: 2 };
  d.T = yaklas(d.T, al(`${u}-PAR-T`) ?? 2, 0.05) + gurultu(0.05);
  problar(u, [`${u}-IN-T1`], [d.T], 0); koy(`${u}-IN-RH1`, 90 + gurultu(1));
}

let son = Date.now();
function adim() {
  const simdi = Date.now(), dt = (simdi - son) / 1000 * HIZ; son = simdi;
  sistem(simdi);
  const uniteler = new Set([...kodlar.keys()].map(k => k.split('-')[0]));
  for (const u of uniteler) {
    if (/^B\d/.test(u)) bunker(u, dt, simdi);
    else if (/^R\d/.test(u)) tunel(u, dt, simdi);
    else if (/^O\d/.test(u)) oda(u, dt, simdi);
    else if (/^S\d/.test(u)) depo(u);
  }
}

/* ---------- Modbus sunucusu ---------- */
function kontrol(alan, adres) {
  if (adres >= BOYUT || (SIKI && !dolu[alan].has(adres))) throw { modbusErrorCode: 0x02, msg: 'Illegal data address' };
}
const vector = {
  getCoil: a => { kontrol('coil', a); return !!bellek.coil[a]; },
  getDiscreteInput: a => { kontrol('di', a); return !!bellek.di[a]; },
  getInputRegister: a => { kontrol('ir', a); return bellek.ir[a]; },
  getHoldingRegister: a => { kontrol('hr', a); return bellek.hr[a]; },
  setCoil: (a, v) => { kontrol('coil', a); bellek.coil[a] = v ? 1 : 0; },
  setRegister: (a, v) => { kontrol('hr', a); bellek.hr[a] = v & 0xffff; },
  setRegisterArray: (a, v) => { for (let i = 0; i < v.length; i++) { kontrol('hr', a + i); bellek.hr[a + i] = v[i] & 0xffff; } },
};

haritaYukle();
fs.watchFile(HARITA, { interval: 1000 }, (s, o) => { if (s.mtimeMs !== o.mtimeMs) { try { haritaYukle(); } catch (e) { console.log('Harita okunamadı:', e.message); } } });
// fiziği birkaç dakika ilerlet ki ilk okumada değerler dolu olsun
for (let i = 0; i < 5; i++) { son -= 1000; adim(); }
setInterval(adim, 1000);
const sunucu = new ModbusRTU.ServerTCP(vector, { host: '0.0.0.0', port: PORT, unitID: 255 });
sunucu.on('socketError', e => console.log('Soket hatası:', e.message));
sunucu.on('serverError', e => console.log('Sunucu hatası:', e.message));
console.log(`Sahte PLC: Modbus TCP 0.0.0.0:${PORT}, hız ×${HIZ}${SIKI ? ', sıkı adres' : ''}, kelime sırası ${SIRA}${PLC_AD ? ', PLC ' + PLC_AD : ''}`);

/* ---------- arıza paneli (yalnız yerel) ---------- */
http.createServer((req, res) => {
  const q = new URL(req.url, 'http://x').searchParams;
  const ac = (set, v) => { if (set.has(v)) set.delete(v); else set.add(v); };
  if (q.get('gecersiz')) ac(enj.gecersiz, q.get('gecersiz'));
  if (q.get('ariza')) ac(enj.ariza, q.get('ariza'));
  if (q.get('manuel')) ac(enj.manuel, q.get('manuel'));
  if (q.has('estop')) enj.estop = !enj.estop;
  if (q.get('hiz')) HIZ = Math.max(0.1, +q.get('hiz') || 1);
  const ozet = { hiz: HIZ, guvenli: sys.safe, uzaktan: sys.remote, istek: sys.req, pcSayac: sys.pcHb, estop: enj.estop,
    gecersiz: [...enj.gecersiz], ariza: [...enj.ariza], manuel: [...enj.manuel] };
  if (req.url.startsWith('/durum')) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(ozet)); }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  const btn = (p, v, l) => `<a href="/?${p}=${encodeURIComponent(v)}">${l}</a>`;
  res.end(`<!doctype html><meta charset="utf-8"><title>Sahte PLC</title>
<style>body{font:14px system-ui;margin:24px;max-width:760px}a{display:inline-block;margin:3px;padding:5px 9px;border:1px solid #bbb;border-radius:6px;text-decoration:none;color:#123}pre{background:#f4f4f4;padding:10px}</style>
<h2>Sahte PLC · arıza paneli</h2><pre>${JSON.stringify(ozet, null, 1)}</pre>
<p><b>Prob arızası (−32768 gönderir):</b> ${['B1-IN-T5', 'B2-IN-T1', 'R1-IN-N1', 'O01-IN-C1'].map(k => btn('gecersiz', k, k)).join('')}</p>
<p><b>Sürücü arızası:</b> ${['B1', 'B2', 'R1', 'O01'].map(u => btn('ariza', u, u)).join('')}</p>
<p><b>Pano anahtarı Manuel:</b> ${['B1', 'B2', 'R1', 'O01'].map(u => btn('manuel', u, u)).join('')}</p>
<p><b>Acil stop:</b> ${btn('estop', 1, enj.estop ? 'Bırak' : 'Bas')}</p>
<p><b>Simülasyon hızı:</b> ${[1, 10, 60].map(h => btn('hiz', h, '×' + h)).join('')}</p>`);
}).listen(KPORT, '127.0.0.1', () => console.log(`Arıza paneli: http://127.0.0.1:${KPORT}`));
