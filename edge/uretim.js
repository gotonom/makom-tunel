// Üretim kayıtları: parti, dolum/boşaltma, analiz, hasat, gözlem, iptal.
// Aynı dosya saha servisinde, bulut sunucusunda (doğrulama) ve tarayıcıda (formlar, özet) kullanılır.
// Kayıtlar değişmez: düzeltme = eskisini iptal edip yenisini girmek. Böylece kim neyi ne zaman girdi kaybolmaz
// ve iki taraf (saha, bulut) aynı kaydı iki kez alsa da kimliğinden (id) tanır.
(function (kok, yap) { if (typeof module === 'object' && module.exports) module.exports = yap(); else kok.U = yap(); })(this, function () {
'use strict';

const ASAMA = [['hammadde', 'Hammadde'], ['karisim', 'Karışım / ıslatma'], ['faz1-sonu', 'Faz I sonu (bunker)'], ['faz2-sonu', 'Faz II sonu (pastörizasyon)'],
  ['faz3-sonu', 'Faz III sonu (misel)'], ['kapak', 'Kapak toprağı'], ['diger', 'Diğer']];
const KONU = [['hastalik', 'Hastalık'], ['zararli', 'Zararlı (sinek, akar…)'], ['kalite', 'Ürün kalitesi'], ['ekipman', 'Ekipman / arıza'], ['diger', 'Diğer']];
const HAMMADDE = ['Buğday samanı', 'Arpa samanı', 'Tavuk gübresi', 'At gübresi', 'Alçı', 'Üre', 'Amonyum sülfat', 'Melas', 'Soya küspesi', 'Su'];

const parti = { ad: 'parti', etiket: 'Parti', tip: 'parti', zorunlu: true };
const zaman = { ad: 'zaman', etiket: 'Zaman', tip: 'zaman', zorunlu: true };
const not = { ad: 'not', etiket: 'Not', tip: 'yazi' };
const TURLER = {
  parti: { ad: 'Yeni parti', kisa: 'Parti', aciklama: 'Bir kompost partisinin kimliği ve hammaddeleri. Sonraki bütün kayıtlar bu koda bağlanır.',
    alanlar: [
      { ad: 'parti', etiket: 'Parti kodu', tip: 'metin', zorunlu: true, ipucu: 'ör. 2026-51-A · harf, rakam, - . / _' },
      { ...zaman, etiket: 'Başlangıç (karışım)' },
      { ad: 'urun', etiket: 'Ürün', tip: 'secim', secenek: [['kompost', 'Kompost (mantar)'], ['diger', 'Diğer']], varsayilan: 'kompost' },
      { ad: 'hammaddeler', etiket: 'Hammaddeler', tip: 'liste', alanlar: [
        { ad: 'ad', etiket: 'Hammadde', tip: 'metin', oneri: HAMMADDE, zorunlu: true },
        { ad: 'kg', etiket: 'Miktar (kg)', tip: 'sayi', min: 0, max: 1e7 },
        { ad: 'tedarikci', etiket: 'Tedarikçi / lot', tip: 'metin' }] },
      not] },
  hareket: { ad: 'Dolum / boşaltma', kisa: 'Hareket', aciklama: 'Partinin hangi üniteye ne zaman girip çıktığı. Hasadı süreçle eşleştiren halka budur.',
    alanlar: [
      { ad: 'islem', etiket: 'İşlem', tip: 'secim', zorunlu: true, secenek: [['dolum', 'Dolum (ünite doldu)'], ['bosaltma', 'Boşaltma (ünite boşaldı)']] },
      { ad: 'unite', etiket: 'Ünite', tip: 'unite', zorunlu: true },
      parti, zaman,
      { ad: 'ton', etiket: 'Miktar (ton)', tip: 'sayi', min: 0, max: 2000, ipucu: 'kantar ya da tahmini' },
      not] },
  analiz: { ad: 'Analiz', kisa: 'Analiz', aciklama: 'Laboratuvar ya da sahada ölçülen kompost değerleri. Boş bırakılan değer ölçülmemiş sayılır.',
    alanlar: [
      parti,
      { ad: 'asama', etiket: 'Aşama', tip: 'secim', zorunlu: true, secenek: ASAMA },
      { ad: 'unite', etiket: 'Ünite', tip: 'unite' },
      { ...zaman, etiket: 'Numune zamanı' },
      { ad: 'nem', etiket: 'Nem', birim: '%', tip: 'sayi', min: 0, max: 100 },
      { ad: 'azot', etiket: 'Azot (N)', birim: '% KM', tip: 'sayi', min: 0, max: 10 },
      { ad: 'kul', etiket: 'Kül', birim: '% KM', tip: 'sayi', min: 0, max: 80 },
      { ad: 'ph', etiket: 'pH', tip: 'sayi', min: 0, max: 14 },
      { ad: 'cn', etiket: 'C/N', tip: 'sayi', min: 0, max: 200 },
      { ad: 'nh3', etiket: 'NH₃', birim: 'ppm', tip: 'sayi', min: 0, max: 10000 },
      { ad: 'misel', etiket: 'Misel türü ve oranı', tip: 'metin', ipucu: 'Faz III için, ör. Sylvan A15 · %0,7' },
      { ad: 'laboratuvar', etiket: 'Laboratuvar', tip: 'metin' },
      not] },
  hasat: { ad: 'Hasat', kisa: 'Hasat', aciklama: 'Odadan toplanan ürün. Flush başına bir kayıt ya da gün gün ayrı kayıtlar girilebilir.',
    alanlar: [
      { ad: 'unite', etiket: 'Oda', tip: 'unite', sinif: 'O', zorunlu: true },
      parti,
      { ad: 'flush', etiket: 'Flush', tip: 'secim', zorunlu: true, secenek: [['1', '1. flush'], ['2', '2. flush'], ['3', '3. flush'], ['4', '4. flush']] },
      { ...zaman, etiket: 'Hasat günü' },
      { ad: 'kg', etiket: 'Toplam', birim: 'kg', tip: 'sayi', zorunlu: true, min: 0, max: 1e6 },
      { ad: 'kg_birinci', etiket: '1. sınıf', birim: 'kg', tip: 'sayi', min: 0, max: 1e6 },
      { ad: 'kg_ikinci', etiket: '2. sınıf', birim: 'kg', tip: 'sayi', min: 0, max: 1e6 },
      not] },
  gozlem: { ad: 'Gözlem', kisa: 'Gözlem', aciklama: 'Hastalık, zararlı, kalite sorunu, arıza: sayıya dökülmeyen ama sonucu etkileyen her şey.',
    alanlar: [
      { ad: 'unite', etiket: 'Ünite', tip: 'unite', zorunlu: true },
      { ...parti, zorunlu: false },
      zaman,
      { ad: 'konu', etiket: 'Konu', tip: 'secim', zorunlu: true, secenek: KONU },
      { ad: 'siddet', etiket: 'Şiddet', tip: 'secim', secenek: [['1', 'Hafif'], ['2', 'Orta'], ['3', 'Ağır']], varsayilan: '1' },
      { ad: 'aciklama', etiket: 'Açıklama', tip: 'yazi', zorunlu: true }] },
  iptal: { ad: 'İptal', kisa: 'İptal', gizli: true,
    alanlar: [{ ad: 'hedef', etiket: 'İptal edilen kayıt', tip: 'metin', zorunlu: true }, { ad: 'neden', etiket: 'Neden', tip: 'yazi', zorunlu: true }] },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PARTI_KOD = /^[A-Za-z0-9ÇĞİÖŞÜçğıöşü][A-Za-z0-9ÇĞİÖŞÜçğıöşü._\-\/]{1,39}$/;
const UNITE = /^[A-Z]{1,4}\d{1,3}$/;
// "42000", "42 000", "42.000", "38.000,5", "2,1", "2.1" → sayı (Türkçe binlik nokta ve ondalık virgül)
const sayiOku = x => {
  if (x == null || String(x).trim() === '') return null; if (typeof x === 'number') return Number.isFinite(x) ? x : NaN;
  let t = String(x).trim().replace(/\s/g, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) t = t.replace(/\./g, '');
  const v = Number(t.replace(',', '.')); return Number.isFinite(v) ? v : NaN;
};
const yeniId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : require('crypto').randomUUID());

// girdi → [hata] ya da [null, kayıt]. baglam: { partiVar(kod), kayit(id) } ilişkileri denetler (verilmezse denetlenmez).
function dogrula(g, { kim, kaynak, simdi = Date.now(), baglam } = {}) {
  g = g || {};
  const T = TURLER[g.tur]; if (!T) return [`Bilinmeyen kayıt türü: ${g.tur}`];
  const veri = {}, k = { id: UUID.test(String(g.id || '')) ? String(g.id).toLowerCase() : yeniId(), tur: g.tur, zaman: simdi, parti: null, unite: null, veri, kim: String(kim || 'saha').slice(0, 40), kaynak: kaynak || 'saha', olusturma: simdi };
  for (const a of T.alanlar) {
    let v = g[a.ad];
    const bos = v == null || (typeof v === 'string' && !v.trim()) || (Array.isArray(v) && !v.length);
    if (bos) { if (a.zorunlu) return [`${a.etiket} gerekli`]; if (a.varsayilan != null) v = a.varsayilan; else continue; }
    if (a.tip === 'zaman') {
      const t = typeof v === 'number' ? v : Date.parse(String(v));
      if (!Number.isFinite(t)) return [`${a.etiket} okunamadı`];
      if (t > simdi + 3600000) return [`${a.etiket} ileri bir tarih olamaz`];
      if (t < Date.parse('2020-01-01')) return [`${a.etiket} çok eski`];
      k.zaman = t; continue;
    }
    if (a.tip === 'sayi') {
      const x = sayiOku(v); if (Number.isNaN(x)) return [`${a.etiket}: sayı bekleniyor`];
      if (a.min != null && x < a.min || a.max != null && x > a.max) return [`${a.etiket} ${a.min}–${a.max} aralığında olmalı`];
      veri[a.ad] = x; continue;
    }
    if (a.tip === 'secim') { v = String(v); if (!a.secenek.some(s => s[0] === v)) return [`${a.etiket}: geçersiz seçim`]; veri[a.ad] = v; continue; }
    if (a.tip === 'unite') {
      v = String(v).trim().toUpperCase(); if (!UNITE.test(v)) return [`${a.etiket}: ünite kodu bekleniyor (ör. R2, O05)`];
      if (a.sinif && !v.startsWith(a.sinif)) return [`${a.etiket}: ${a.sinif} ile başlayan bir ünite seçin`];
      k.unite = v; continue;
    }
    if (a.tip === 'parti' || a.ad === 'parti') {
      v = String(v).trim(); if (!PARTI_KOD.test(v)) return [`${a.etiket} kodu geçersiz (2–40 karakter: harf, rakam, - . / _)`];
      k.parti = v; continue;
    }
    if (a.tip === 'liste') {
      if (!Array.isArray(v)) return [`${a.etiket}: liste bekleniyor`];
      const l = [];
      for (const s of v.slice(0, 40)) {
        const o = {}; let dolu = false;
        for (const b of a.alanlar) {
          const x = s && s[b.ad]; if (x == null || String(x).trim() === '') continue;
          if (b.tip === 'sayi') { const n = sayiOku(x); if (Number.isNaN(n) || b.min != null && n < b.min || b.max != null && n > b.max) return [`${a.etiket} · ${b.etiket}: geçersiz sayı`]; o[b.ad] = n; }
          else o[b.ad] = String(x).trim().slice(0, 80);
          dolu = true;
        }
        if (!dolu) continue;
        for (const b of a.alanlar) if (b.zorunlu && o[b.ad] == null) return [`${a.etiket}: her satırda ${b.etiket.toLowerCase()} gerekli`];
        l.push(o);
      }
      if (l.length) veri[a.ad] = l; continue;
    }
    veri[a.ad] = String(v).trim().slice(0, a.tip === 'yazi' ? 1000 : 120);
  }
  if (g.tur === 'analiz' && !['nem', 'azot', 'kul', 'ph', 'cn', 'nh3', 'misel'].some(x => veri[x] != null)) return ['En az bir ölçüm değeri girin'];
  if (g.tur === 'hasat' && veri.kg_birinci != null && veri.kg_ikinci != null && veri.kg_birinci + veri.kg_ikinci > veri.kg + 0.5) return ['Sınıfların toplamı toplam hasattan büyük olamaz'];
  if (g.tur === 'iptal' && !UUID.test(veri.hedef || '')) return ['İptal edilecek kayıt bulunamadı'];
  if (baglam) {
    if (g.tur === 'parti' && baglam.partiVar(k.parti)) return [`${k.parti} kodlu parti zaten var`];
    if (g.tur !== 'parti' && k.parti && !baglam.partiVar(k.parti)) return [`${k.parti} kodlu parti yok; önce partiyi açın`];
    if (g.tur === 'iptal') { const h = baglam.kayit(veri.hedef); if (!h) return ['İptal edilecek kayıt bulunamadı']; if (h.tur === 'iptal') return ['İptal kaydı iptal edilemez']; if (baglam.iptalMi(veri.hedef)) return ['Bu kayıt zaten iptal edilmiş']; }
  }
  return [null, k];
}

// Biçim denetimi (diğer taraftan gelen, orada doğrulanmış kayıt için)
function bicimli(k) {
  return k && UUID.test(String(k.id)) && TURLER[k.tur] && Number.isFinite(k.zaman) && k.veri && typeof k.veri === 'object' && (k.parti == null || PARTI_KOD.test(k.parti)) && (k.unite == null || UNITE.test(k.unite));
}

// Kayıtlardan durum: partiler, ünitelerde şu an ne var, verim
function ozet(kayitlar) {
  const iptal = new Map(), kim = new Map();
  for (const k of kayitlar) { kim.set(k.id, k); if (k.tur === 'iptal') iptal.set(k.veri.hedef, k); }
  const gecerli = kayitlar.filter(k => k.tur !== 'iptal' && !iptal.has(k.id)).sort((a, b) => a.zaman - b.zaman || a.olusturma - b.olusturma);
  const partiler = new Map(), uniteler = {};
  const P = kod => {
    if (!partiler.has(kod)) partiler.set(kod, { kod, kayit: null, zaman: null, hareketler: [], analizler: [], hasatlar: [], gozlemler: [], uniteler: [], dolumTon: {}, odaTon: 0, hasatKg: 0, birinciKg: 0, sonHareket: null });
    return partiler.get(kod);
  };
  for (const k of gecerli) {
    if (k.tur === 'parti') { const p = P(k.parti); if (!p.kayit) { p.kayit = k; p.zaman = k.zaman; } continue; }
    const p = k.parti ? P(k.parti) : null;
    if (k.tur === 'hareket') {
      p.hareketler.push(k); p.sonHareket = k;
      if (k.veri.islem === 'dolum') {
        uniteler[k.unite] = { parti: k.parti, zaman: k.zaman, kayit: k };
        if (k.veri.ton != null) { p.dolumTon[k.unite] = k.veri.ton; if (k.unite.startsWith('O')) p.odaTon = Object.entries(p.dolumTon).filter(([u]) => u.startsWith('O')).reduce((s, [, t]) => s + t, 0); }
      } else if (uniteler[k.unite] && uniteler[k.unite].parti === k.parti) delete uniteler[k.unite];
    } else if (k.tur === 'analiz') p.analizler.push(k);
    else if (k.tur === 'hasat') { p.hasatlar.push(k); p.hasatKg += k.veri.kg || 0; p.birinciKg += k.veri.kg_birinci || 0; }
    else if (k.tur === 'gozlem' && p) p.gozlemler.push(k);
  }
  for (const [u, x] of Object.entries(uniteler)) P(x.parti).uniteler.push(u);
  for (const p of partiler.values()) {
    p.verim = p.odaTon > 0 && p.hasatKg > 0 ? p.hasatKg / p.odaTon : null;   // kg mantar / ton kompost
    p.durum = p.uniteler.length ? p.uniteler.join(', ') : p.hareketler.length ? 'tamamlandı' : 'başlamadı';
  }
  return { partiler, uniteler, iptal, kayitlar: gecerli, kim };
}
function baglamKur(kayitlar) {
  const o = ozet(kayitlar);
  return { partiVar: kod => !!(o.partiler.get(kod) || {}).kayit, kayit: id => o.kim.get(id), iptalMi: id => o.iptal.has(id) };
}
const sy = x => Number(x).toLocaleString('tr-TR', { maximumFractionDigits: 2 });
function metin(k) {
  const v = k.veri || {}, T = TURLER[k.tur] || {};
  if (k.tur === 'parti') return `Parti ${k.parti} açıldı${v.hammaddeler ? ` (${v.hammaddeler.length} hammadde)` : ''}`;
  if (k.tur === 'hareket') return `${k.parti} · ${k.unite} ${v.islem === 'dolum' ? 'dolum' : 'boşaltma'}${v.ton != null ? ` · ${sy(v.ton)} ton` : ''}`;
  if (k.tur === 'analiz') return `${k.parti} · ${(ASAMA.find(a => a[0] === v.asama) || [, v.asama])[1]} analizi`;
  if (k.tur === 'hasat') return `${k.unite} · ${k.parti} · ${v.flush}. flush · ${sy(v.kg)} kg`;
  if (k.tur === 'gozlem') return `${k.unite} · ${(KONU.find(a => a[0] === v.konu) || [, v.konu])[1]}: ${String(v.aciklama || '').slice(0, 60)}`;
  if (k.tur === 'iptal') return `Kayıt iptal edildi: ${String(v.neden || '').slice(0, 60)}`;
  return T.ad || k.tur;
}
return { TURLER, ASAMA, KONU, HAMMADDE, dogrula, bicimli, ozet, baglamKur, metin, UUID };
});
