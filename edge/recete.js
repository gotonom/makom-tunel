// Reçeteler ve program yürütücü.
//
// Reçete (S88'deki "ana reçete"): bir ünite sınıfı (B bunker, R tünel, O oda, S depo) için sıralı adımlar.
// Her adımın adı, süresi (saat; 0 = operatör "sonraki" diyene kadar), rampası ve parametre değerleri vardır.
// Parametre anahtarı ünite önekisiz koddur: "PAR-HAVA-T" → O03 odasında "O03-PAR-HAVA-T".
// Her kayıt yeni bir sürüm açar; eski sürümler arşivde değişmeden kalır. Başlatılan program reçetenin o anki
// kopyasını alır (S88'deki "kontrol reçetesi"); reçete sonradan değişse de çalışan program etkilenmez.
//
// Program yürütücü 15 saniyede bir: adım süresi dolduysa sonrakine geçer, rampalı değerleri adım başındaki
// değerden hedefe doğru doğrusal yürütür ve hedef değiştiyse PLC'ye yazar. Yazma her zaman servisin kapısından
// geçer (yazma kapalıysa, PLC bağlı değilse, değer aralık dışındaysa yazılmaz; sonraki turda tekrar denenir).
// Sahada biri değeri PLC ekranından değiştirirse program o değeri ancak hedef bir sonraki kez değiştiğinde ezer.
'use strict';
const fs = require('fs');
const path = require('path');
const K = require('./kalici');

const sinifAl = unite => String(unite).replace(/\d+$/, '');
const SINIF_ADI = { B: 'Bunker (Faz I)', R: 'Tünel (Faz II/III)', O: 'Yetiştirme odası', S: 'Soğuk depo' };

class Receteler {
  constructor({ dizin, ornek, olay, degisiklik }) {
    this.dosya = path.join(dizin, 'receteler.json');
    this.pDosya = path.join(dizin, 'programlar.json');
    this.olay = olay; this.degisiklik = degisiklik;
    this.liste = []; this.arsiv = []; this.programlar = {};
    this.surum = 1; this.dinleyici = () => {};
    const uyar = m => olay('hata', m);
    // örnek reçeteler yalnız dosya hiç yoksa yüklenir; bozuk dosya saklanır ve yedekten açılır
    const r = K.oku(this.dosya, uyar);
    if (r.veri) { this.liste = r.veri.receteler || []; this.arsiv = r.veri.arsiv || []; }
    else if (r.yok) {
      try { const d = JSON.parse(fs.readFileSync(ornek, 'utf8')); this.liste = d.receteler || []; this.yaz(); olay('bilgi', `Örnek reçeteler yüklendi (${this.liste.length}); MAKOM'un değerleriyle güncelleyin`); } catch (e2) { /* örnek de yok */ }
    }
    const p = K.oku(this.pDosya, uyar);
    if (p.veri) this.programlar = p.veri;
    this.monoSon = null;
  }
  yaz() {
    try { K.yaz(this.dosya, JSON.stringify({ receteler: this.liste, arsiv: this.arsiv }, null, 1)); }
    catch (e) { this.olay('hata', `Reçeteler diske yazılamadı: ${e.message}`); throw e; }
    this.surum++; this.dinleyici();
  }
  // sessiz: yalnız geçen süre değiştiyse dosyaya yazılır, panellere ve buluta "reçeteler değişti" duyurulmaz
  pYaz(sessiz) {
    try { K.yaz(this.pDosya, JSON.stringify(this.programlar, null, 1)); }
    catch (e) { this.olay('hata', `Program durumu diske yazılamadı: ${e.message}`); }
    if (!sessiz) { this.surum++; this.dinleyici(); }
  }
  // PLC yeniden bağlandı: PLC açılışta kendi kayıtlı değerleriyle gelmiş olabilir; programlar hedeflerini yeniden yazar
  // ve bir dakika boyunca farkı "elle değişiklik" saymaz
  plcYenidenBaglandi(uniteler) {
    let n = 0;
    for (const [u, p] of Object.entries(this.programlar)) {
      if (p.durum === 'bitti' || (uniteler && !uniteler.has(u))) continue;
      p.sonHedef = {}; p.elleSessiz = Date.now() + 60000; n++;
    }
    if (n) { this.olay('bilgi', `PLC yeniden bağlandı: ${n} programın hedefleri yeniden yazılacak`); this.pYaz(); }
  }
  bul(ad) { return this.liste.find(r => r.ad === ad); }

  // r: { ad, sinif, aciklama, adimlar:[{ ad, saat, rampa, degerler:{ anahtar: sayı } }] }; dogrula(sinif, anahtar, değer) → hata metni | null
  kaydet(r, kim, dogrula, ekDogrula = () => [], ifadeDogrula = () => null) {
    const ad = String(r.ad || '').trim().slice(0, 80);
    if (!ad) return [400, { hata: 'Reçete adı gerekli' }];
    const sinif = String(r.sinif || '');
    if (!/^[A-Z]{1,4}$/.test(sinif)) return [400, { hata: 'Ünite sınıfı gerekli (B, R, O, S)' }];
    if (!Array.isArray(r.adimlar) || !r.adimlar.length || r.adimlar.length > 40) return [400, { hata: 'Reçete 1–40 adım içermeli' }];
    const hatalar = [], adimlar = [];
    r.adimlar.forEach((a, i) => {
      const saat = Number(a.saat || 0);
      if (!Number.isFinite(saat) || saat < 0 || saat > 24 * 90) hatalar.push(`Adım ${i + 1}: süre 0–2160 saat olmalı`);
      const degerler = {};
      for (const [k, v] of Object.entries(a.degerler || {})) {
        if (v === '' || v == null) continue;
        const n = Number(String(v).replace(',', '.'));
        if (!Number.isFinite(n)) { hatalar.push(`Adım ${i + 1} ${k}: sayı değil`); continue; }
        const h = dogrula(sinif, k, n); if (h) hatalar.push(`Adım ${i + 1}: ${h}`);
        degerler[k] = n;
      }
      if (!Object.keys(degerler).length) hatalar.push(`Adım ${i + 1}: en az bir parametre değeri girin`);
      const sayac = String(a.sayac || '').trim().slice(0, 120), gecis = String(a.gecis || '').trim().slice(0, 120);
      for (const x of [sayac, gecis]) if (x) { const h = ifadeDogrula(sinif, x); if (h) hatalar.push(`Adım ${i + 1}: ${h}`); }
      adimlar.push({ ad: String(a.ad || `Adım ${i + 1}`).slice(0, 60), saat, rampa: !!a.rampa, degerler, ...(sayac ? { sayac } : {}), ...(gecis ? { gecis } : {}) });
    });
    if (!hatalar.length) hatalar.push(...ekDogrula(sinif, adimlar));
    if (hatalar.length) return [400, { hata: hatalar.slice(0, 8).join(' · '), hatalar }];
    const eski = this.bul(ad);
    if (eski && eski.sinif !== sinif) return [409, { hata: `"${ad}" adlı reçete ${eski.sinif} sınıfına ait; başka ad seçin` }];
    const yeni = { ad, sinif, aciklama: String(r.aciklama || '').slice(0, 300), surum: eski ? eski.surum + 1 : 1, adimlar, kaydeden: kim, zaman: Date.now() };
    if (eski) { this.arsiv.unshift(eski); this.arsiv = this.arsiv.slice(0, 200); this.liste = this.liste.map(x => x === eski ? yeni : x); }
    else this.liste.push(yeni);
    this.yaz();
    this.degisiklik({ kim, tur: 'recete', mesaj: `Reçete "${ad}" ${eski ? `sürüm ${yeni.surum} olarak güncellendi` : 'oluşturuldu'} (${adimlar.length} adım)` });
    return [200, { tamam: true, surum: yeni.surum }];
  }
  sil(ad, kim) {
    const r = this.bul(ad); if (!r) return [404, { hata: 'Reçete yok' }];
    const kullanan = Object.entries(this.programlar).filter(([, p]) => p.recete === ad && p.durum !== 'bitti').map(([u]) => u);
    if (kullanan.length) return [409, { hata: `Reçete şu ünitelerde çalışıyor: ${kullanan.join(', ')}` }];
    this.arsiv.unshift({ ...r, silindi: Date.now(), silen: kim }); this.liste = this.liste.filter(x => x !== r); this.yaz();
    this.degisiklik({ kim, tur: 'recete', mesaj: `Reçete "${ad}" silindi (arşivde duruyor)` });
    return [200, { tamam: true }];
  }

  /* ---------- program ---------- */
  baslat(unite, ad, adim, kim, parti) {
    const r = this.bul(ad); if (!r) return [404, { hata: 'Reçete yok' }];
    if (sinifAl(unite) !== r.sinif) return [400, { hata: `${ad} reçetesi ${SINIF_ADI[r.sinif] || r.sinif} içindir; ${unite} uymaz` }];
    const p = this.programlar[unite];
    if (p && (p.durum === 'calisiyor' || p.durum === 'duraklatildi')) return [409, { hata: `${unite} üzerinde "${p.recete}" programı var; önce durdurun` }];
    const i = Math.max(0, Math.min(r.adimlar.length - 1, Number(adim) || 0));
    const simdi = Date.now();
    this.programlar[unite] = { recete: r.ad, surum: r.surum, adimlar: JSON.parse(JSON.stringify(r.adimlar)), adim: i, adimBasla: simdi, birikmis: 0, gecenMs: 0, sonTik: simdi, durum: 'calisiyor',
      baslatan: kim, baslangic: simdi, sonHedef: {}, baslangicDeger: null, hata: '', elle: {}, parti: String(parti || '').slice(0, 60) };
    this.pYaz();
    this.degisiklik({ kim, tur: 'program', unite, mesaj: `${unite}: "${r.ad}" v${r.surum} programı başlatıldı, adım ${i + 1} "${r.adimlar[i].ad}"${parti ? `, parti ${String(parti).slice(0, 60)}` : ''}` });
    return [200, { tamam: true }];
  }
  kontrol(unite, islem, kim) {
    const p = this.programlar[unite]; if (!p) return [404, { hata: `${unite} üzerinde program yok` }];
    const simdi = Date.now();
    if (islem === 'duraklat' && p.durum === 'calisiyor') { p.durum = 'duraklatildi'; p.donmus = ''; }
    else if (islem === 'devam' && p.durum === 'duraklatildi') { p.sonTik = simdi; p.durum = 'calisiyor'; }
    else if (islem === 'sonraki' && (p.durum === 'calisiyor' || p.durum === 'duraklatildi')) this.ilerle(unite, p, simdi, kim);
    else if (islem === 'durdur') { p.durum = 'bitti'; p.bitis = simdi; p.bitiren = kim; }
    else if (islem === 'kaldir' && p.durum === 'bitti') { delete this.programlar[unite]; }
    else return [409, { hata: `Program "${p.durum}" durumunda; "${islem}" yapılamaz` }];
    this.pYaz();
    this.degisiklik({ kim, tur: 'program', unite, mesaj: `${unite}: program ${({ duraklat: 'duraklatıldı', devam: 'devam ettirildi', sonraki: `sonraki adıma geçirildi (${p.adim + 1})`, durdur: 'durduruldu; PLC son değerlerle çalışmaya devam eder', kaldir: 'kaydı kaldırıldı' })[islem]}` });
    return [200, { tamam: true }];
  }
  ilerle(unite, p, simdi, kim) {
    if (p.adim + 1 >= p.adimlar.length) { p.durum = 'bitti'; p.bitis = simdi; this.olay('bilgi', `${unite}: "${p.recete}" programı bitti; PLC son adımın değerleriyle çalışmaya devam eder`); return; }
    p.adim++; p.adimBasla = simdi; p.birikmis = 0; p.gecenMs = 0; p.baslangicDeger = null; p.hata = ''; p.bekleme = '';
    if (p.durum === 'duraklatildi') p.durum = 'calisiyor';
    this.olay('bilgi', `${unite}: adım ${p.adim + 1} "${p.adimlar[p.adim].ad}" başladı${kim ? ` (${kim})` : ''}`);
  }

  // Bir tur. Geri çağırmalar:
  //   deger(kod) → {deger, kalite}; yaz(kod, deger) → Promise<[durum, yanıt]>; cozunurluk(kod) → adım
  //   rampali(kod) → false ise (etap, mod gibi sayı kodlu parametreler) rampalı adımda da hemen geçer
  //   tut(unite) → '' ya da programın neden ilerleyemeyeceği (PLC yok, yazma kapalı, pano Manuel)
  //   kosul(unite, ifade) → true / false / null (okunamıyor)
  //   yazma(kod) → son yazma kaydı { zaman, durum, kim } (elle değişikliği programın kendi yazmasından ayırmak için)
  //   alarm(id, var, { oncelik, mesaj, unite, yapilacak })
  // Adım saati yalnız program gerçekten işlerken sayar: PLC'ye yazılamıyorsa, ünite Manuel'deyse ya da adımın
  // "sayım koşulu" sağlanmıyorsa (ör. bütün problar ≥ 57 °C) durur. Süre dolsa bile "geçiş koşulu" (ör. NH₃ < 8 ppm)
  // sağlanmadan sonraki adıma geçilmez.
  async tur({ deger, yaz, cozunurluk, rampali = () => true, tut = () => '', kosul = () => true, yazma = () => null, alarm = () => {} }) {
    const simdi = Date.now(), monoSimdi = performance.now(); let degisti = false;
    for (const [unite, p] of Object.entries(this.programlar)) {
      if (p.durum !== 'calisiyor') { alarm(`PROGRAM:${unite}`, false); continue; }
      let a = p.adimlar[p.adim];
      p.elle = p.elle || {};
      const durNeden = () => tut(unite) || (p.hata ? `PLC'ye yazılamıyor (${p.hata})` : '') || (a.sayac && kosul(unite, a.sayac) !== true ? `sayım koşulu bekleniyor: ${a.sayac}` : '');
      // Adımda geçen süre tur tur toplanır: süreç içinde monoton saat (saat ayarı değişse de kaymaz), servis yeniden
      // başladıysa duvar saati farkı en çok 6 saat sayılır (bilgisayarın saati sonradan düzelirse adım bir anda bitmesin)
      if (p.gecenMs == null) p.gecenMs = p.birikmis + Math.max(0, simdi - p.adimBasla);   // eski kayıt biçiminden geçiş
      const dt = this.monoSon != null ? Math.max(0, monoSimdi - this.monoSon) : Math.min(6 * 3600000, Math.max(0, simdi - (p.sonTik || simdi)));
      p.sonTik = simdi;
      let neden = durNeden();
      if (!neden && !p.donmus) p.gecenMs += dt;
      if (neden && !p.donmus) { p.donmus = neden; p.donmaBasi = simdi; degisti = true; this.olay('uyari', `${unite}: program saati durdu: ${neden}`); }
      else if (!neden && p.donmus) { p.donmus = ''; p.donmaBasi = null; degisti = true; this.olay('bilgi', `${unite}: program saati yeniden işliyor`); }
      else if (neden && p.donmus !== neden) { p.donmus = neden; degisti = true; }
      const gecen = () => p.gecenMs;
      // adım geçişi
      const sureDoldu = a.saat > 0 ? gecen() >= a.saat * 3600000 : !!a.gecis;
      if (sureDoldu) {
        if (!a.gecis || kosul(unite, a.gecis) === true) {
          this.ilerle(unite, p, simdi); degisti = true; p.bekleme = '';
          if (p.durum !== 'calisiyor') { alarm(`PROGRAM:${unite}`, false); continue; }
          a = p.adimlar[p.adim]; neden = durNeden(); p.donmus = neden; p.donmaBasi = neden ? simdi : null;
        } else if (p.bekleme !== a.gecis) { p.bekleme = a.gecis; degisti = true; this.olay('bilgi', `${unite}: adım süresi doldu, geçiş koşulu bekleniyor: ${a.gecis}`); }
      }
      // program saati 2 dakikadır yazamadığı ya da Manuel olduğu için duruyorsa alarm (koşul beklemesi alarm değildir)
      const ciddi = p.donmus && !/^sayım koşulu/.test(p.donmus);
      alarm(`PROGRAM:${unite}`, !!(ciddi && simdi - (p.donmaBasi || simdi) > 120000),
        { oncelik: 'yuksek', unite, mesaj: `${unite}: "${p.recete}" programı ilerlemiyor: ${p.donmus}`, yapilacak: 'Neden giderilince program kaldığı yerden devam eder; adım saati bu sürede saymaz' });
      // rampa: adım başındaki değerleri bir kez al (önceki hedef, yoksa PLC'deki değer)
      if (a.rampa && !p.baslangicDeger) {
        p.baslangicDeger = {};
        for (const k of Object.keys(a.degerler)) {
          const kod = `${unite}-${k}`, d = deger(kod);
          const v = p.sonHedef[kod] ?? (d && d.kalite === 'iyi' ? d.deger : null);
          if (v != null) p.baslangicDeger[kod] = v;
        }
        degisti = true;
      }
      const oran = a.saat > 0 ? Math.min(1, gecen() / (a.saat * 3600000)) : 1;
      const yazilacak = [];
      for (const [k, hedef] of Object.entries(a.degerler)) {
        const kod = `${unite}-${k}`, c = cozunurluk(kod) || 0.1, d = deger(kod), y = yazma(kod);
        // elle değişiklik: PLC'deki değer programın son hedefinden farklı ve bu farkı program yazmadı
        if (!p.elle[kod] && !(p.elleSessiz > simdi) && p.sonHedef[kod] != null && d && d.kalite === 'iyi' && Math.abs(d.deger - p.sonHedef[kod]) > c / 2 + 1e-9
          && !(y && (simdi - y.zaman < 30000 || y.durum === 'farkli'))) this.elleIsaretle(unite, kod, d.deger, 'PLC / HMI', true);
        if (p.elle[kod]) continue;
        let v = hedef;
        const b = a.rampa && p.baslangicDeger && rampali(kod) ? p.baslangicDeger[kod] : null;
        if (b != null) v = b + (hedef - b) * oran;
        v = Math.round(Math.round(v / c) * c * 1000) / 1000;
        if (p.sonHedef[kod] === v) continue;
        yazilacak.push([k, kod, v, d && d.kalite === 'iyi' ? d.deger : null]);
      }
      // sınır çiftleri (MIN/MAX, ALT/UST) yazma sırasında bir an bile ters düşmesin:
      // azalanlar önce (önce alt sınır), artanlar sonra (önce üst sınır)
      const tipi = k => /(MIN|ALT)\b/.test(k) ? 0 : /(MAX|UST)\b/.test(k) ? 2 : 1;
      yazilacak.sort((x, z) => { const ax = x[3] != null && x[2] < x[3], az = z[3] != null && z[2] < z[3]; if (ax !== az) return ax ? -1 : 1; return ax ? tipi(x[0]) - tipi(z[0]) : tipi(z[0]) - tipi(x[0]); });
      const hatalar = [];
      for (const [k, kod, v] of yazilacak) {
        const [durum, yanit] = await yaz(kod, v);
        if (durum < 300) { p.sonHedef[kod] = v; degisti = true; }
        else hatalar.push(`${k}: ${yanit.hata}`);
      }
      const hata = hatalar.join(' · ');
      if (hata !== p.hata) { if (hata) this.olay('uyari', `${unite} programı yazamadı: ${hata} (sonraki turda tekrar denenecek)`); p.hata = hata; degisti = true; }
    }
    this.monoSon = monoSimdi;
    if (degisti) this.pYaz();
    else if (Object.values(this.programlar).some(p => p.durum === 'calisiyor')) this.pYaz(true);   // geçen süre kalıcı olsun
  }
  // Çalışan programın bir parametresi elle değiştirildi: program o parametreyi bırakır (operatör "programa geri ver" diyene kadar)
  elleIsaretle(unite, kod, deger, kim, plcden) {
    const p = this.programlar[unite];
    if (!p || p.durum === 'bitti') return;
    const k = kod.slice(unite.length + 1), a = p.adimlar[p.adim];
    if (!a || !(k in a.degerler) && !p.adimlar.some(x => k in x.degerler)) return;
    p.elle = p.elle || {};
    if (p.elle[kod] && p.elle[kod].deger === deger) return;
    p.elle[kod] = { deger, kim, t: Date.now() };
    this.degisiklik({ kim, tur: 'program', unite, kod, mesaj: `${unite}: ${kod} ${plcden ? 'PLC\'de' : 'elle'} ${deger} yapıldı; program bu parametreyi bıraktı ("Programa geri ver" denene kadar yazmaz)` });
    this.pYaz();
  }
  birak(unite, kod, kim) {
    const p = this.programlar[unite]; if (!p || !p.elle || !p.elle[kod]) return [404, { hata: 'Bu parametre elle tutulmuyor' }];
    delete p.elle[kod]; delete p.sonHedef[kod];
    this.degisiklik({ kim, tur: 'program', unite, kod, mesaj: `${unite}: ${kod} programa geri verildi` });
    this.pYaz(); return [200, { tamam: true }];
  }

  // panele giden özet: programın adımı, kalan süre ve o anki hedefler
  ozet() {
    const simdi = Date.now(), o = {};
    for (const [u, p] of Object.entries(this.programlar)) {
      const a = p.adimlar[p.adim] || {};
      const gecen = p.gecenMs ?? (p.birikmis + (p.durum === 'calisiyor' ? simdi - p.adimBasla : 0));
      o[u] = { recete: p.recete, surum: p.surum, durum: p.durum, adim: p.adim, adimSayisi: p.adimlar.length, adimAd: a.ad, adimSaat: a.saat, gecenMs: gecen,
        kalanMs: a.saat > 0 ? Math.max(0, a.saat * 3600000 - gecen) : null, hedefler: p.sonHedef, hata: p.hata, baslatan: p.baslatan, baslangic: p.baslangic,
        donmus: p.donmus || '', bekleme: p.bekleme || '', elle: p.elle || {}, parti: p.parti || '' };
    }
    return o;
  }
  durum() { return { surum: this.surum, receteler: this.liste, arsiv: this.arsiv.slice(0, 50).map(r => ({ ad: r.ad, sinif: r.sinif, surum: r.surum, kaydeden: r.kaydeden, zaman: r.zaman, silindi: r.silindi })) }; }
}

module.exports = { Receteler, sinifAl, SINIF_ADI };
