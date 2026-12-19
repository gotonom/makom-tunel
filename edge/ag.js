// PLC ağı durumu: saha bilgisayarının Ethernet'i takılı mı, hangi adreste, PLC aynı ağda mı ve yanıt veriyor mu.
// Bağlantı sayfasındaki "PLC ağı" kartını besler (anlık durumla buluta da gider), kablo takılıp çıkınca olay yazar.
//
// Yönetici yetkisi istemez ve ağı taramaz: yalnız `ifconfig`, `arp` çıktısını okur ve ayarlı PLC adres(ler)ine
// 10 saniyede bir tek ping atar. Ağ ayarına dokunmaz. Yalnız macOS'ta çalışır; başka sistemde kart "desteklenmiyor" der.
'use strict';
const { execFile } = require('child_process');

const calis = (komut, arg, ms = 4000) => new Promise(coz => execFile(komut, arg, { timeout: ms }, (e, cikti) => coz({ ok: !e, cikti: String(cikti || '') })));
const ipSayi = ip => ip.split('.').reduce((a, b) => (a * 256 + +b) >>> 0, 0);
const IP = /^\d{1,3}(\.\d{1,3}){3}$/;

// `ifconfig en0` çıktısı → { var, kablo, hiz, mac, adres, maske }
function ifAyristir(metin) {
  if (!metin.trim()) return { var: false, kablo: false, hiz: '', mac: '', adres: '', maske: '' };
  const al = re => (metin.match(re) || [])[1] || '';
  const inet = metin.match(/^\s*inet (\d+\.\d+\.\d+\.\d+) netmask (0x[0-9a-f]{8}|\d+\.\d+\.\d+\.\d+)/m);
  let maske = '';
  if (inet) maske = inet[2].startsWith('0x') ? [0, 2, 4, 6].map(i => parseInt(inet[2].slice(2 + i, 4 + i), 16)).join('.') : inet[2];
  const medya = al(/media: [^\n(]*\(([^)]*)\)/);
  return { var: true, kablo: /status: active/.test(metin), hiz: medya === 'none' ? '' : medya.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim(),
    mac: al(/ether ([0-9a-f:]{17})/), adres: inet ? inet[1] : '', maske };
}
// `arp -an -i en0` çıktısı → [{ ip, mac }] (yanıt vermeyen "incomplete" satırlar ve yayın adresi atlanır)
function arpAyristir(metin) {
  const liste = [];
  for (const m of metin.matchAll(/\((\d+\.\d+\.\d+\.\d+)\) at ([0-9a-f:]+)/gi)) {
    const mac = m[2].split(':').map(x => x.padStart(2, '0')).join(':').toLowerCase();
    if (mac === 'ff:ff:ff:ff:ff:ff' || /^(22[4-9]|23\d)\./.test(m[1])) continue;
    liste.push({ ip: m[1], mac });
  }
  return liste.sort((a, b) => ipSayi(a.ip) - ipSayi(b.ip));
}
const ayniAg = (a, b, maske) => { const m = ipSayi(maske); return ((ipSayi(a) & m) >>> 0) === ((ipSayi(b) & m) >>> 0); };

class Ag {
  // plcler: () => [{ ad, host }] · olay: (tur, mesaj) => void · arayuz: Ethernet aygıtı (varsayılan en0)
  constructor({ arayuz = 'en0', plcler = () => [], olay = () => {}, aralik = 10000 } = {}) {
    this.arayuz = arayuz; this.plcler = plcler; this.olay = olay; this.aralik = aralik;
    this.destek = process.platform === 'darwin';
    this.durum = { destek: this.destek, arayuz, zaman: 0, var: false, kablo: false, hiz: '', mac: '', adres: '', maske: '', plcler: [], cihazlar: [], not: '' };
    this.onceki = null; this.zamanlayici = null; this.calisiyor = false;
  }
  ozet() { return this.durum; }
  basla() { if (!this.destek || this.zamanlayici) return; this.tur(); this.zamanlayici = setInterval(() => this.tur(), this.aralik); if (this.zamanlayici.unref) this.zamanlayici.unref(); }
  dur() { clearInterval(this.zamanlayici); this.zamanlayici = null; }

  async tur() {
    if (this.calisiyor) return; this.calisiyor = true;
    try {
      const a = ifAyristir((await calis('/sbin/ifconfig', [this.arayuz])).cikti);
      const d = { destek: true, arayuz: this.arayuz, zaman: Date.now(), ...a, plcler: [], cihazlar: [], not: '' };
      const hedefler = this.plcler().filter(p => IP.test(p.host) && !p.host.startsWith('127.'));
      if (!a.var) d.not = `${this.arayuz} arayüzü bu bilgisayarda yok`;
      else if (!a.kablo) d.not = 'Ethernet kablosu takılı değil ya da karşı uç kapalı';
      else if (!a.adres) d.not = 'Kablo takılı ama Ethernet\'e adres tanımlı değil; PLC ağından sabit bir adres verin';
      for (const p of hedefler) {
        const s = { ad: p.ad, host: p.host, ayniAg: !!(a.adres && ayniAg(a.adres, p.host, a.maske)), ping: null, ms: null };
        if (a.kablo && a.adres && s.ayniAg) {
          const t0 = Date.now(), r = await calis('/sbin/ping', ['-c', '1', '-W', '1000', '-b', this.arayuz, p.host], 3000);
          s.ping = r.ok; const m = r.cikti.match(/time=([\d.]+) ms/); s.ms = m ? +m[1] : r.ok ? Date.now() - t0 : null;
        }
        d.plcler.push(s);
      }
      if (a.kablo && a.adres) {
        d.cihazlar = arpAyristir((await calis('/usr/sbin/arp', ['-an', '-i', this.arayuz])).cikti).filter(c => c.ip !== a.adres)
          .map(c => ({ ...c, plc: (hedefler.find(p => p.host === c.ip) || {}).ad || '' })).slice(0, 40);
        const disarida = d.plcler.filter(s => !s.ayniAg);
        if (disarida.length) d.not = `${disarida.map(s => `${s.ad} (${s.host})`).join(', ')} bilgisayarın Ethernet ağında değil (${a.adres} / ${a.maske})`;
      }
      this.degisim(d);
      this.durum = d;
    } catch (e) { this.durum = { ...this.durum, zaman: Date.now(), not: `Ağ durumu okunamadı: ${e.message}` }; }
    finally { this.calisiyor = false; }
  }

  // kablo, adres ve PLC yanıtı değişince olay kaydı (ilk okumada yalnız durumu yazar)
  degisim(d) {
    const o = this.onceki, ozet = { kablo: d.kablo, adres: d.adres, ping: Object.fromEntries(d.plcler.map(s => [s.host, s.ping])) };
    this.onceki = ozet;
    const yer = `${d.arayuz}${d.adres ? ` ${d.adres}` : ''}`;
    if (!o) { if (d.var) this.olay('bilgi', `PLC ağı: Ethernet (${yer}) ${d.kablo ? `takılı${d.hiz ? `, ${d.hiz}` : ''}` : 'takılı değil'}`); return; }
    if (o.kablo !== d.kablo) this.olay(d.kablo ? 'bilgi' : 'uyari', d.kablo ? `Ethernet kablosu takıldı (${yer}${d.hiz ? `, ${d.hiz}` : ''})` : `Ethernet kablosu çıkarıldı ya da karşı uç kapandı (${d.arayuz})`);
    if (o.adres !== d.adres && d.kablo) this.olay('bilgi', d.adres ? `Ethernet adresi: ${d.adres} / ${d.maske}` : 'Ethernet adresi kalktı');
    for (const s of d.plcler) {
      const e = o.ping[s.host];
      if (s.ping === true && e !== true) this.olay('bilgi', `PLC ağı: ${s.ad} (${s.host}) ping'e yanıt veriyor`);
      if (s.ping === false && e === true) this.olay('uyari', `PLC ağı: ${s.ad} (${s.host}) ping'e yanıt vermiyor`);
    }
  }
}

module.exports = { Ag, ifAyristir, arpAyristir, ayniAg };
