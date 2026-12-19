// MAKOM canlı sayfalarının ortak parçası: üst menü, durum ve canlı akış, komut gönderme, iletişim kutuları.
// Aynı sayfalar sahadaki bilgisayarda (servis.js, giriş yok) ve bulutta (server.js, girişli) çalışır.
'use strict';
(() => {
const SAYFALAR = [['/admin', 'Genel bakış'], ['/admin/bunker', 'Bunker'], ['/admin/tunel', 'Tünel'], ['/admin/uretim', 'Üretim'], ['/admin/alarmlar', 'Alarmlar'], ['/admin/ayarlar', 'Ayarlar ve reçeteler'], ['/admin/sinyaller', 'PLC adresleri'], ['/admin/baglanti', 'Bağlantı ve harita'], ['/admin/tesis', 'PLC durumu'], ['/admin/kayit', 'İşlem kaydı'], ['/', 'Simülasyon ↗']];
const ROL = { izleyici: 1, operator: 2, yonetici: 3 };
const ROL_ADI = { izleyici: 'izleyici', operator: 'operatör', yonetici: 'yönetici' };
const M = window.M = { durum: null, dinle: {} };
// tema: kullanıcının seçimi, yoksa işletim sisteminin ayarı (gece vardiyası için koyu)
const temaKayit = (() => { try { return localStorage.getItem('makom-tema'); } catch (e) { return null; } })();
document.documentElement.dataset.tema = temaKayit || (matchMedia('(prefers-color-scheme: dark)').matches ? 'koyu' : 'acik');
M.temaDegistir = () => {
  const yeni = document.documentElement.dataset.tema === 'koyu' ? 'acik' : 'koyu';
  document.documentElement.dataset.tema = yeni; try { localStorage.setItem('makom-tema', yeni); } catch (e) { /* */ }
  const b = document.getElementById('temaBtn'); if (b) b.textContent = yeni === 'koyu' ? '☀' : '☾';
  if (M.dinle.tema) M.dinle.tema(yeni);
};
M.renk = ad => getComputedStyle(document.documentElement).getPropertyValue(ad).trim();
const $ = id => document.getElementById(id);
M.$ = $;
M.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
M.saat = t => t ? new Date(t).toLocaleTimeString('tr-TR', { hour12: false }) : '—';
M.tarih = t => t ? new Date(t).toLocaleString('tr-TR', { hour12: false, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
M.sure = ms => { if (ms == null) return '—'; const d = Math.round(ms / 60000); if (d < 60) return `${d} dk`; const s = Math.floor(d / 60); return s < 48 ? `${s} sa ${d % 60} dk` : `${Math.floor(s / 24)} gün ${s % 24} sa`; };
M.ondalik = s => s && s.tip !== 'bool' && Math.abs(s.olcek) < 1 ? Math.round(-Math.log10(Math.abs(s.olcek))) : (s && s.tip === 'float32' ? 2 : 0);
M.fmt = (v, s, birimsiz) => {
  if (v == null) return '—';
  if (s && s.tip === 'bool') return v ? '1' : '0';
  const o = M.ondalik(s);
  // birim haritadan (CSV) gelir: HTML olarak yorumlanmasın
  return Number(v).toLocaleString('tr-TR', { minimumFractionDigits: o, maximumFractionDigits: Math.max(o, s && s.tip === 'float32' ? 3 : o) }) + (!birimsiz && s && s.birim && s.birim !== 'bit' ? ' ' + M.esc(s.birim) : '');
};
M.sayi = x => { const v = Number(String(x).trim().replace(/\s/g, '').replace(',', '.')); return String(x).trim() === '' || !Number.isFinite(v) ? null : v; };
M.unite = kod => String(kod).split('-')[0];
M.sinif = u => String(u).replace(/\d+$/, '');
M.SINIF_ADI = { B: 'Bunkerler (Faz I)', R: 'Tüneller (Faz II/III)', O: 'Yetiştirme odaları', S: 'Soğuk depo', SYS: 'Sistem' };
M.ONCELIK = o => ['kritik', 'yuksek', 'orta', 'dusuk'].includes(o) ? o : 'orta';
// "Etap (1 dolum, 2 ısınma, …)" açıklamasından sayının adı
M.secenekAdi = (s, v) => { if (!s || v == null) return ''; const m = String(s.aciklama).match(/\(([^)]*\d[^)]*)\)/); if (!m) return ''; const x = m[1].split(',').map(t => t.trim().match(/^(\d+)\s+(.+)$/)).find(t => t && +t[1] === v); return x ? x[2] : ''; };
M.rol = gerek => !!(M.durum && ROL[M.durum.ben.rol] >= ROL[gerek]);
M.yazma = () => !!(M.durum && M.durum.ayar.yazma);
M.sinyal = kod => M.kodlar && M.kodlar.get(kod);
M.deger = kod => { const v = M.durum && M.durum.d[kod]; return v && v[2] === 'iyi' ? v[0] : null; };

M.tost = (metin, tip) => {
  const d = document.createElement('div'); d.className = 'tost ' + (tip || ''); d.setAttribute('role', tip === 'bad' ? 'alert' : 'status'); d.textContent = metin; document.body.appendChild(d);
  setTimeout(() => d.remove(), tip === 'bad' ? 8000 : 4000);
};
// Komut: sahada /api/komut/<tur>, bulutta aynı yol (rol kontrolü sunucuda)
M.komut = async (tur, govde, { sessiz } = {}) => {
  try {
    const r = await fetch(`/api/komut/${tur}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(govde || {}) });
    if (r.status === 401) { location.href = `/giris?sonra=${location.pathname}`; return { ok: false, kod: 401, j: {} }; }
    const j = await r.json().catch(() => ({ hata: `HTTP ${r.status}` }));
    if (!r.ok && !sessiz) M.tost(j.hata || `Hata ${r.status}`, 'bad');
    if (r.status === 202 && j.onayBekliyor) M.tost(j.mesaj, '');
    return { ok: r.ok, kod: r.status, j };
  } catch (e) { if (!sessiz) M.tost(`Sunucuya ulaşılamadı: ${e.message}`, 'bad'); return { ok: false, kod: 0, j: { hata: e.message } }; }
};
// İletişim kutusu: dugmeler [{etiket, deger, sinif}] → seçilen değer (kapatılırsa null)
M.kutu = ({ baslik, govde, dugmeler }) => new Promise(ok => {
  const d = document.createElement('dialog');
  d.innerHTML = `<div class="ic"><h2>${M.esc(baslik)}</h2><div class="g"></div></div><div class="alt"></div>`;
  const g = d.querySelector('.g'); if (typeof govde === 'string') g.innerHTML = govde; else if (govde) g.appendChild(govde);
  const alt = d.querySelector('.alt');
  for (const b of dugmeler || [{ etiket: 'Tamam', deger: true }]) {
    const x = document.createElement('button'); x.className = 'btn ' + (b.sinif || ''); x.textContent = b.etiket; x.type = 'button';
    x.onclick = () => { d.close(); ok(typeof b.deger === 'function' ? b.deger(d) : b.deger); }; alt.appendChild(x);
  }
  d.addEventListener('close', () => { setTimeout(() => d.remove(), 0); ok(null); });
  document.body.appendChild(d); d.showModal();
});

function ust() {
  const D = M.durum, a = D.alarmSayisi || {}, h = document.querySelector('header.ust') || document.body.insertBefore(document.createElement('header'), document.body.firstChild);
  h.className = 'ust';
  const bulut = D.bulut === true;
  h.innerHTML = `<h1>MAKOM · ${bulut ? 'bulut' : 'saha'}</h1><nav>${SAYFALAR.map(([u, ad]) => `<a href="${u}"${location.pathname === u ? ' class="secili"' : ''}>${ad}${u === '/admin/alarmlar' ? `<span id="ustAlarm"></span>` : ''}</a>`).join('')}</nav>
    <div class="sag"><span id="ustBag"></span>${bulut ? `<span>${M.esc(D.ben.kim)} · ${ROL_ADI[D.ben.rol] || D.ben.rol}</span>` : '<span>yerel panel</span>'}<button class="tema" id="temaBtn" title="Açık / koyu tema" aria-label="Temayı değiştir">${document.documentElement.dataset.tema === 'koyu' ? '☀' : '☾'}</button>${bulut ? '<button id="cikis">Çıkış</button>' : ''}</div>`;
  $('temaBtn').onclick = M.temaDegistir;
  if (bulut) $('cikis').onclick = async () => { await fetch('/api/cikis', { method: 'POST', headers: { 'Content-Type': 'application/json' } }); location.href = '/giris'; };
  let bant = document.getElementById('ustBant');
  if (!bant) { bant = document.createElement('div'); bant.id = 'ustBant'; h.after(bant); }
  ustGuncelle();
}
function ustGuncelle() {
  const D = M.durum; if (!D) return;
  const a = D.alarmSayisi || {}, b = D.baglanti || {}, ab = $('ustAlarm'), bg = $('ustBag'), bant = $('ustBant');
  const bulutAl = (D.alarmlar && D.alarmlar.aktif || []).some(x => x.id === 'BULUT:SAHA-BAGLANTI');
  if (ab) { const n = (a.toplam || 0) + (bulutAl ? 1 : 0); ab.className = n ? 'rozet' + (a.kritik || bulutAl ? '' : ' sari') : ''; ab.textContent = n ? (a.onaysiz === n ? `${n} onaysız` : a.onaysiz ? `${n} (${a.onaysiz} onaysız)` : n) : ''; ab.title = `${n} alarm, ${a.onaysiz || 0} onaysız`; }
  if (bg) bg.textContent = { bagli: 'PLC bağlı', kismen: 'PLC kısmen bağlı', 'edge-yok': 'saha bilgisayarı yok', baglanamadi: 'PLC bağlanamadı', koptu: 'PLC koptu', bekliyor: 'bekleniyor' }[b.durum] || b.durum || '';
  if (bant) {
    let m = '', c = '';
    if (document.body.classList.contains('bayat')) { m = `Veri güncel değil: son güncelleme ${M.saat(M.sonVeri)}. Bağlantı yeniden kuruluyor; ekrandaki değerler eski.`; c = 'bad'; }
    else if (b.durum === 'edge-yok') { m = `Saha bilgisayarı buluta bağlı değil. ${b.hata || ''} Gösterilen ayar ve reçeteler son bilinen durumdur; komut gönderilemez.`; c = 'bad'; }
    else if (b.durum && b.durum !== 'bagli' && b.durum !== 'bekliyor') { m = `PLC bağlantısı: ${b.hata || b.durum}`; c = 'bad'; }
    else if ((D.oneriler || []).length) { m = `${D.oneriler.length} değişiklik sahada onay bekliyor (Bağlantı ve harita sayfası).`; c = 'warn'; }
    else if (!D.ayar.yazma) { m = 'Salt okunur: saha bilgisayarında yazma kapalı. Değerler okunur; PLC\'ye hiçbir şey yazılmaz. Yazma yalnız sahada açılır.'; c = 'warn'; }
    const bl = Object.keys((D.alarmlar && D.alarmlar.bloklar) || {});
    if (bl.length && !m) { m = `Alarmları blokajda olan üniteler: ${bl.join(', ')}`; c = 'warn'; }
    bant.className = m ? `bant ${c}` : ''; bant.textContent = m;
  }
}
M.ustGuncelle = ustGuncelle;
// Veri akışı durursa (sunucu, ağ veya saha bilgisayarı) ekrandaki değerler donmuş kalmasın: 5 sn sonra soluklaşır ve uyarı çıkar
M.sonVeri = Date.now();
function bayatKontrol() {
  const bayat = Date.now() - M.sonVeri > 5000;
  if (bayat !== document.body.classList.contains('bayat')) { document.body.classList.toggle('bayat', bayat); ustGuncelle(); if (M.dinle.bayat) M.dinle.bayat(bayat); }
}
setInterval(bayatKontrol, 1000);

async function yukle() {
  const r = await fetch('/api/durum', { cache: 'no-store' });
  if (r.status === 401) { location.href = `/giris?sonra=${location.pathname}`; return false; }
  M.durum = await r.json();
  M.kodlar = new Map(M.durum.harita.sinyaller.map(s => [s.kod, s]));
  return true;
}
M.yenile = async () => { if (await yukle()) { ust(); if (M.dinle.kur) M.dinle.kur(M.durum); } };

// sayfa: { kur(durum), degerler(anlik), alarmlar(a), receteler(r), degisiklik(liste), olay(o), kurallar() }
M.basla = async dinle => {
  M.dinle = dinle || {};
  if (!await yukle()) return;
  ust(); if (M.dinle.kur) M.dinle.kur(M.durum);
  const es = new EventSource('/api/akis');
  let yenileZ;
  const tamYenile = () => { clearTimeout(yenileZ); yenileZ = setTimeout(M.yenile, 300); };
  es.addEventListener('degerler', e => {
    const a = JSON.parse(e.data); Object.assign(M.durum, a); M.sonVeri = Date.now(); bayatKontrol(); ustGuncelle();
    if (M.dinle.degerler) M.dinle.degerler(a);
  });
  es.addEventListener('harita', tamYenile);
  es.addEventListener('kurallar', () => { if (M.dinle.kurallar) tamYenile(); });
  es.addEventListener('alarmlar', e => { M.durum.alarmlar = JSON.parse(e.data); ustGuncelle(); if (M.dinle.alarmlar) M.dinle.alarmlar(M.durum.alarmlar); });
  es.addEventListener('receteler', e => { M.durum.receteler = JSON.parse(e.data); if (M.dinle.receteler) M.dinle.receteler(M.durum.receteler); });
  es.addEventListener('degisiklik', e => { const o = JSON.parse(e.data); M.durum.degisiklikler.liste.unshift(o); if (M.dinle.degisiklik) M.dinle.degisiklik(M.durum.degisiklikler.liste); });
  es.addEventListener('degisiklikler', e => { M.durum.degisiklikler = JSON.parse(e.data); if (M.dinle.degisiklik) M.dinle.degisiklik(M.durum.degisiklikler.liste); });
  es.addEventListener('oneriler', e => { M.durum.oneriler = JSON.parse(e.data); if (M.dinle.oneriler) M.dinle.oneriler(M.durum.oneriler); });
  es.addEventListener('uretim', () => { if (M.dinle.uretim) M.dinle.uretim(); });
  es.addEventListener('olay', e => { if (M.dinle.olay) M.dinle.olay(JSON.parse(e.data)); });
  es.onerror = () => { const bg = $('ustBag'); if (bg) bg.textContent = 'sunucuya ulaşılamıyor'; };
};

// Basit çizgi grafik (trend): seriler [{ad, renk, noktalar:[[t,v]]}]
M.trend = (svg, seriler) => {
  const W = svg.clientWidth || 800, Hh = 200, p = { l: 44, r: 10, t: 10, b: 22 };
  const hepsi = seriler.flatMap(s => s.noktalar.filter(x => x[1] != null));
  if (!hepsi.length) { svg.innerHTML = `<text x="${W / 2}" y="100" text-anchor="middle" fill="${M.renk('--mut')}" font-size="13">Bu aralıkta kayıt yok (değerler dakikada bir kaydedilir)</text>`; return; }
  let t0 = Infinity, t1 = -Infinity, v0 = Infinity, v1 = -Infinity;
  for (const [t, v] of hepsi) { if (t < t0) t0 = t; if (t > t1) t1 = t; if (v < v0) v0 = v; if (v > v1) v1 = v; }
  if (t1 <= t0) t1 = t0 + 1; if (v1 - v0 < 1) { v0 -= 0.5; v1 += 0.5; }
  const X = t => p.l + (t - t0) / Math.max(1, t1 - t0) * (W - p.l - p.r), Y = v => p.t + (1 - (v - v0) / (v1 - v0)) * (Hh - p.t - p.b);
  let g = `<g font-size="11" fill="${M.renk('--mut')}">`;
  for (let i = 0; i <= 4; i++) { const v = v0 + (v1 - v0) * i / 4; g += `<line x1="${p.l}" x2="${W - p.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="${M.renk('--line')}"/><text x="${p.l - 6}" y="${Y(v) + 4}" text-anchor="end">${v.toLocaleString('tr-TR', { maximumFractionDigits: 1 })}</text>`; }
  for (let i = 0; i <= 4; i++) { const t = t0 + (t1 - t0) * i / 4; g += `<text x="${X(t)}" y="${Hh - 6}" text-anchor="middle">${new Date(t).toLocaleString('tr-TR', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}</text>`; }
  g += '</g>';
  for (const s of seriler) {
    let d = '', ac = false;
    for (const [t, v] of s.noktalar) { if (v == null) { ac = false; continue; } d += `${ac ? 'L' : 'M'}${X(t).toFixed(1)},${Y(v).toFixed(1)}`; ac = true; }
    g += `<path d="${d}" fill="none" stroke="${s.renk}" stroke-width="${s.kalin ? 2 : 1.5}"${s.kesik ? ' stroke-dasharray="5 4"' : ''}/>`;
  }
  g += `<g font-size="11.5">${seriler.map((s, i) => `<text x="${p.l + 8 + i * 190}" y="${p.t + 12}" fill="${s.renk}">■ ${M.esc(s.ad)}</text>`).join('')}</g>`;
  svg.setAttribute('viewBox', `0 0 ${W} ${Hh}`); svg.innerHTML = g;
};
})();
