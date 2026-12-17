// Buluttaki veritabanına kesintiye dayanıklı aktarım.
// Saha bilgisayarı ölçümleri (dakikalık özet), değişiklik ve alarm günlüklerini zaten kendi diskine yazıyor;
// bu modül o dosyaları baştan sona, kaldığı yerden (dosya + bayt) okuyup buluta gönderir. Bulut "yazdım" demeden
// imleç ilerlemez: internet günlerce kesilse de dönünce eksiksiz tamamlanır. Bellekte birikme olmaz, kaynak disktir.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const K = require('./kalici');

const AKISLAR = {
  olcum: { desen: /^olcum-(\d{4}-\d{2}-\d{2})\.jsonl(\.gz)?$/, adet: 150 },
  degisiklik: { desen: /^degisiklikler-(\d{4}-\d{2})\.jsonl(\.gz)?$/, adet: 200 },
  alarm: { desen: /^alarmlar-(\d{4}-\d{2})\.jsonl(\.gz)?$/, adet: 200 },
};
const UCUS = 60000;   // gönderilen paketin onayı bu sürede gelmezse yeniden gönderilir (kayıtlar kimlikle tekilleşir)
const AZAMI_BAYT = 512 * 1024;

class Aktarim {
  constructor({ kayitDizini, veriDizini, olay }) {
    this.kayit = kayitDizini; this.dosya = path.join(veriDizini, 'aktarim.json'); this.olay = olay || (() => {});
    const d = K.oku(this.dosya, m => this.olay('uyari', m)).veri || {};
    this.imlec = d.imlec || {};                       // akış → { dosya, bayt }
    this.uretimAck = new Set(d.uretimAck || []);      // buluta yazılmış saha kayıtları
    this.uretimSeq = d.uretimSeq || 0;                // buluttan alınan son kayıt sırası
    this.ucusta = {};                                 // akış → { imlec, zaman }
    this.gzOnbellek = null;
    this.son = {};                                    // akış → son onay zamanı (panel için)
  }
  kaydet() { try { K.yaz(this.dosya, JSON.stringify({ imlec: this.imlec, uretimAck: [...this.uretimAck], uretimSeq: this.uretimSeq })); } catch (e) { this.olay('hata', `Aktarım imleci yazılamadı: ${e.message}`); } }

  dosyalar(ad) {
    let l; try { l = fs.readdirSync(this.kayit); } catch (e) { return []; }
    const m = new Map();
    for (const f of l) { const x = f.match(AKISLAR[ad].desen); if (x) { const temel = f.replace(/\.gz$/, ''); if (!m.has(temel) || !x[2]) m.set(temel, f); } }
    return [...m.entries()].sort((a, b) => a[0] < b[0] ? -1 : 1);   // [[temel ad, gerçek dosya]]
  }
  icerik(gercek) {
    const tam = path.join(this.kayit, gercek);
    if (!gercek.endsWith('.gz')) return { oku: (bas, n) => { const fd = fs.openSync(tam, 'r'); try { const b = Buffer.alloc(n); const k = fs.readSync(fd, b, 0, n, bas); return b.subarray(0, k); } finally { fs.closeSync(fd); } }, boy: fs.statSync(tam).size };
    if (!this.gzOnbellek || this.gzOnbellek.ad !== gercek) this.gzOnbellek = { ad: gercek, buf: zlib.gunzipSync(fs.readFileSync(tam)) };
    const buf = this.gzOnbellek.buf;
    return { oku: (bas, n) => buf.subarray(bas, bas + n), boy: buf.length };
  }
  // imleçten sonraki tam satırlar; dosya bitip sonraki varsa ona geçer
  oku(ad) {
    const liste = this.dosyalar(ad), azami = AKISLAR[ad].adet, satirlar = [];
    let im = this.imlec[ad] || { dosya: '', bayt: 0 };
    let i = liste.findIndex(([t]) => t >= im.dosya);
    if (i < 0) return { satirlar, imlec: im };
    if (liste[i][0] !== im.dosya) im = { dosya: liste[i][0], bayt: 0 };   // eski dosya silinmiş ya da ilk kez
    while (i < liste.length && satirlar.length < azami) {
      const [temel, gercek] = liste[i];
      let c; try { c = this.icerik(gercek); } catch (e) { this.olay('uyari', `Aktarım: ${gercek} okunamadı: ${e.message}`); i++; continue; }
      if (im.bayt < c.boy) {
        const b = c.oku(im.bayt, Math.min(AZAMI_BAYT, c.boy - im.bayt));
        let bas = 0;
        while (satirlar.length < azami) {
          const son = b.indexOf(10, bas); if (son < 0) break;
          const metin = b.subarray(bas, son).toString('utf8');
          const konum = im.bayt + bas; bas = son + 1;
          if (!metin.trim()) continue;
          try { satirlar.push({ id: `${ad}:${temel}:${konum}`, o: JSON.parse(metin) }); } catch (e) { /* bozuk satır atlanır */ }
        }
        im = { dosya: temel, bayt: im.bayt + bas };
        if (im.bayt < c.boy) break;            // dosyada daha var (paket doldu ya da yarım satır)
      }
      if (i === liste.length - 1) break;         // son dosya: yazılmaya devam ediyor
      i++; im = { dosya: liste[i][0], bayt: 0 };
    }
    return { satirlar, imlec: im };
  }
  // bulut veritabanı varsa gönderilecek paket
  paket(db, uretimBekleyen) {
    if (!db) return null;
    const p = { akis: {}, akisSon: {}, uretim: uretimBekleyen.filter(k => !this.uretimAck.has(k.id)).slice(0, 200), uretimSeq: this.uretimSeq };
    const simdi = Date.now();
    for (const ad of Object.keys(AKISLAR)) {
      const u = this.ucusta[ad]; if (u && simdi - u.zaman < UCUS) continue;
      const { satirlar, imlec } = this.oku(ad);
      if (!satirlar.length) { if (imlec.dosya !== (this.imlec[ad] || {}).dosya || imlec.bayt !== (this.imlec[ad] || {}).bayt) { this.imlec[ad] = imlec; this.kaydet(); } continue; }
      p.akis[ad] = satirlar; p.akisSon[ad] = imlec; this.ucusta[ad] = { imlec, zaman: simdi };
    }
    return p;
  }
  onay(j) {
    let degisti = false;
    for (const [ad, im] of Object.entries((j && j.akisAck) || {})) {
      const u = this.ucusta[ad];
      if (u && u.imlec.dosya === im.dosya && u.imlec.bayt === im.bayt) { this.imlec[ad] = im; delete this.ucusta[ad]; this.son[ad] = Date.now(); degisti = true; }
    }
    for (const id of (j && j.uretimAck) || []) if (!this.uretimAck.has(id)) { this.uretimAck.add(id); degisti = true; }
    if (degisti) this.kaydet();
  }
  hata() { this.ucusta = {}; }
  durum() {
    const r = {};
    for (const ad of Object.keys(AKISLAR)) { const l = this.dosyalar(ad), im = this.imlec[ad]; r[ad] = { imlec: im || null, dosyaSayisi: l.length, son: this.son[ad] || null, bekleyenDosya: im ? l.filter(([t]) => t > im.dosya).length : l.length }; }
    return r;
  }
}
module.exports = { Aktarim, AKISLAR };
