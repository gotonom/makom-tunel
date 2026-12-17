// Alarm kuralları ve alarm motoru (ISA-18.2 mantığıyla, sade hâli).
//
// Kurallar alarm-kurallari.csv dosyasında durur; bir kural kod desenine uyan her sinyal için ayrı alarm üretir
// (B?-IN-T? → üç bunkerin sekiz probu). Kural türleri:
//   ust / alt     değer eşiğin üstünde / altında (histerezis kadar geri dönünce temizlenir)
//   esit          değer eşiğe eşit (arıza biti = 1, pano anahtarı = 0 gibi)
//   kalite        PLC değeri geçersiz işaretledi, adres reddedildi veya okunamadı (sensör/kablo arızası)
//   donuk         değer "esik" saniyedir değişmiyor (PLC canlılık sayacı gibi)
//   sapma         değer referans sinyalden "esik" kadar uzak (ölçülen oda sıcaklığı ↔ reçetedeki hedef)
//   ust-sapma     değer referansın "esik" kadar üstünde (CO₂ hedefin 400 ppm üstü); alt-sapma tersi
//   yayilim       bir ünitede desene uyan sinyallerin en büyüğü ile en küçüğü arası "esik"ten fazla (prob farkı)
//   baglanti      PLC bağlantısı yok (kod deseni PLC adına uygulanır)
// Gecikme: koşul bu kadar saniye kesintisiz sürmeden alarm gelmez (anlık sıçramalar alarm olmaz).
// Koşul: "{u}-IN-S1=1 & SYS-IN-REMOTE=1" gibi; sağlanmadıkça alarm değerlendirilmez (fan duruyorken akış alarmı olmaz).
// Alarm durumu: aktif (onaysız / onaylı) → koşul kalkınca onaylıysa kapanır, onaysızsa "döndü" olarak onay bekler.
// Rafa kaldırma: bilinen bir arıza için alarm en çok 24 saat susturulur; süre dolunca kendiliğinden geri gelir.
'use strict';
const fs = require('fs');
const path = require('path');
const K = require('./kalici');

const TURLER = ['ust', 'alt', 'esit', 'kalite', 'donuk', 'sapma', 'ust-sapma', 'alt-sapma', 'yayilim', 'baglanti'];
const ONCELIK = { kritik: 1, yuksek: 2, orta: 3, dusuk: 4 };
const ONCELIK_ES = { kritik: 'kritik', critical: 'kritik', acil: 'kritik', yuksek: 'yuksek', 'yüksek': 'yuksek', high: 'yuksek', orta: 'orta', medium: 'orta', dusuk: 'dusuk', 'düşük': 'dusuk', low: 'dusuk', bilgi: 'dusuk' };
const BASLIK = ['kural', 'kod', 'tur', 'esik', 'histerezis', 'gecikme_s', 'birakma_s', 'oncelik', 'mesaj', 'yapilacak', 'kosul', 'referans', 'etkin'];
const KOTU = new Set(['gecersiz', 'adres-yok', 'okunamadi']);

function sayi(s) { if (s == null || String(s).trim() === '') return null; const v = Number(String(s).trim().replace(',', '.')); return Number.isFinite(v) ? v : NaN; }
function desen(g) {
  const r = g.replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${r}$`, 'i');
}
const uniteAl = kod => String(kod).split('-')[0];

function bol(satir, ayrac) {
  const h = []; let c = '', t = false;
  for (let i = 0; i < satir.length; i++) {
    const ch = satir[i];
    if (t) { if (ch === '"') { if (satir[i + 1] === '"') { c += '"'; i++; } else t = false; } else c += ch; }
    else if (ch === '"' && c.trim() === '') t = true;
    else if (ch === ayrac) { h.push(c.trim()); c = ''; } else c += ch;
  }
  h.push(c.trim()); return h;
}

// "A=1 & B>3 & @yazma=1" → [{kod, op, deger}]
function kosulCoz(m) {
  if (!m || !m.trim()) return { terimler: [] };
  const terimler = [];
  for (const p of m.split('&').map(x => x.trim()).filter(Boolean)) {
    const x = p.match(/^(@?[A-Za-z0-9_.{}\-?*]+)\s*(>=|<=|!=|=|>|<)\s*(-?[\d.,]+)$/);
    if (!x) return { hata: `koşul "${p}" anlaşılmadı (ör. {u}-IN-S1=1)` };
    terimler.push({ kod: x[1], op: x[2], deger: Number(x[3].replace(',', '.')) });
  }
  return { terimler };
}

function kurallariOku(metin) {
  metin = String(metin).replace(/^﻿/, '');
  const hatalar = [], kurallar = [];
  let baslik = null, ayrac = ';';
  metin.split(/\r?\n/).forEach((ham, i) => {
    const satir = ham.trim();
    if (!satir || satir.startsWith('#')) return;
    if (!baslik) { const say = c => satir.split(c).length - 1; ayrac = [';', '\t', ','].sort((a, b) => say(b) - say(a))[0]; }
    const h = bol(satir, ayrac);
    if (!baslik) { baslik = h.map(x => x.toLowerCase().replace(/[\s-]/g, '_').replace('ı', 'i')); if (!baslik.includes('kural') || !baslik.includes('tur')) hatalar.push('Başlıkta kural ve tur sütunları olmalı'); return; }
    const r = {}; baslik.forEach((k, j) => { r[k] = h[j] ?? ''; });
    const n = i + 1, ad = r.kural;
    if (!ad) return;
    const tur = (r.tur || '').toLowerCase().replace('ü', 'u');
    if (!TURLER.includes(tur)) { hatalar.push(`Satır ${n} (${ad}): tür "${r.tur}" tanınmadı (${TURLER.join(', ')})`); return; }
    const esik = sayi(r.esik), hist = sayi(r.histerezis) ?? 0, gecikme = sayi(r.gecikme_s) ?? 0, birakma = sayi(r.birakma_s) ?? 0;
    if (tur !== 'kalite' && tur !== 'baglanti' && (esik == null || Number.isNaN(esik))) { hatalar.push(`Satır ${n} (${ad}): eşik sayı olmalı`); return; }
    if ([hist, gecikme, birakma].some(v => Number.isNaN(v) || v < 0)) { hatalar.push(`Satır ${n} (${ad}): histerezis ve gecikme sıfır veya pozitif sayı olmalı`); return; }
    const oncelik = ONCELIK_ES[(r.oncelik || 'orta').toLowerCase()];
    if (!oncelik) { hatalar.push(`Satır ${n} (${ad}): öncelik "${r.oncelik}" tanınmadı (kritik, yuksek, orta, dusuk)`); return; }
    const k = kosulCoz(r.kosul);
    if (k.hata) { hatalar.push(`Satır ${n} (${ad}): ${k.hata}`); return; }
    if (/sapma/.test(tur) && !r.referans) { hatalar.push(`Satır ${n} (${ad}): ${tur} kuralı referans sinyali ister (ör. {u}-PAR-HAVA-T)`); return; }
    const etkin = !/^(hayir|hayır|no|0|kapali|kapalı)$/i.test(r.etkin || '');
    if (kurallar.some(x => x.kural === ad)) { hatalar.push(`Satır ${n}: ${ad} kural adı tekrar ediyor`); return; }
    kurallar.push({ kural: ad, kod: r.kod || '*', tur, esik, hist, gecikme, birakma, oncelik, mesaj: r.mesaj || '', yapilacak: r.yapilacak || '', kosul: r.kosul || '', terimler: k.terimler, referans: r.referans || '', etkin, satir: n, re: desen(r.kod || '*') });
  });
  return { kurallar, hatalar };
}

function kurallarCsv(kurallar) {
  const q = v => { const x = v == null ? '' : String(v); return /[;"\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
  const sy = v => v == null ? '' : String(v).replace('.', ',');
  return [BASLIK.join(';'), ...kurallar.map(k => [k.kural, k.kod, k.tur, sy(k.esik), k.hist ? sy(k.hist) : '', k.gecikme ? sy(k.gecikme) : '', k.birakma ? sy(k.birakma) : '', k.oncelik, k.mesaj, k.yapilacak, k.kosul, k.referans, k.etkin ? '' : 'hayir'].map(q).join(';'))].join('\n') + '\n';
}

class AlarmMotoru {
  constructor({ dizin, kayitDizini, olay }) {
    this.dosya = path.join(dizin, 'alarm-durum.json');
    this.kayitDizini = kayitDizini;
    this.olay = olay || (() => {});
    this.kurallar = [];
    this.aktif = new Map();       // id → alarm
    this.bekleyen = new Map();    // id → koşulun başladığı an (gecikme için)
    this.biten = new Map();       // id → koşulun kalktığı an (bırakma gecikmesi için)
    this.bloklar = {};            // ünite → { neden, kim, t }: boş bunker gibi, o ünitenin alarmları değerlendirilmez
    this.gecmis = [];             // son 300 olay
    this.surum = 1;
    this.dinleyici = () => {};
    this.sonGelen = [];           // alarm seli takibi
    this.kurallarHazir = false;   // kurallar okunmadan "görülmeyen alarmı kapat" taraması yapılmaz
    const r = K.oku(this.dosya, m => this.olay('hata', m));
    if (r.veri) { for (const a of r.veri.aktif || []) this.aktif.set(a.id, a); this.gecmis = r.veri.gecmis || []; this.bloklar = r.veri.bloklar || {}; }
  }
  kurallariYukle(kurallar) { this.kurallar = kurallar; this.kurallarHazir = true; this.degisti(); }

  // ctx: { sinyaller, deger(kod) → {deger, kalite, degisti}, plcAdi(s), plcDurum(ad), plcler, yazma, simdi }
  degerlendir(ctx) {
    const simdi = ctx.simdi, gorulen = new Set();
    for (const k of this.kurallar) {
      if (!k.etkin) continue;
      let hedefler;
      if (k.tur === 'baglanti') hedefler = ctx.plcler.filter(p => k.re.test(p)).map(p => ({ id: `${k.kural}:${p}`, kod: p, plc: p }));
      else if (k.tur === 'yayilim') {
        const g = new Map();
        for (const s of ctx.sinyaller) if (k.re.test(s.kod)) { const u = uniteAl(s.kod); if (!g.has(u)) g.set(u, []); g.get(u).push(s); }
        hedefler = [...g].map(([u, l]) => ({ id: `${k.kural}:${u}`, kod: u, grup: l, s: l[0], plc: ctx.plcAdi(l[0]) }));
      } else hedefler = ctx.sinyaller.filter(s => k.re.test(s.kod)).map(s => ({ id: `${k.kural}:${s.kod}`, kod: s.kod, s, plc: ctx.plcAdi(s) }));
      for (const h of hedefler) {
        if (k.tur !== 'baglanti' && this.bloklar[uniteAl(h.kod)]) continue;   // blokajlı ünite: alarmları kapanır (aşağıda)
        gorulen.add(h.id);
        const sonuc = this.kosul(k, h, ctx);
        if (sonuc === null) continue;   // değerlendirilemez (PLC bağlı değil, değer yok): durum korunur
        const { var: varMi, deger, ref } = sonuc;
        const a = this.aktif.get(h.id);
        if (varMi) {
          this.biten.delete(h.id);
          if (a && a.durum === 'aktif') { a.deger = deger; continue; }
          if (!this.bekleyen.has(h.id)) this.bekleyen.set(h.id, simdi);
          if (simdi - this.bekleyen.get(h.id) >= k.gecikme * 1000) { this.bekleyen.delete(h.id); this.gel(k, h, deger, ref, simdi, a); }
        } else {
          this.bekleyen.delete(h.id);
          if (a && a.durum === 'aktif' && this.temiz(k, h, ctx, sonuc)) {
            if (!this.biten.has(h.id)) this.biten.set(h.id, simdi);
            if (simdi - this.biten.get(h.id) >= k.birakma * 1000) { this.biten.delete(h.id); this.git(a, deger, simdi); }
          } else this.biten.delete(h.id);
        }
      }
    }
    // haritadan veya kurallardan kalkan alarmlar kapanır (kurallar ve harita gerçekten yüklendiyse)
    if (this.kurallarHazir && ctx.haritaHazir !== false) for (const [id, a] of this.aktif) if (!gorulen.has(id) && !a.harici) {
      this.aktif.delete(id);
      const neden = this.bloklar[a.unite] ? `${a.unite} alarmları blokajda` : 'kural veya sinyal kaldırıldı';
      this.kaydet({ t: simdi, olay: 'kaldirildi', id, kod: a.kod, oncelik: a.oncelik, mesaj: `${a.mesaj} (${neden})` });
    }
    for (const id of this.bekleyen.keys()) if (!gorulen.has(id)) this.bekleyen.delete(id);
    for (const id of this.biten.keys()) if (!gorulen.has(id)) this.biten.delete(id);
    // süresi dolan blokajlar
    for (const [u, b] of Object.entries(this.bloklar)) if (b.kadar && b.kadar <= simdi) this.blokla(u, false, 'süre doldu', 'servis');
    // raf süresi dolanlar
    for (const a of this.aktif.values()) if (a.raf && a.raf.kadar <= simdi) { this.kaydet({ t: simdi, olay: 'raftan', id: a.id, kod: a.kod, oncelik: a.oncelik, mesaj: a.mesaj, kim: 'süre doldu' }); a.raf = null; this.degisti(); }
  }

  // Koşul: {var, deger, ref} veya null (değerlendirilemez)
  kosul(k, h, ctx) {
    if (k.tur === 'baglanti') { const d = ctx.plcDurum(h.plc); return d === 'bekliyor' ? null : { var: d !== 'bagli', deger: d }; }
    if (ctx.plcDurum(h.plc) !== 'bagli') return null;
    const u = uniteAl(h.kod);
    for (const t of k.terimler) {
      let v;
      if (t.kod === '@yazma') v = ctx.yazma ? 1 : 0;
      else if (t.kod === '@adim_saat') { v = ctx.programSaat ? ctx.programSaat(u) : null; if (v == null) return { var: false }; }
      else { const x = ctx.deger(t.kod.replace(/\{u\}/g, u)); if (!x || x.kalite !== 'iyi' || x.deger == null) return { var: false }; v = x.deger; }
      if (!karsilastir(v, t.op, t.deger)) return { var: false };
    }
    if (k.tur === 'yayilim') {
      const v = h.grup.map(s => ctx.deger(s.kod)).filter(x => x && x.kalite === 'iyi' && x.deger != null).map(x => x.deger);
      if (v.length < 2) return null;
      const fark = Math.round((Math.max(...v) - Math.min(...v)) * 100) / 100;
      return { var: fark > k.esik, deger: fark };
    }
    const x = ctx.deger(h.kod);
    if (!x || !x.kalite || x.kalite === 'baglanti-yok' || x.kalite === 'plc-yok') return null;
    if (k.tur === 'kalite') return { var: KOTU.has(x.kalite), deger: x.kalite };
    if (x.kalite !== 'iyi' || x.deger == null) return null;
    const v = x.deger;
    if (k.tur === 'ust') return { var: v > k.esik, deger: v };
    if (k.tur === 'alt') return { var: v < k.esik, deger: v };
    if (k.tur === 'esit') return { var: v === k.esik, deger: v };
    if (k.tur === 'donuk') return { var: x.degisti && ctx.simdi - x.degisti > k.esik * 1000, deger: v };
    if (/sapma/.test(k.tur)) {
      const r = ctx.deger(k.referans.replace(/\{u\}/g, u));
      if (!r || r.kalite !== 'iyi' || r.deger == null) return null;
      const f = v - r.deger;
      return { var: k.tur === 'ust-sapma' ? f > k.esik : k.tur === 'alt-sapma' ? -f > k.esik : Math.abs(f) > k.esik, deger: v, ref: r.deger };
    }
    return null;
  }
  // histerezis: koşul kalktı ama eşiğe çok yakınsa alarm sürer (titreşen alarm olmasın)
  temiz(k, h, ctx, s) {
    if (!k.hist) return true;
    if (k.tur === 'ust') return s.deger <= k.esik - k.hist;
    if (k.tur === 'alt') return s.deger >= k.esik + k.hist;
    if (k.tur === 'sapma') return s.ref == null || Math.abs(s.deger - s.ref) <= k.esik - k.hist;
    if (k.tur === 'ust-sapma') return s.ref == null || s.deger - s.ref <= k.esik - k.hist;
    if (k.tur === 'alt-sapma') return s.ref == null || s.ref - s.deger <= k.esik - k.hist;
    if (k.tur === 'yayilim') return s.deger <= k.esik - k.hist;
    return true;
  }

  gel(k, h, deger, ref, simdi, eski) {
    const s = h.s || {};
    const mesaj = (k.mesaj || `${h.kod} ${k.tur}`).replace(/\{(\w+)\}/g, (m, x) => ({ kod: h.kod, aciklama: s.aciklama || h.kod, deger: bicim(deger, s), esik: bicim(k.esik, s), birim: s.birim || '', unite: uniteAl(h.kod), plc: h.plc || '', ref: bicim(ref, s) })[x] ?? m);
    const a = { id: h.id, kural: k.kural, kod: h.kod, unite: uniteAl(h.kod), oncelik: k.oncelik, mesaj, yapilacak: k.yapilacak || '', deger, esik: k.esik, birim: s.birim || '', durum: 'aktif', geldi: simdi, gitti: null, onay: null, raf: eski && eski.raf || null, tekrar: eski ? (eski.tekrar || 0) + 1 : 0 };
    this.aktif.set(h.id, a);
    // alarm seli: 10 dakikada 10'dan fazla alarm (ISA-18.2 ölçütü)
    this.sonGelen.push(simdi); this.sonGelen = this.sonGelen.filter(t => simdi - t < 600000);
    if (this.sonGelen.length === 11) this.olay('uyari', 'Son 10 dakikada 10\'dan fazla alarm geldi (alarm seli): kök nedene bakın, çoğu zaman bir bağlantı, besleme veya tek bir arıza birçok alarm doğurur');
    this.kaydet({ t: simdi, olay: 'geldi', id: a.id, kod: a.kod, oncelik: a.oncelik, mesaj, deger });
    if (!a.raf) this.olay('alarm', `[${k.oncelik.toUpperCase()}] ${mesaj}`);
  }
  git(a, deger, simdi) {
    a.gitti = simdi; a.deger = deger;
    this.kaydet({ t: simdi, olay: 'gitti', id: a.id, kod: a.kod, oncelik: a.oncelik, mesaj: a.mesaj, deger });
    if (a.onay || a.raf) this.aktif.delete(a.id); else a.durum = 'dondu';
    this.degisti();
  }
  onayla(id, kim) {
    const liste = id === '*' ? [...this.aktif.values()].filter(a => !a.onay && !a.raf) : [this.aktif.get(id)].filter(Boolean);
    if (!liste.length) return 0;
    const simdi = Date.now();
    for (const a of liste) {
      a.onay = { kim, t: simdi };
      this.kaydet({ t: simdi, olay: 'onay', id: a.id, kod: a.kod, oncelik: a.oncelik, mesaj: a.mesaj, kim });
      if (a.durum === 'dondu') this.aktif.delete(a.id);
    }
    this.degisti();
    return liste.length;
  }
  rafa(id, dakika, neden, kim) {
    const a = this.aktif.get(id); if (!a) return false;
    const simdi = Date.now();
    a.raf = { kadar: simdi + dakika * 60000, neden, kim, t: simdi };
    this.kaydet({ t: simdi, olay: 'raf', id, kod: a.kod, oncelik: a.oncelik, mesaj: `${a.mesaj} · ${dakika} dk rafta: ${neden}`, kim });
    this.degisti(); return true;
  }
  raftan(id, kim) {
    const a = this.aktif.get(id); if (!a || !a.raf) return false;
    a.raf = null; this.kaydet({ t: Date.now(), olay: 'raftan', id, kod: a.kod, oncelik: a.oncelik, mesaj: a.mesaj, kim });
    this.degisti(); return true;
  }

  // Ünite blokajı en çok 72 saat sürer (unutulan blokaj bütün bir partiyi alarmsız bırakmasın)
  blokla(unite, blok, neden, kim, saat = 24) {
    const simdi = Date.now();
    if (!blok && !this.bloklar[unite]) return;
    if (blok) this.bloklar[unite] = { neden, kim, t: simdi, kadar: simdi + Math.min(72, Math.max(1, saat)) * 3600000 }; else delete this.bloklar[unite];
    this.kaydet({ t: simdi, olay: blok ? 'blok' : 'blok-kalkti', id: `blok:${unite}`, kod: unite, oncelik: 'dusuk', mesaj: blok ? `${unite} alarmları ${Math.min(72, Math.max(1, saat))} saat blokajda: ${neden}` : `${unite} alarm blokajı kaldırıldı${neden ? ` (${neden})` : ''}`, kim });
  }
  // Servisin kendi ürettiği alarmlar (program yazamıyor gibi): kural dosyasında değil
  harici(id, varMi, a) {
    const simdi = Date.now(), e = this.aktif.get(id);
    if (varMi && !(e && e.durum === 'aktif')) {
      const y = { id, kural: 'SERVIS', kod: a.unite || 'SYS', unite: a.unite || 'SYS', oncelik: a.oncelik || 'yuksek', mesaj: a.mesaj, yapilacak: a.yapilacak || '', deger: null, durum: 'aktif', geldi: simdi, gitti: null, onay: null, raf: null, tekrar: e ? (e.tekrar || 0) + 1 : 0, harici: true };
      this.aktif.set(id, y); this.kaydet({ t: simdi, olay: 'geldi', id, kod: y.kod, oncelik: y.oncelik, mesaj: y.mesaj }); this.olay('alarm', `[${y.oncelik.toUpperCase()}] ${y.mesaj}`);
    } else if (varMi && e) { if (e.mesaj !== a.mesaj) { e.mesaj = a.mesaj; this.degisti(); } }
    else if (!varMi && e && e.durum === 'aktif') this.git(e, null, simdi);
  }
  seli() { const simdi = Date.now(); return this.sonGelen.filter(t => simdi - t < 600000).length > 10; }

  kaydet(o) {
    this.gecmis.unshift(o); if (this.gecmis.length > 300) this.gecmis.length = 300;
    try { fs.mkdirSync(this.kayitDizini, { recursive: true }); const d = new Date(o.t); fs.appendFileSync(path.join(this.kayitDizini, `alarmlar-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`), JSON.stringify(o) + '\n'); } catch (e) { /* kayıt yazılamazsa motor durmaz */ }
    this.degisti();
  }
  degisti() {
    this.surum++;
    clearTimeout(this.yazZ);
    this.yazZ = setTimeout(() => this.diskeYaz(), 500);
    this.dinleyici();
  }
  diskeYaz() {
    clearTimeout(this.yazZ);
    try { K.yaz(this.dosya, JSON.stringify({ aktif: [...this.aktif.values()], gecmis: this.gecmis.slice(0, 300), bloklar: this.bloklar })); }
    catch (e) { if (!this.yazHatasi) this.olay('hata', `Alarm durumu diske yazılamadı: ${e.message}`); this.yazHatasi = true; return; }
    this.yazHatasi = false;
  }
  durum() {
    const aktif = [...this.aktif.values()].sort((a, b) => (ONCELIK[a.oncelik] - ONCELIK[b.oncelik]) || (b.geldi - a.geldi));
    return { surum: this.surum, aktif, gecmis: this.gecmis.slice(0, 200), bloklar: this.bloklar, sel: this.seli() };
  }
}

function karsilastir(v, op, d) { return op === '=' ? v === d : op === '!=' ? v !== d : op === '>' ? v > d : op === '<' ? v < d : op === '>=' ? v >= d : v <= d; }
const KALITE_ADI = { gecersiz: 'PLC geçersiz değer gönderiyor', 'adres-yok': 'PLC adresi reddetti', okunamadi: 'okunamadı', baglanamadi: 'bağlanamadı', koptu: 'bağlantı koptu' };
function bicim(v, s) {
  if (v == null || typeof v !== 'number') return v == null ? '—' : (KALITE_ADI[v] || String(v));
  const o = s && Math.abs(s.olcek) < 1 ? Math.round(-Math.log10(Math.abs(s.olcek))) : 0;
  return v.toLocaleString('tr-TR', { minimumFractionDigits: o, maximumFractionDigits: Math.max(o, 2) });
}

module.exports = { kurallariOku, kurallarCsv, AlarmMotoru, BASLIK, TURLER, ONCELIK };
