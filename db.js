// Bulut veritabanı (Supabase / Postgres). DATABASE_URL yoksa kapalıdır; panel ve canlı bağlantı yine çalışır,
// üretim kayıtları da saha bilgisayarında tutulur.
'use strict';
const fs = require('fs');
const path = require('path');
const U = require('./edge/uretim');

const URL_ = process.env.DATABASE_URL || '';
let pool = null;
const db = { hazir: false, hata: '', kayitlar: [], ids: new Set(), sonSeq: 0 };

function satir(r) {
  return { id: r.id, seq: Number(r.seq), tur: r.tur, zaman: new Date(r.zaman).getTime(), parti: r.parti, unite: r.unite, veri: r.veri, kim: r.kim, kaynak: r.kaynak, olusturma: new Date(r.olusturma).getTime() };
}
function onbellek(r) { const k = satir(r); if (db.ids.has(k.id)) return null; db.kayitlar.push(k); db.ids.add(k.id); if (k.seq > db.sonSeq) db.sonSeq = k.seq; return k; }

async function kur() {
  if (!URL_) return;
  const { Pool } = require('pg');
  const yerel = /@(localhost|127\.0\.0\.1)[:/]/.test(URL_) || /host=\/|^postgres(ql)?:\/\/[^@]*$/.test(URL_);
  pool = new Pool({ connectionString: URL_, ssl: yerel ? false : { rejectUnauthorized: false }, max: 4, idleTimeoutMillis: 30000, connectionTimeoutMillis: 10000 });
  pool.on('error', e => { db.hata = e.message; console.log(`Veritabanı bağlantı hatası: ${e.message}`); });
  for (let deneme = 1; ; deneme++) {
    try {
      await pool.query(fs.readFileSync(path.join(__dirname, 'db', 'sema.sql'), 'utf8'));
      const r = await pool.query('select * from uretim_kayit order by seq');
      for (const x of r.rows) onbellek(x);
      db.hazir = true; db.hata = '';
      console.log(`Veritabanı hazır: ${db.kayitlar.length} üretim kaydı`);
      return;
    } catch (e) {
      db.hata = e.message; console.log(`Veritabanı kurulamadı (${deneme}. deneme): ${e.message}`);
      await new Promise(r => setTimeout(r, Math.min(60000, 5000 * deneme)));
    }
  }
}

const INSERT_KAYIT = `insert into uretim_kayit (id, tur, zaman, parti, unite, veri, kim, kaynak, olusturma)
  select (x->>'id')::uuid, x->>'tur', to_timestamp((x->>'zaman')::double precision / 1000), x->>'parti', x->>'unite', coalesce(x->'veri', '{}'::jsonb), x->>'kim', x->>'kaynak',
    to_timestamp((x->>'olusturma')::double precision / 1000)
  from jsonb_array_elements($1::jsonb) x on conflict (id) do nothing`;

async function kayitEkle(liste) {
  if (!liste.length) return [];
  await pool.query(INSERT_KAYIT, [JSON.stringify(liste)]);
  const r = await pool.query('select * from uretim_kayit where id = any($1::uuid[]) order by seq', [liste.map(k => k.id)]);
  const yeni = []; for (const x of r.rows) { const k = onbellek(x); if (k) yeni.push(k); }
  return r.rows.map(x => x.id);
}

async function olcumEkle(satirlar) {
  const l = satirlar.map(s => s.o).filter(o => o && o.t && o.u && o.d);
  if (!l.length) return;
  await pool.query(`insert into olcum_dakika (t, unite, n, d, m)
    select (x->>'t')::timestamptz, x->>'u', (x->>'n')::int, x->'d', x->'m' from jsonb_array_elements($1::jsonb) x on conflict do nothing`, [JSON.stringify(l)]);
}

async function olayEkle(akis, satirlar) {
  const l = satirlar.map(({ id, o }) => {
    const t = Number.isFinite(o.t) ? o.t : Date.parse(o.t);
    if (!Number.isFinite(t)) return null;
    const kod = o.kod || null, unite = o.unite || (kod ? String(kod).split('-')[0] : null);
    return { id, akis, t, tur: akis === 'alarm' ? o.olay : o.tur, unite, kod, kim: o.kim || null, veri: o };
  }).filter(Boolean);
  if (!l.length) return;
  await pool.query(`insert into olay (id, akis, t, tur, unite, kod, kim, veri)
    select x->>'id', x->>'akis', to_timestamp((x->>'t')::double precision / 1000), x->>'tur', x->>'unite', x->>'kod', x->>'kim', x->'veri'
    from jsonb_array_elements($1::jsonb) x on conflict (id) do nothing`, [JSON.stringify(l)]);
}

// Saha bilgisayarının gönderdiği paket. Onaylar bir sonraki cevapta döner (senkron yanıtı veritabanını beklemez).
const ack = { akis: {}, uretim: [] };
const ucusta = {};
function sahadan(b) {
  if (!db.hazir) return;
  for (const [ad, satirlar] of Object.entries(b.akis || {})) {
    const son = (b.akisSon || {})[ad]; if (!son || !Array.isArray(satirlar) || ucusta[ad]) continue;
    ucusta[ad] = true;
    const is = ad === 'olcum' ? olcumEkle(satirlar) : ad === 'degisiklik' || ad === 'alarm' ? olayEkle(ad, satirlar) : null;
    if (!is) { delete ucusta[ad]; continue; }
    is.then(() => { ack.akis[ad] = son; }, e => { db.hata = e.message; console.log(`Aktarım (${ad}) yazılamadı: ${e.message}`); }).finally(() => { delete ucusta[ad]; });
  }
  const kayitlar = (b.uretim || []).filter(k => U.bicimli(k)).map(k => ({ ...k, kaynak: 'saha' }));
  if (kayitlar.length && !ucusta.uretim) {
    ucusta.uretim = true;
    kayitEkle(kayitlar).then(ids => { ack.uretim.push(...ids); if (db.dinle) db.dinle(); }, e => { db.hata = e.message; console.log(`Üretim kayıtları yazılamadı: ${e.message}`); })
      .finally(() => { delete ucusta.uretim; });
  }
}
function cevap(uretimSeq) {
  if (!db.hazir) return { db: false };
  const r = { db: true, akisAck: ack.akis, uretimAck: ack.uretim.splice(0), uretimYeni: db.kayitlar.filter(k => k.kaynak === 'bulut' && k.seq > (uretimSeq || 0)).slice(0, 200) };
  ack.akis = {};
  return r;
}

// Buluttaki panelden girilen kayıt
async function panelden(g, kim) {
  const [h, k] = U.dogrula(g, { kim, kaynak: 'bulut', baglam: U.baglamKur(db.kayitlar) });
  if (h) { if (g && db.ids.has(String(g.id || '').toLowerCase())) return [200, { tamam: true, tekrar: true }]; return [400, { hata: h }]; }
  await kayitEkle([k]);
  if (db.dinle) db.dinle();
  return [200, { tamam: true, kayit: db.kayitlar.find(x => x.id === k.id) || k }];
}

// Yönetim kaydı: panele kim girdi, hangi komutu gönderdi, sonuç ne oldu. Bulut sunucusu yazar (olay tablosu, akis = 'yonetim').
// Sahada PLC'ye gerçekten yazılanlar ayrıca saha bilgisayarından 'degisiklik' akışıyla gelir; ikisi birlikte tam izdir.
function yonetim(o) {
  if (!db.hazir) return;
  const t = Date.now();
  pool.query(`insert into olay (id, akis, t, tur, unite, kod, kim, veri) values ($1, 'yonetim', to_timestamp($2::double precision / 1000), $3, $4, $5, $6, $7::jsonb) on conflict (id) do nothing`,
    [`yonetim:${t}:${require('crypto').randomBytes(6).toString('hex')}`, t, o.tur, o.kod ? String(o.kod).split('-')[0] : null, o.kod || null, o.kim || null, JSON.stringify({ ...o, t })])
    .catch(e => console.log(`Yönetim kaydı yazılamadı: ${e.message}`));
}
async function kayitListe(limit = 500) {
  const r = await pool.query(`select akis, t, tur, kod, kim, veri from olay where akis in ('yonetim', 'degisiklik') and coalesce(tur, '') <> 'program-yazma' order by t desc limit $1`, [limit]);
  return r.rows.map(x => ({ t: new Date(x.t).getTime(), akis: x.akis, tur: x.tur, kod: x.kod, kim: x.kim, mesaj: x.veri.mesaj, kaynak: x.veri.kaynak, rol: x.veri.rol, sonuc: x.veri.sonuc, ip: x.veri.ip }));
}

module.exports = { db, kur, sahadan, cevap, panelden, yonetim, kayitListe };
