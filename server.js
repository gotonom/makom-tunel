// Serves the MAKOM panels (static pages in docs/) on Railway's $PORT,
// and, when EDGE_TOKEN and panel users are set, the cloud side of the plant link:
//
//   saha bilgisayarı (edge/servis.js) ──HTTPS, her saniye──▶ bu sunucu ◀── giriş yapmış panel
//
// The plant computer always calls out (no port is opened at the plant). Every second it posts the PLC
// values and picks up queued commands; it checks each command against its own whitelist and limits before
// anything reaches the PLC. This server keeps no plant data of its own: recipes, maps, alarm rules and the
// change log live on the plant computer, so a redeploy loses nothing. Visitors without a session see the demo.
//
// Users: PANEL_KULLANICILAR = "ad:rol:scrypt$tuz$özet;ad2:rol:…" (node kullanici.js ad rol üretir).
// Roles: izleyici (sees), operator (setpoints, recipes, programs, alarms), yonetici (+ PLC connections, map, alarm rules).
// Without PANEL_KULLANICILAR the single PANEL_SIFRE logs in as "panel" with the yonetici role.
// ALARM_WEBHOOK: optional URL; new critical/high alarms and plant-link loss are posted as {"text": …}.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const DB = require('./db');

const DOCS = path.join(__dirname, 'docs');
const EDGE = path.join(__dirname, 'edge');
const pages = {};
for (const f of fs.readdirSync(DOCS)) if (f.endsWith('.html')) pages['/' + f] = fs.readFileSync(path.join(DOCS, f));
pages['/'] = pages['/index.html'];
// canlı sayfalar: yalnız giriş yapmış kullanıcıya
const CANLI_SAYFA = { '/tesis': 'tesis.html', '/uretim': 'uretim.html', '/sinyaller': 'sinyaller.html', '/ayarlar': 'ayarlar.html', '/baglanti': 'baglanti.html', '/alarmlar': 'alarmlar.html', '/unite': 'unite.html', '/kayit': 'kayit.html' };
const liveP = {};
for (const [u, f] of Object.entries(CANLI_SAYFA)) liveP[u] = fs.readFileSync(path.join(EDGE, f));
const assets = { '/uretim.js': ['text/javascript; charset=utf-8', fs.readFileSync(path.join(EDGE, 'uretim.js'))], '/canli-bar.js': ['text/javascript; charset=utf-8', fs.readFileSync(path.join(EDGE, 'canli-bar.js'))], '/ortak.js': ['text/javascript; charset=utf-8', fs.readFileSync(path.join(EDGE, 'ortak.js'))], '/ortak.css': ['text/css; charset=utf-8', fs.readFileSync(path.join(EDGE, 'ortak.css'))] };
// share cards (Open Graph images)
const images = {};
for (const f of fs.readdirSync(path.join(DOCS, 'og'))) if (f.endsWith('.png')) images['/og/' + f] = fs.readFileSync(path.join(DOCS, 'og', f));
const port = process.env.PORT || 3000;

const EDGE_TOKEN = process.env.EDGE_TOKEN || '';
const PANEL_SIFRE = process.env.PANEL_SIFRE || '';
const WEBHOOK = process.env.ALARM_WEBHOOK || '';
const TEKRAR_DK = +(process.env.ALARM_TEKRAR_DK || 30);

/* ---------- kullanıcılar ---------- */
const ROLLER = { izleyici: 1, operator: 2, yonetici: 3 };
const kullanicilar = new Map();
for (const g of (process.env.PANEL_KULLANICILAR || '').split(/[;\n]/).map(x => x.trim()).filter(Boolean)) {
  const [ad, rol, ozet] = g.split(':');
  if (!ad || !ROLLER[rol] || !/^scrypt\$[0-9a-f]+\$[0-9a-f]+$/.test(ozet || '')) { console.log(`PANEL_KULLANICILAR: "${ad || g.slice(0, 10)}" girdisi okunamadı, atlandı`); continue; }
  kullanicilar.set(ad.toLowerCase(), { ad, rol, ozet });
}
const TEK_SIFRE = !kullanicilar.size && PANEL_SIFRE.length >= 8;
const CANLI = EDGE_TOKEN.length >= 24 && (kullanicilar.size > 0 || TEK_SIFRE);
function sifreDogru(k, sifre) {
  const [, tuz, ozet] = k.ozet.split('$');
  const x = crypto.scryptSync(String(sifre), Buffer.from(tuz, 'hex'), 32);
  return crypto.timingSafeEqual(x, Buffer.from(ozet, 'hex'));
}
function esit(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
const SAHTE = { ad: '-', rol: 'izleyici', ozet: `scrypt$${'00'.repeat(16)}$${'00'.repeat(32)}` };   // olmayan kullanıcıda da aynı süre harcansın

/* ---------- oturum ---------- */
const oturumlar = new Map();            // id → { bitis, kim, rol }
const OTURUM_SURE = 12 * 3600 * 1000;
const denemeler = new Map();            // ip veya kullanıcı → son giriş denemeleri
function oturum(req) {
  const c = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('makom_oturum='));
  if (!c) return null;
  const id = c.slice('makom_oturum='.length), o = oturumlar.get(id);
  if (!o || o.bitis < Date.now()) { oturumlar.delete(id); return null; }
  return o;
}
setInterval(() => { const t = Date.now(); for (const [id, o] of oturumlar) if (o.bitis < t) oturumlar.delete(id); for (const [k, d] of denemeler) if (!d.some(x => t - x < 900000)) denemeler.delete(k); }, 600000);
// Railway'in vekil sunucusu gerçek adresi listenin sonuna ekler; baştaki değerleri istemci uydurabilir
function ip(req) { const x = (req.headers['x-forwarded-for'] || '').split(',').map(s => s.trim()).filter(Boolean); return x[x.length - 1] || req.socket.remoteAddress; }
// yalnız başarısız denemeler sayılır: doğru şifreyle giren kilitlenmez
function sinirli(anahtar, adet, sure) { const t = Date.now(), d = (denemeler.get(anahtar) || []).filter(x => t - x < sure); denemeler.set(anahtar, d); return d.length >= adet; }
function basarisiz(...anahtarlar) { for (const a of anahtarlar) { const d = denemeler.get(a) || []; d.push(Date.now()); denemeler.set(a, d); } }

// Komut → gereken rol. Kontrol PLC'de kalır; bulut yalnız hedef ve parametre gönderir.
const KOMUT_ROL = {
  yaz: 'operator', uzaktan: 'operator', 'toplu-yaz': 'operator', program: 'operator', 'alarm-onayla': 'operator', 'alarm-raf': 'operator', 'alarm-raftan': 'operator',
  'alarm-blok': 'operator', not: 'operator', uretim: 'operator', yokla: 'operator', gecmis: 'izleyici', 'harita-indir': 'operator', 'kurallar-indir': 'operator', 'harita-yedekler': 'operator',
  baglanti: 'yonetici', harita: 'yonetici', 'harita-geri': 'yonetici', kurallar: 'yonetici',
};
function receteRol(b) { return b.islem === 'uygula' ? 'operator' : 'yonetici'; }
const UZUN = new Set(['baglanti', 'harita', 'harita-geri', 'kurallar', 'toplu-yaz', 'recete', 'gecmis']);

/* ---------- saha bilgisayarının son durumu ---------- */
let edge = { son: 0, ayar: null, anlik: null, olaylar: [], ek: {} };
const kuyruk = [];                      // panelden gelen, saha bilgisayarının henüz almadığı komutlar
const bekleyen = new Map();             // komut id → { coz, zamanlayici }
const edgeBagli = () => Date.now() - edge.son < 5000;
const BOS_AYAR = { plc: { host: '—', port: 0, birim_no: 0 }, plcler: [], adres_tabani: 0, kelime_sirasi: '', yazma: false, okuma_araligi_ms: 1000 };
const BOS = { harita: { dosya: '—', yuklendi: null, hatalar: [], uyarilar: [], istek: 0, sinyaller: [] }, alarmlar: { aktif: [], gecmis: [], bloklar: {} },
  kurallar: { kurallar: [], hatalar: [] }, receteler: { receteler: [], arsiv: [], programlar: {} }, degisiklikler: { liste: [] }, oneriler: [] };

function anlik() {
  const a = edge.anlik || { t: Date.now(), d: {}, yazmalar: {}, baglanti: {}, plcDurum: [], programlar: {}, alarmSayisi: {} };
  if (edgeBagli()) return a;
  return { ...a, t: Date.now(), d: {}, plcDurum: [],
    baglanti: { ...a.baglanti, durum: 'edge-yok', hata: edge.son ? `Saha bilgisayarından ${Math.round((Date.now() - edge.son) / 1000)} s'dir haber yok` : 'Saha bilgisayarı henüz bağlanmadı' } };
}
// bulutun kendi alarmı: saha bilgisayarı susarsa sahadaki alarmlar buraya gelemez
function bulutAlarmi() {
  if (!edge.son || Date.now() - edge.son < 60000) return null;
  return { id: 'BULUT:SAHA-BAGLANTI', kural: 'SAHA-BAGLANTI', kod: 'bulut', unite: 'BULUT', oncelik: 'kritik', durum: 'aktif', geldi: edge.son + 60000, onay: null, raf: null,
    mesaj: `Saha bilgisayarından ${Math.round((Date.now() - edge.son) / 60000)} dakikadır haber yok`, yapilacak: 'Tesisin internetini ve saha bilgisayarını kontrol edin; PLC kendi programıyla çalışmaya devam eder' };
}
function alarmlar() {
  const a = edge.ek.alarmlar || BOS.alarmlar, b = bulutAlarmi();
  return b ? { ...a, aktif: [b, ...(a.aktif || [])] } : a;
}
function tamDurum(o) {
  return { servis: 'makom-edge', bulut: true, ben: { kim: o.kim, rol: o.rol }, edgeSon: edge.son, ayar: edge.ayar || BOS_AYAR,
    harita: edge.ek.harita || BOS.harita, kurallar: edge.ek.kurallar || BOS.kurallar, alarmlar: alarmlar(), receteler: edge.ek.receteler || BOS.receteler,
    degisiklikler: edge.ek.degisiklikler || BOS.degisiklikler, oneriler: edge.ek.oneriler || BOS.oneriler, olaylar: edge.olaylar.slice(0, 50), veritabani: { hazir: DB.db.hazir, hata: DB.db.hata }, ...anlik() };
}

const akislar = new Set();
function yayinla(tur, veri) { const m = `event: ${tur}\ndata: ${JSON.stringify(veri)}\n\n`; for (const r of akislar) { if (r.writableLength > 2e6) { akislar.delete(r); r.destroy(); } else r.write(m); } }
// saha bilgisayarı susarsa panellere bağlantı yok bilgisi gitsin; proxy bağlantıyı kapatmasın diye boş satır
setInterval(() => { if (!edgeBagli()) yayinla('degerler', anlik()); for (const r of akislar) r.write(': \n\n'); }, 3000);

const OLAY_ADI = { harita: 'harita', alarmlar: 'alarmlar', kurallar: 'kurallar', receteler: 'receteler', degisiklikler: 'degisiklikler', oneriler: 'oneriler', uretim: 'uretim' };
function edgeSenk(b) {
  const ilk = !edgeBagli();
  edge.son = Date.now();
  if (b.ayar) edge.ayar = b.ayar;
  // değerler fark olarak gelir; tam liste gelince baştan kurulur
  if (b.anlik) {
    const { tam, d, ...geri } = b.anlik;
    edge.anlik = { ...geri, d: tam || !edge.anlik || !edge.tam ? (d || {}) : Object.assign(edge.anlik.d, d || {}) };
    if (tam) edge.tam = true;
  }
  for (const [ad, v] of Object.entries(b.ek || {})) {
    if (!OLAY_ADI[ad] || !v) continue;
    edge.ek[ad] = v; edge.surum = { ...(edge.surum || {}), [ad]: (b.surumler || {})[ad] };
    yayinla(OLAY_ADI[ad], ad === 'harita' || ad === 'uretim' ? {} : ad === 'alarmlar' ? alarmlar() : v);
    if (ad === 'alarmlar') bildir();
  }
  for (const o of (b.olaylar || []).slice(-200)) { edge.olaylar.unshift(o); yayinla('olay', o); }
  if (edge.olaylar.length > 200) edge.olaylar.length = 200;
  for (const s of b.sonuclar || []) { const p = bekleyen.get(s.id); if (p) { clearTimeout(p.zamanlayici); bekleyen.delete(s.id); p.coz([s.kod, s.yanit]); } }
  yayinla('degerler', anlik());
  if (ilk && saha.kayipBildirildi) { saha.kayipBildirildi = false; gonder('✅ MAKOM: saha bilgisayarı yeniden bağlandı'); }
  const iste = Object.keys(OLAY_ADI).filter(ad => !edge.ek[ad] || (b.surumler || {})[ad] !== (edge.surum || {})[ad]);
  if (!edge.tam) iste.push('anlik');
  const simdi = Date.now();
  DB.sahadan(b);
  return { iste, komutlar: kuyruk.splice(0).map(k => ({ ...k, yas_ms: simdi - k.zaman })), ...DB.cevap(b.uretimSeq) };
}

function komut(k) {
  if (!edgeBagli()) return Promise.resolve([503, { hata: 'Saha bilgisayarı buluta bağlı değil; komut gönderilmedi' }]);
  if (kuyruk.length >= 50 || bekleyen.size >= 100) return Promise.resolve([429, { hata: 'Komut kuyruğu dolu; saha bilgisayarı yetişemiyor' }]);
  // bulut, saha bilgisayarının komutu kabul ettiği süreden (10 s / 30 s) daha uzun bekler: zaman aşımı dendiyse komut uygulanmamıştır
  const id = crypto.randomUUID(), sure = UZUN.has(k.tur) ? 35000 : 12000;
  kuyruk.push({ id, ...k, zaman: Date.now() });
  return new Promise(coz => {
    const zamanlayici = setTimeout(() => {
      bekleyen.delete(id);
      const i = kuyruk.findIndex(x => x.id === id); if (i >= 0) kuyruk.splice(i, 1);
      coz([504, { hata: `Saha bilgisayarı ${sure / 1000} saniyede cevap vermedi; komut uygulanmadı sayılır (değişiklik kaydından kontrol edin)` }]);
    }, sure);
    bekleyen.set(id, { coz, zamanlayici });
  });
}

/* ---------- bildirim (webhook) ---------- */
const saha = { kayipBildirildi: false };
const bildirilen = new Map();           // alarm id → son bildirim zamanı
async function gonder(metin, alarm) {
  if (!WEBHOOK) return;
  try { await fetch(WEBHOOK, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: metin, alarm }), signal: AbortSignal.timeout(8000) }); }
  catch (e) { console.log('Alarm bildirimi gönderilemedi:', e.message); }
}
function bildir() {
  const simdi = Date.now(), aktif = alarmlar().aktif || [], ids = new Set();
  for (const a of aktif) {
    ids.add(a.id);
    if (a.raf || a.durum !== 'aktif' || !(a.oncelik === 'kritik' || a.oncelik === 'yuksek')) continue;
    const son = bildirilen.get(a.id);
    const tekrar = a.oncelik === 'kritik' && !a.onay && TEKRAR_DK > 0 && son && simdi - son > TEKRAR_DK * 60000;
    if (son && !tekrar) continue;
    bildirilen.set(a.id, simdi);
    gonder(`${a.oncelik === 'kritik' ? '🔴' : '🟠'} MAKOM ${tekrar ? '(hâlâ onaylanmadı) ' : ''}${a.mesaj}${a.yapilacak ? `\nYapılacak: ${a.yapilacak}` : ''}`, a);
  }
  for (const id of bildirilen.keys()) if (!ids.has(id)) bildirilen.delete(id);
}
setInterval(() => {
  if (bulutAlarmi() && !saha.kayipBildirildi) { saha.kayipBildirildi = true; gonder(`🔴 MAKOM: ${bulutAlarmi().mesaj}. ${bulutAlarmi().yapilacak}`); yayinla('alarmlar', alarmlar()); }
  if (edgeBagli()) bildir();
}, 15000);

/* ---------- HTTP ---------- */
const GUVENLIK = { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'same-origin', 'Strict-Transport-Security': 'max-age=31536000' };
function json(res, kod, veri, basliklar = {}) { res.writeHead(kod, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...GUVENLIK, ...basliklar }); res.end(JSON.stringify(veri)); }
// JSON gövde; saha bilgisayarı gzip gönderir (açılmış boyut da sınırlı)
function govde(req, sinir) {
  return new Promise((ok, red) => {
    if ((req.headers['content-type'] || '').split(';')[0].trim().toLowerCase() !== 'application/json') return red(new Error('JSON bekleniyor'));
    const gz = req.headers['content-encoding'] === 'gzip', kaynak = gz ? req.pipe(zlib.createGunzip()) : req;
    const parcalar = []; let n = 0, bitti = false;
    const son = (f, x) => { if (!bitti) { bitti = true; f(x); } };
    kaynak.on('data', c => { n += c.length; if (n > sinir) { son(red, new Error('Gövde çok büyük')); req.destroy(); } else parcalar.push(c); });
    kaynak.on('end', () => { try { son(ok, JSON.parse(Buffer.concat(parcalar).toString('utf8') || '{}')); } catch (e) { son(red, new Error('JSON okunamadı')); } });
    kaynak.on('error', e => son(red, new Error(`Gövde okunamadı: ${e.message}`)));
    req.on('aborted', () => son(red, new Error('İstek yarıda kesildi')));
  });
}
function ayniKoken(req) { const o = req.headers.origin; if (!o) return true; try { return new URL(o).host === req.headers.host; } catch (e) { return false; } }

const GIRIS = () => `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>MAKOM · Giriş</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a2463;font:15px system-ui,-apple-system,sans-serif;color:#14213d}
form{background:#fff;padding:28px;border-radius:14px;width:min(340px,90vw);display:grid;gap:12px}h1{margin:0 0 4px;font-size:19px;color:#0a2463}p{margin:0;color:#5b6478;font-size:13px}
input{font:inherit;padding:10px 12px;border:1px solid #cfd5e2;border-radius:8px}button{font:inherit;font-weight:600;padding:10px;border:0;border-radius:8px;background:#0a2463;color:#fff;cursor:pointer}#m{color:#c0262d;min-height:1em}</style></head>
<body><form id="f"><h1>MAKOM canlı panel</h1><p>Tesisten gelen canlı veri ve komutlar için giriş yapın. Girişsiz ziyaretçiler demo simülasyonunu görür.</p>
${TEK_SIFRE ? '' : '<input id="k" autocomplete="username" placeholder="Kullanıcı adı" required autofocus autocapitalize="none">'}
<input type="password" id="s" autocomplete="current-password" placeholder="Şifre" required${TEK_SIFRE ? ' autofocus' : ''}><button>Giriş</button><span id="m" role="status"></span></form>
<script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const k=document.getElementById('k');const r=await fetch('/api/giris',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({kullanici:k?k.value:'panel',sifre:document.getElementById('s').value})});
if(r.ok){const n=new URLSearchParams(location.search).get('sonra')||'/admin';location.href=/^\\/(?!\\/)[a-z0-9.\\-\\/]*$/i.test(n)?n:'/admin';}else document.getElementById('m').textContent=(await r.json()).hata;};</script></body></html>`;

http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (url.startsWith('/api/')) {
      if (!CANLI) return json(res, 404, { hata: 'Canlı bağlantı bu sunucuda kapalı' });
      // saha bilgisayarı
      if (url === '/api/edge/senk' && req.method === 'POST') {
        const t = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!esit(t, EDGE_TOKEN)) return json(res, 401, { hata: 'Yetkisiz' });
        return json(res, 200, edgeSenk(await govde(req, 2e7)));
      }
      if (req.method === 'POST' && !ayniKoken(req)) return json(res, 403, { hata: 'Başka kökenden istek' });
      if (url === '/api/giris' && req.method === 'POST') {
        const b = await govde(req, 2000), ad = String(b.kullanici || '').trim().toLowerCase().slice(0, 40);
        if (sinirli('ip:' + ip(req), 5, 60000) || sinirli('k:' + ad, 10, 300000)) return json(res, 429, { hata: 'Çok fazla deneme; biraz sonra tekrar deneyin' });
        let k = null;
        if (TEK_SIFRE) { if (esit(b.sifre || '', PANEL_SIFRE)) k = { ad: 'panel', rol: 'yonetici' }; }
        else { const x = kullanicilar.get(ad); const dogru = sifreDogru(x || SAHTE, b.sifre || ''); if (x && dogru) k = x; }
        if (!k) { basarisiz('ip:' + ip(req), 'k:' + ad); console.log(`Giriş reddedildi: ${ad || '-'} (${ip(req)})`); DB.yonetim({ tur: 'giris-red', kim: ad || '-', ip: ip(req), sonuc: 401, mesaj: 'Giriş reddedildi: kullanıcı adı ya da şifre yanlış' }); return json(res, 401, { hata: 'Kullanıcı adı veya şifre yanlış' }); }
        const id = crypto.randomBytes(32).toString('hex');
        oturumlar.set(id, { bitis: Date.now() + OTURUM_SURE, kim: k.ad, rol: k.rol });
        console.log(`Giriş: ${k.ad} (${k.rol}, ${ip(req)})`); DB.yonetim({ tur: 'giris', kim: k.ad, rol: k.rol, ip: ip(req), sonuc: 200, mesaj: 'Panele giriş yaptı' });
        const guvenli = (req.headers['x-forwarded-proto'] || '') === 'https' ? '; Secure' : '';
        return json(res, 200, { tamam: true, kim: k.ad, rol: k.rol }, { 'Set-Cookie': `makom_oturum=${id}; HttpOnly; Path=/; Max-Age=${OTURUM_SURE / 1000}; SameSite=Strict${guvenli}` });
      }
      if (url === '/api/cikis' && req.method === 'POST') {
        const c = (req.headers.cookie || '').match(/makom_oturum=([0-9a-f]+)/); if (c) { const eski = oturumlar.get(c[1]); if (eski) DB.yonetim({ tur: 'cikis', kim: eski.kim, rol: eski.rol, ip: ip(req), sonuc: 200, mesaj: 'Panelden çıkış yaptı' }); oturumlar.delete(c[1]); }
        return json(res, 200, { tamam: true }, { 'Set-Cookie': 'makom_oturum=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict' });
      }
      // giriş yapmış panel
      const o = oturum(req);
      if (!o) return json(res, 401, { hata: 'Giriş gerekli', giris: '/giris' });
      if (url === '/api/ben' && req.method === 'GET') return json(res, 200, { kim: o.kim, rol: o.rol });
      if (url === '/api/durum' && req.method === 'GET') return json(res, 200, tamDurum(o));
      if (url === '/api/uretim' && req.method === 'GET') {
        if (DB.db.hazir) return json(res, 200, { surum: DB.db.sonSeq, kayitlar: DB.db.kayitlar, aktarim: { db: true, kaynak: 'veritabani' } });
        const e = edge.ek.uretim || { surum: 0, liste: [] };
        return json(res, 200, { surum: e.surum, kayitlar: e.liste, aktarim: { db: false, kaynak: 'saha', hata: DB.db.hata } });
      }
      if (url === '/api/akis' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`event: degerler\ndata: ${JSON.stringify(anlik())}\n\n`);
        akislar.add(res); req.on('close', () => akislar.delete(res));
        return;
      }
      if (req.method === 'POST' && (url === '/api/yaz' || url === '/api/uzaktan' || url.startsWith('/api/komut/'))) {
        const tur = url === '/api/yaz' ? 'yaz' : url === '/api/uzaktan' ? 'uzaktan' : url.slice('/api/komut/'.length);
        const b = await govde(req, tur === 'harita' || tur === 'kurallar' ? 3e6 : 2e5);
        const gerek = tur === 'recete' ? receteRol(b) : Object.hasOwn(KOMUT_ROL, tur) ? KOMUT_ROL[tur] : null;
        if (!gerek) return json(res, 404, { hata: `Bilinmeyen komut: ${tur}` });
        // Her komut denemesi kayda geçer: kim, ne gönderdi, sonuç ne oldu (harita gibi büyük gövdeler yazılmaz)
        const kayit = (kod_, v_) => DB.yonetim({ tur: 'komut', komut: tur, kim: o.kim, rol: o.rol, ip: ip(req), kod: typeof b.kod === 'string' ? b.kod.slice(0, 60) : undefined, deger: ['number', 'boolean'].includes(typeof b.deger) ? b.deger : undefined, mod: typeof b.mod === 'string' ? b.mod : undefined, sonuc: kod_,
          mesaj: `${tur === 'yaz' ? `${String(b.kod || '?').slice(0, 60)} = ${b.deger}` : `${tur} komutu${b.mod ? ` (${b.mod})` : ''}`} → ${kod_ < 300 ? (v_ && v_.atlandi ? 'PLC zaten bu değerde' : 'kabul edildi') : `reddedildi: ${(v_ && v_.hata) || kod_}`}` });
        if (!(ROLLER[o.rol] >= ROLLER[gerek])) { const v_ = { hata: `Bu işlem için ${gerek} yetkisi gerekli (sizin rolünüz: ${o.rol})` }; kayit(403, v_); return json(res, 403, v_); }
        if (sinirli('komut:' + o.kim, 40, 10000)) return json(res, 429, { hata: 'Çok sık komut; birkaç saniye bekleyin' });
        basarisiz('komut:' + o.kim);
        if (tur === 'uzaktan' && b.iste && ROLLER[o.rol] < ROLLER.yonetici) return json(res, 403, { hata: 'Uzaktan kontrol istemek için yönetici yetkisi gerekli' });
        // üretim kaydı: bulutta veritabanı varsa doğrudan oraya (saha bilgisayarı kapalı olsa da girilir), yoksa sahaya
        const [k, v] = tur === 'uretim' && DB.db.hazir ? await DB.panelden(b, o.kim) : await komut({ tur, govde: b, kim: o.kim });
        if (tur !== 'uretim') kayit(k, v);   // üretim kayıtları kendi tablosunda kim bilgisiyle durur
        return json(res, k, v);
      }
      if (url === '/api/kayit' && req.method === 'GET') {
        if (ROLLER[o.rol] < ROLLER.yonetici) return json(res, 403, { hata: 'İşlem kaydını yalnız yöneticiler görür' });
        if (DB.db.hazir) { try { return json(res, 200, { kaynak: 'veritabani', kayitlar: await DB.kayitListe(800) }); } catch (e) { return json(res, 502, { hata: `Veritabanı okunamadı: ${e.message}` }); } }
        return json(res, 200, { kaynak: 'saha', kayitlar: ((edge.ek.degisiklikler || {}).liste || []).map(x => ({ t: x.t, akis: 'degisiklik', tur: x.tur, kod: x.kod, kim: x.kim, mesaj: x.mesaj, kaynak: x.kaynak })) });
      }
      return json(res, 404, { hata: 'Bulunamadı' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (images[url]) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.end(req.method === 'HEAD' ? undefined : images[url]);
    }
    if (assets[url]) { res.writeHead(200, { 'Content-Type': assets[url][0], 'Cache-Control': 'no-cache', ...GUVENLIK }); return res.end(req.method === 'HEAD' ? undefined : assets[url][1]); }
    if (url === '/giris') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...GUVENLIK });
      return res.end(req.method === 'HEAD' ? undefined : GIRIS());
    }
    // Yönetim sayfaları /admin altında (giriş ister); simülasyon sayfaları girişsiz ve hep simülasyon.
    if (url === '/admin' || url.startsWith('/admin/')) {
      const a = url.slice(6).replace(/\/$/, ''), sema = { '': '/index.html', '/bunker': '/bunker.html', '/tunel': '/tunel.html', '/oda': '/oda.html' }[a];
      const govde = sema ? pages[sema] : liveP[a];
      if (!govde) { res.writeHead(302, { Location: '/admin' }); return res.end(); }
      if (!CANLI || !oturum(req)) { res.writeHead(302, { Location: CANLI ? `/giris?sonra=${url.replace(/\/$/, '')}` : '/' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...(sema ? { 'X-Content-Type-Options': 'nosniff' } : GUVENLIK) });
      return res.end(req.method === 'HEAD' ? undefined : govde);
    }
    if (liveP[url]) { res.writeHead(302, { Location: '/admin' + url }); return res.end(); }   // eski adresler
    if (liveP[url]) {
      if (!CANLI || !oturum(req)) { res.writeHead(302, { Location: CANLI ? `/giris?sonra=${url}` : '/' }); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', ...GUVENLIK });
      return res.end(req.method === 'HEAD' ? undefined : liveP[url]);
    }
    const page = pages[url] || pages[url.replace(/\/$/, '') + '.html'];
    if (!page) { res.writeHead(302, { Location: '/' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : page);
  } catch (e) { if (!res.headersSent) json(res, 400, { hata: e.message }); }
}).listen(port, '0.0.0.0', () => console.log(`MAKOM panels on :${port}${CANLI ? ` · canlı bağlantı açık · ${TEK_SIFRE ? 'tek panel şifresi' : kullanicilar.size + ' kullanıcı'}${WEBHOOK ? ' · alarm bildirimi açık' : ''}` : ' · canlı bağlantı kapalı (EDGE_TOKEN ve kullanıcılar yok)'}`));
// Bulut veritabanı (DATABASE_URL): üretim kayıtları, dakikalık ölçümler ve olaylar
DB.db.dinle = () => yayinla('uretim', {});
if (CANLI) DB.kur();
