// Serves the MAKOM panels (static pages in docs/) on Railway's $PORT,
// and, when EDGE_TOKEN and PANEL_SIFRE are set, the cloud side of the plant link:
//
//   saha bilgisayarı (edge/servis.js) ──HTTPS, her saniye──▶ bu sunucu ◀── giriş yapmış panel
//
// The plant computer always calls out (no port is opened at the plant). Every second it posts the PLC
// values and picks up queued commands; it checks each command against its own whitelist and limits before
// anything reaches the PLC. Visitors without a session keep seeing the demo simulation.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DOCS = path.join(__dirname, 'docs');
const pages = {};
for (const f of fs.readdirSync(DOCS)) if (f.endsWith('.html')) pages['/' + f] = fs.readFileSync(path.join(DOCS, f));
pages['/'] = pages['/index.html'];
pages['/sinyaller'] = fs.readFileSync(path.join(__dirname, 'edge', 'sinyaller.html'));
// share cards (Open Graph images)
const images = {};
for (const f of fs.readdirSync(path.join(DOCS, 'og'))) if (f.endsWith('.png')) images['/og/' + f] = fs.readFileSync(path.join(DOCS, 'og', f));
const port = process.env.PORT || 3000;

const EDGE_TOKEN = process.env.EDGE_TOKEN || '';
const PANEL_SIFRE = process.env.PANEL_SIFRE || '';
const CANLI = EDGE_TOKEN.length >= 24 && PANEL_SIFRE.length >= 8;

/* ---------- oturum ---------- */
const oturumlar = new Map();            // id → bitiş zamanı
const OTURUM_SURE = 12 * 3600 * 1000;
const denemeler = new Map();            // ip → son giriş denemeleri
function esit(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function oturumVar(req) {
  const c = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('makom_oturum='));
  if (!c) return false;
  const id = c.slice('makom_oturum='.length), bitis = oturumlar.get(id);
  if (!bitis || bitis < Date.now()) { oturumlar.delete(id); return false; }
  return true;
}
function ip(req) { return (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress; }

/* ---------- saha bilgisayarının son durumu ---------- */
let edge = { son: 0, ayar: null, harita: null, haritaSurum: null, anlik: null, olaylar: [] };
const kuyruk = [];                      // panelden gelen, saha bilgisayarının henüz almadığı komutlar
const bekleyen = new Map();             // komut id → { coz, zamanlayici }
const edgeBagli = () => Date.now() - edge.son < 5000;
const BOS_AYAR = { plc: { host: '—', port: 0, birim_no: 0 }, adres_tabani: 0, kelime_sirasi: '', yazma: false, okuma_araligi_ms: 1000 };
const BOS_HARITA = { dosya: '—', yuklendi: null, hatalar: [], istek: 0, sinyaller: [] };

function anlik() {
  const a = edge.anlik || { t: Date.now(), d: {}, yazmalar: {}, baglanti: {} };
  if (edgeBagli()) return a;
  return { t: Date.now(), d: {}, yazmalar: a.yazmalar || {},
    baglanti: { ...a.baglanti, durum: 'edge-yok', hata: edge.son ? `Saha bilgisayarından ${Math.round((Date.now() - edge.son) / 1000)} s'dir haber yok` : 'Saha bilgisayarı henüz bağlanmadı' } };
}
function tamDurum() {
  return { servis: 'makom-edge', bulut: true, edgeSon: edge.son, ayar: edge.ayar || BOS_AYAR, harita: edge.harita || BOS_HARITA, olaylar: edge.olaylar.slice(0, 50), ...anlik() };
}

const akislar = new Set();
function yayinla(tur, veri) { const m = `event: ${tur}\ndata: ${JSON.stringify(veri)}\n\n`; for (const r of akislar) r.write(m); }
// saha bilgisayarı susarsa panellere bağlantı yok bilgisi gitsin; proxy bağlantıyı kapatmasın diye boş satır
setInterval(() => { if (!edgeBagli()) yayinla('degerler', anlik()); for (const r of akislar) r.write(': \n\n'); }, 3000);

function edgeSenk(b) {
  edge.son = Date.now();
  if (b.ayar) edge.ayar = b.ayar;
  if (b.anlik) edge.anlik = b.anlik;
  if (b.harita) { edge.harita = b.harita; edge.haritaSurum = b.haritaSurum; yayinla('harita', {}); }
  for (const o of (b.olaylar || []).slice(-200)) { edge.olaylar.unshift(o); yayinla('olay', o); }
  if (edge.olaylar.length > 200) edge.olaylar.length = 200;
  for (const s of b.sonuclar || []) { const p = bekleyen.get(s.id); if (p) { clearTimeout(p.zamanlayici); bekleyen.delete(s.id); p.coz([s.kod, s.yanit]); } }
  yayinla('degerler', anlik());
  const simdi = Date.now();
  return { haritaIste: !edge.harita || b.haritaSurum !== edge.haritaSurum, komutlar: kuyruk.splice(0).map(k => ({ ...k, yas_ms: simdi - k.zaman })) };
}

function komut(k) {
  if (!edgeBagli()) return Promise.resolve([503, { hata: 'Saha bilgisayarı buluta bağlı değil; komut gönderilmedi' }]);
  const id = crypto.randomUUID();
  kuyruk.push({ id, ...k, zaman: Date.now() });
  return new Promise(coz => {
    const zamanlayici = setTimeout(() => {
      bekleyen.delete(id);
      const i = kuyruk.findIndex(x => x.id === id); if (i >= 0) kuyruk.splice(i, 1);
      coz([504, { hata: 'Saha bilgisayarı 8 saniyede cevap vermedi; komut iptal edildi' }]);
    }, 8000);
    bekleyen.set(id, { coz, zamanlayici });
  });
}

/* ---------- HTTP ---------- */
function json(res, kod, veri, basliklar = {}) { res.writeHead(kod, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...basliklar }); res.end(JSON.stringify(veri)); }
function govde(req, sinir) {
  return new Promise((ok, red) => {
    if (!/application\/json/.test(req.headers['content-type'] || '')) return red(new Error('JSON bekleniyor'));
    const parcalar = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > sinir) { red(new Error('Gövde çok büyük')); req.destroy(); } else parcalar.push(c); });
    req.on('end', () => { try { ok(JSON.parse(Buffer.concat(parcalar).toString('utf8') || '{}')); } catch (e) { red(new Error('JSON okunamadı')); } });
  });
}

const GIRIS = `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>MAKOM · Giriş</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a2463;font:15px system-ui,-apple-system,sans-serif;color:#14213d}
form{background:#fff;padding:28px;border-radius:14px;width:min(340px,90vw);display:grid;gap:12px}h1{margin:0 0 4px;font-size:19px;color:#0a2463}p{margin:0;color:#5b6478;font-size:13px}
input{font:inherit;padding:10px 12px;border:1px solid #cfd5e2;border-radius:8px}button{font:inherit;font-weight:600;padding:10px;border:0;border-radius:8px;background:#0a2463;color:#fff;cursor:pointer}#m{color:#c0262d;min-height:1em}</style></head>
<body><form id="f"><h1>MAKOM canlı panel</h1><p>Tesisten gelen canlı veri ve komutlar için giriş yapın. Girişsiz ziyaretçiler demo simülasyonunu görür.</p>
<input type="password" id="s" autocomplete="current-password" placeholder="Panel şifresi" required autofocus><button>Giriş</button><span id="m" role="status"></span></form>
<script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const r=await fetch('/api/giris',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sifre:document.getElementById('s').value})});
if(r.ok){const n=new URLSearchParams(location.search).get('sonra')||'/sinyaller';location.href=/^\\/[a-z0-9.\\-]*$/i.test(n)?n:'/sinyaller';}else document.getElementById('m').textContent=(await r.json()).hata;};</script></body></html>`;

http.createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  try {
    if (url.startsWith('/api/')) {
      if (!CANLI) return json(res, 404, { hata: 'Canlı bağlantı bu sunucuda kapalı' });
      // saha bilgisayarı
      if (url === '/api/edge/senk' && req.method === 'POST') {
        const t = (req.headers.authorization || '').replace(/^Bearer /, '');
        if (!esit(t, EDGE_TOKEN)) return json(res, 401, { hata: 'Yetkisiz' });
        return json(res, 200, edgeSenk(await govde(req, 3e6)));
      }
      if (url === '/api/giris' && req.method === 'POST') {
        const k = ip(req), simdi = Date.now(), d = (denemeler.get(k) || []).filter(t => simdi - t < 60000);
        if (d.length >= 5) return json(res, 429, { hata: 'Çok fazla deneme; bir dakika sonra tekrar deneyin' });
        d.push(simdi); denemeler.set(k, d);
        const b = await govde(req, 2000);
        if (!esit(b.sifre || '', PANEL_SIFRE)) return json(res, 401, { hata: 'Şifre yanlış' });
        const id = crypto.randomBytes(32).toString('hex');
        oturumlar.set(id, simdi + OTURUM_SURE);
        const guvenli = (req.headers['x-forwarded-proto'] || '') === 'https' ? '; Secure' : '';
        return json(res, 200, { tamam: true }, { 'Set-Cookie': `makom_oturum=${id}; HttpOnly; Path=/; Max-Age=${OTURUM_SURE / 1000}; SameSite=Strict${guvenli}` });
      }
      if (url === '/api/cikis' && req.method === 'POST') return json(res, 200, { tamam: true }, { 'Set-Cookie': 'makom_oturum=; HttpOnly; Path=/; Max-Age=0; SameSite=Strict' });
      // giriş yapmış panel
      if (!oturumVar(req)) return json(res, 401, { hata: 'Giriş gerekli', giris: '/giris' });
      if (url === '/api/durum' && req.method === 'GET') return json(res, 200, tamDurum());
      if (url === '/api/akis' && req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
        res.write(`event: degerler\ndata: ${JSON.stringify(anlik())}\n\n`);
        akislar.add(res); req.on('close', () => akislar.delete(res));
        return;
      }
      if (url === '/api/yaz' && req.method === 'POST') {
        const b = await govde(req, 2000);
        const deger = Number(b.deger);
        if (typeof b.kod !== 'string' || !/^[A-Z0-9-]{3,40}$/.test(b.kod) || !Number.isFinite(deger)) return json(res, 400, { hata: 'Kod ve sayı değer gerekli' });
        const [k, v] = await komut({ tur: 'yaz', kod: b.kod, deger });
        return json(res, k, v);
      }
      if (url === '/api/uzaktan' && req.method === 'POST') {
        const b = await govde(req, 2000);
        const [k, v] = await komut({ tur: 'uzaktan', iste: !!b.iste });
        return json(res, k, v);
      }
      return json(res, 404, { hata: 'Bulunamadı' });
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    if (images[url]) {
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
      return res.end(req.method === 'HEAD' ? undefined : images[url]);
    }
    if (url === '/giris') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY' });
      return res.end(req.method === 'HEAD' ? undefined : GIRIS);
    }
    if (url === '/sinyaller' && !oturumVar(req)) { res.writeHead(302, { Location: '/giris?sonra=/sinyaller' }); return res.end(); }
    const page = pages[url] || pages[url.replace(/\/$/, '') + '.html'];
    if (!page) { res.writeHead(302, { Location: '/' }); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff' });
    res.end(req.method === 'HEAD' ? undefined : page);
  } catch (e) { if (!res.headersSent) json(res, 400, { hata: e.message }); }
}).listen(port, '0.0.0.0', () => console.log(`MAKOM panels on :${port}${CANLI ? ' · canlı bağlantı açık' : ' · canlı bağlantı kapalı (EDGE_TOKEN, PANEL_SIFRE yok)'}`));
