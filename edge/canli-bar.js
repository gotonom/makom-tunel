// Operatör panellerinde (bunker, tünel, oda) canlı modda üstte ince menü: diğer canlı sayfalara geçiş, alarm sayısı, kullanıcı.
// Paneller kendi canlı akışlarından MakomBar.alarmlar(...) ile alarm listesini verir; ayrı bağlantı açılmaz.
'use strict';
(() => {
  const st = document.createElement('style');
  st.textContent = `.mk-bar{position:sticky;top:0;z-index:60;display:flex;align-items:center;gap:4px;flex-wrap:nowrap;overflow-x:auto;background:#0a2463;color:#fff;
    font:13px/1.2 system-ui,-apple-system,"Segoe UI",sans-serif;padding:6px 12px;scrollbar-width:none}
  .mk-bar::-webkit-scrollbar{display:none}
  .mk-bar a{color:#fff;text-decoration:none;padding:6px 10px;border-radius:7px;opacity:.85;white-space:nowrap;display:flex;gap:6px;align-items:center}
  .mk-bar a:hover{opacity:1;background:rgba(255,255,255,.12)}.mk-bar a.secili{opacity:1;background:rgba(255,255,255,.2);font-weight:600}
  .mk-bar b{font-weight:650;margin-right:6px;white-space:nowrap}
  .mk-bar .rz{background:#c0262d;border-radius:9px;font-size:11px;padding:1px 6px;font-weight:700}.mk-bar .rz.sari{background:#e0a100;color:#1c1c1c}
  .mk-bar .sag{margin-left:auto;font-size:12px;opacity:.8;white-space:nowrap;padding-left:10px}
  .mk-komut{background:#fff;border:1px solid #dfe4ee;border-radius:14px;padding:14px 16px;margin:14px 0;font:14px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#14213d}
  .mk-komut h2{margin:0 0 4px;font-size:15px;color:#0a2463;letter-spacing:.02em}.mk-komut .alt{font-size:12.5px;color:#5b6478;margin:0 0 12px}
  .mk-komut .izg{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:10px}
  .mk-komut .ek{border:1px solid #e6eaf2;border-radius:10px;padding:10px 12px;background:#f8f9fc}
  .mk-komut .ek b{display:block;font-size:13px;margin-bottom:6px}
  .mk-komut .ek .du{font-size:12px;color:#5b6478;margin-top:6px;min-height:1.2em}
  .mk-komut .sat{display:flex;gap:6px;align-items:center}
  .mk-komut input[type=range]{flex:1;accent-color:#0a2463}
  .mk-komut input[type=number]{width:64px;font:inherit;padding:4px 6px;border:1px solid #cfd5e2;border-radius:6px;text-align:right}
  .mk-komut button{font:inherit;font-size:13px;padding:5px 11px;border-radius:7px;border:1px solid #0a2463;background:#0a2463;color:#fff;cursor:pointer}
  .mk-komut button.ac{background:#fff;color:#0a2463}.mk-komut button.dur{background:#c0262d;border-color:#c0262d}
  .mk-komut button:disabled{opacity:.45;cursor:not-allowed}
  .mk-komut .uyar{background:#fff1dc;color:#7a4a00;border-radius:8px;padding:6px 10px;font-size:12.5px;margin-bottom:10px}
  .mk-komut .ok{color:#1b7f4b}.mk-komut .bad{color:#c0262d}
  .mk-bant{position:sticky;top:41px;z-index:59;padding:7px 14px;font:600 13px system-ui,-apple-system,"Segoe UI",sans-serif;background:#fde7e8;color:#a1141b}
  .mk-bant.sari{background:#fff1dc;color:#7a4a00}
  body.mk-bayat .wrap{opacity:.5;filter:grayscale(1)}`;
  document.head.appendChild(st);
  const SAY = [['/admin', 'Genel bakış'], ['/admin/bunker', 'Bunker'], ['/admin/tunel', 'Tünel'], ['/admin/uretim', 'Üretim'], ['/admin/alarmlar', 'Alarmlar'], ['/admin/ayarlar', 'Ayarlar ve reçeteler'], ['/admin/sinyaller', 'PLC adresleri'], ['/admin/baglanti', 'Bağlantı ve harita'], ['/admin/tesis', 'PLC durumu'], ['/admin/kayit', 'İşlem kaydı'], ['/', 'Simülasyon ↗']];
  let bar;
  window.MakomBar = {
    kur(durum) {
      this.durum = durum || this.durum;
      if (bar) return;
      bar = document.createElement('nav'); bar.className = 'mk-bar'; bar.setAttribute('aria-label', 'Canlı sayfalar');
      const yol = location.pathname.replace(/\/$/, '');
      bar.innerHTML = `<b>MAKOM · ${durum && durum.bulut ? 'bulut' : 'saha'}</b>` + SAY.map(([u, ad]) => `<a href="${u}"${yol === u ? ' class="secili"' : ''}>${ad}${u === '/admin/alarmlar' ? '<span id="mkAl"></span>' : ''}</a>`).join('')
        + `<span class="sag">${durum && durum.ben && durum.bulut ? String(durum.ben.kim).replace(/[<>&"]/g, '') : 'yerel panel'}</span>`;
      document.body.insertBefore(bar, document.body.firstChild);
      // panelin kendi modül menüsü (demo merkezine götürür) canlıda gizlenir; üstteki menü yerini alır
      const eski = document.querySelector('nav.sitenav'); if (eski) eski.hidden = true;
      if (durum && durum.alarmlar) this.alarmlar(durum.alarmlar.aktif || []);
    },
    // Canlı komut kartı (tünel ve oda panelleri). tanim: [{ ad, tur: 'bool'|'yuzde'|'secenek', kod, geri, min, secenek }], yerinden sonra eklenir.
    // 'secenek': register kod taşır (2 = çalıştır, 6 = durdur); düğmeler haritadaki izinli kodlardan gelir.
    // Yazma sahada kapalıysa veya rol yetmiyorsa kart çıkmaz. Her komut servisin yazma kapısından geçer (aralık, izin listesi).
    // Ünitenin haritada yazılabilir (yazma = evet) bütün satırlarından komut tanımı: önce kodlu komutlar (mod, çalıştır/durdur), sonra yüzdeler.
    // Adlar PLC ekibinin listesindeki tanımdan gelir; geri bildirim sinyali haritada varsa durum olarak gösterilir.
    haritaKomut(durum, unite) {
      const sin = ((durum || {}).harita || {}).sinyaller || [], kod = new Map(sin.map(x => [x.kod, x]));
      const ad = x => { const t = (x.mtanim || x.aciklama || x.kod).replace(/\s*\(.*$/, ''); return t.charAt(0) + t.slice(1).toLocaleLowerCase('tr'); };
      return sin.filter(x => x.kod.startsWith(unite + '-') && x.yazma === 'evet').map(x => {
        const k = x.kod.slice(unite.length + 1), g = x.secenek ? kod.get(`${unite}-${k.replace(/^CMD-/, 'IN-')}`) : (x.geri && kod.get(x.geri));
        return { ad: ad(x), tur: x.secenek ? 'secenek' : x.tip === 'bool' ? 'bool' : 'yuzde', kod: k, adres: x.adres, secenek: x.secenek, min: x.min != null ? x.min : 0,
          geri: g && g.kod !== x.kod ? g.kod.slice(unite.length + 1) : null, geriSecenek: g && g.secenek };
      }).sort((a, b) => (b.tur === 'secenek') - (a.tur === 'secenek'));
    },
    // Yönetim sayfasında simülasyon araçları (arıza senaryoları, hız, başa sar) gizlenmez: kilitli görünür, nedeni yazar.
    simKilit(simAdres) {
      const sl = document.getElementById('scList'), cs = document.getElementById('clearSc'), dm = document.querySelector('.card.demo');
      if (sl) { sl.hidden = false; sl.querySelectorAll('button').forEach(b => { b.disabled = true; b.style.opacity = '.55'; b.style.cursor = 'not-allowed'; b.title = 'Arıza senaryoları yalnız simülasyonda denenir'; }); }
      if (cs) { cs.hidden = false; cs.disabled = true; cs.style.opacity = '.55'; }
      if (dm) { dm.hidden = false; dm.querySelectorAll('button').forEach(b => { b.disabled = true; b.style.opacity = '.55'; b.style.cursor = 'not-allowed'; });
        const s = dm.querySelector('span'); if (s) s.innerHTML = `<b>Canlı PLC verisi</b> · gerçek zamanlı. Hızlandırma, başa sarma ve arıza senaryoları yalnız <a href="${simAdres}" style="color:inherit;font-weight:700">simülasyonda ↗</a>`;
        const sel = dm.querySelector('select'); if (sel) sel.disabled = true; }
    },
    komutKart(yer, unite, tanim, durum) {
      this.durum = durum || this.durum;
      const D = this.durum || {}, rolOk = !D.bulut || ['operator', 'yonetici'].includes(D.ben && D.ben.rol);
      if (!D.ayar) { if (this.kart) { this.kart.remove(); this.kart = null; } return; }
      if (!tanim.length) {   // bölüm gizlenmez: bu ünite için PLC listesinde komut adresi yoksa bunu söyler
        if (this.kart && this.kart.dataset.u === unite && this.kart.dataset.imza === 'bos') return;
        if (this.kart) this.kart.remove();
        const b = this.kart = document.createElement('section'); b.className = 'mk-komut'; b.dataset.u = unite; b.dataset.imza = 'bos'; b.setAttribute('aria-label', 'Komutlar');
        b.innerHTML = `<h2>ELLE KUMANDA · ${unite}</h2><p class="alt" style="margin:0">PLC adres listesinde ${unite} için komut adresi yok; fan, damper ve mod buradan verilemez. Adresler eklenince kumandalar bu kartta açılır.</p>`;
        yer.after(b); return;
      }
      // Yazma kapalıyken ya da rol yetmezken kart gizlenmez: kilitli görünür, neden kilitli olduğu yazar
      this.kilit = !D.ayar.yazma ? 'Komutlar kilitli: sahada yazma kapalı. Yazma anahtarı yalnız saha bilgisayarında açılır.' : !rolOk ? 'Komut vermek için operatör yetkisi gerekir; hesabınız yalnız izleyebilir.' : '';
      const imza = tanim.map(t => `${t.kod}:${t.tur}:${(t.secenek || []).map(o => o.v).join(',')}`).join('|') + '|' + this.kilit, esc = x => String(x).replace(/[<>&"]/g, '');
      if (this.kart && this.kart.dataset.u === unite && this.kart.dataset.imza === imza) return;
      if (this.kart) this.kart.remove();
      const k = this.kart = document.createElement('section'); k.className = 'mk-komut'; k.dataset.u = unite; k.dataset.imza = imza; k.setAttribute('aria-label', 'Komutlar');
      k.innerHTML = `<h2>ELLE KUMANDA · ${unite}</h2><p class="alt">Buradan verilen komut saha bilgisayarına gider, o da PLC'ye yazar. Her komut onay ister ve değişiklik kaydına geçer.</p><div class="uyar" hidden></div>
        <div class="izg">${tanim.map((t, i) => `<div class="ek" data-i="${i}"><b>${esc(t.ad)}${t.adres ? ` <small style="font-weight:400;color:#5b6478;font-family:ui-monospace,Menlo,monospace">${esc(t.adres)}</small>` : ''}</b>${t.tur === 'bool'
          ? `<div class="sat"><button class="ac" data-v="1">Çalıştır</button><button class="dur" data-v="0">Durdur</button></div>`
          : t.tur === 'secenek' ? `<div class="sat">${t.secenek.map(o => `<button class="${/dur|kapat/i.test(o.ad) ? 'dur' : 'ac'}" data-v="${+o.v}">${esc(o.ad)}</button>`).join('')}</div>`
          : `<div class="sat"><input type="range" min="${t.min || 0}" max="100" step="1" value="${t.min || 0}" aria-label="${t.ad}"><input type="number" min="${t.min || 0}" max="100" step="1" value="${t.min || 0}" aria-label="${t.ad} değeri"><button>Yaz</button></div>`}<div class="du"></div></div>`).join('')}</div>`;
      yer.after(k);
      tanim.forEach((t, i) => {
        const e = k.querySelector(`.ek[data-i="${i}"]`), du = e.querySelector('.du');
        const gonder = async (deger, onayMetni) => {
          if (onayMetni && !confirm(onayMetni)) return;
          du.className = 'du'; du.textContent = 'gönderiliyor…';
          try {
            const r = await fetch('/api/yaz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kod: `${unite}-${t.kod}`, deger }) });
            const j = await r.json().catch(() => ({}));
            du.className = 'du ' + (r.ok ? 'ok' : 'bad'); du.textContent = r.ok ? (j.atlandi ? 'PLC zaten bu değerde' : t.tur === 'secenek' ? `komut gönderildi (${deger})` : `${deger} yazıldı · geri bildirim bekleniyor`) : (j.hata || `HTTP ${r.status}`);
          } catch (x) { du.className = 'du bad'; du.textContent = x.message; }
          e.dataset.son = Date.now();
        };
        if (t.tur === 'bool') e.querySelectorAll('button').forEach(b => b.onclick = () => gonder(+b.dataset.v, `${unite} · ${t.ad}: ${b.dataset.v === '1' ? 'çalıştırılsın' : 'durdurulsun'} mı?`));
        else if (t.tur === 'secenek') e.querySelectorAll('button').forEach(b => b.onclick = () => gonder(+b.dataset.v, `${unite} · ${t.ad}: "${b.textContent}" komutu gönderilsin mi?`));
        else {
          const r = e.querySelector('input[type=range]'), n = e.querySelector('input[type=number]'), enAz = t.min || 0;
          r.oninput = () => { n.value = r.value; e.dataset.dokundu = '1'; }; n.oninput = () => { r.value = n.value; e.dataset.dokundu = '1'; };
          e.querySelector('button').onclick = async () => {
            const deger = Number(String(n.value).replace(',', '.'));
            if (n.value === '' || !Number.isFinite(deger) || deger < enAz || deger > 100) { du.className = 'du bad'; du.textContent = `${enAz}–100 arasında bir değer girin`; return; }
            await gonder(deger, `${unite} · ${t.ad}: %${deger} yazılsın mı?`);
            delete e.dataset.dokundu;   // yazıldıktan sonra kaydırıcı yine PLC'deki hedefi izler
          };
        }
      });
      this.tanim = tanim;
    },
    komutGuncelle(a, unite) {
      const k = this.kart; if (!k || !a || k.dataset.u !== unite || k.dataset.imza === 'bos') return;
      const v = kod => { const x = a.d[`${unite}-${kod}`]; return x && x[2] === 'iyi' ? x[0] : null; };
      const rem = a.d['SYS-IN-REMOTE'], uyar = k.querySelector('.uyar');
      // Haritada SYS-IN-REMOTE yoksa PLC'de uzaktan kontrol el sıkışması yoktur: komutlar bu sinyale bağlı kilitlenmez
      const uzaktan = !rem || (rem[2] === 'iyi' && rem[0] === 1);
      const bagli = a.baglanti && (a.baglanti.durum === 'bagli' || a.baglanti.durum === 'kismen');
      uyar.hidden = uzaktan && bagli && !this.kilit;
      uyar.textContent = this.kilit ? this.kilit : !bagli ? 'PLC bağlantısı yok: komut gönderilemez.' : 'PLC uzaktan kontrolde değil: komutlar kilitli. Sinyaller sayfasından uzaktan kontrol isteyin.';
      k.querySelectorAll('button, input').forEach(x => { x.disabled = !(uzaktan && bagli) || !!this.kilit; });
      this.tanim.forEach((t, i) => {
        const e = k.querySelector(`.ek[data-i="${i}"]`), du = e.querySelector('.du');
        if (e.dataset.son && Date.now() - e.dataset.son < 6000) return;   // komut mesajı biraz kalsın
        if (t.tur === 'secenek') {
          const adi = (x, l) => { if (x == null) return '—'; const o = (l || []).find(o => o.v === x); return o ? o.ad : x === 0 ? 'yok (0)' : `${x} · tanımsız`; };
          const h = v(t.kod), y = (a.yazmalar || {})[`${unite}-${t.kod}`];
          du.className = 'du' + (y && y.durum === 'hata' ? ' bad' : '');
          du.textContent = `${t.geri ? `durum: ${adi(v(t.geri), t.geriSecenek)} · ` : ''}son komut: ${adi(h, t.secenek)}${y && y.durum === 'hata' && Date.now() - y.zaman < 120000 ? ' · yazılamadı' : ''}`;
        }
        else if (t.tur === 'bool') { const c = v(t.geri), h = v(t.kod); du.className = 'du'; du.textContent = `durum: ${c == null ? '—' : c ? 'çalışıyor' : 'duruyor'} · istek ${h == null ? '—' : h ? 'çalış' : 'dur'}`; }
        else {
          const h = v(t.kod), g = t.geri ? v(t.geri) : null, y = (a.yazmalar || {})[`${unite}-${t.kod}`];
          if (!e.dataset.dokundu && h != null) { e.querySelector('input[type=range]').value = h; e.querySelector('input[type=number]').value = Math.round(h); }
          const durum = y && Date.now() - y.zaman < 120000 ? ({ uygulandi: ' · PLC uyguladı', farkli: ` · PLC farklı uyguluyor`, bekliyor: ' · doğrulanıyor', hata: ' · yazılamadı' }[y.durum] || '') : '';
          du.className = 'du' + (y && y.durum === 'farkli' ? ' bad' : y && y.durum === 'uygulandi' && Date.now() - y.zaman < 120000 ? ' ok' : '');
          du.textContent = `hedef ${h == null ? '—' : h.toLocaleString('tr-TR') + ' %'}${t.geri ? ` · PLC uyguluyor ${g == null ? '—' : g.toLocaleString('tr-TR') + ' %'}` : ''}${durum}`;
        }
      });
    },
    // Panelin canlı akışından her değer paketinde çağrılır: sistem durumu bandı ve veri bayatlama denetimi
    veriGeldi(a) {
      this.son = Date.now(); this.sonPaket = a;
      if (!this.bayatZ) this.bayatZ = setInterval(() => this.bantCiz(), 1000);
      this.bantCiz();
    },
    bantCiz() {
      if (!bar) return;
      let b = document.getElementById('mkBant');
      if (!b) { b = document.createElement('div'); b.id = 'mkBant'; b.className = 'mk-bant'; b.setAttribute('role', 'status'); bar.after(b); }
      const a = this.sonPaket || { d: {} }, sv = k => { const x = a.d[k]; return x && x[2] === 'iyi' ? x[0] : null; };
      const bayat = Date.now() - (this.son || 0) > 5000, D = this.durum || {}, yazma = D.ayar && D.ayar.yazma;
      document.body.classList.toggle('mk-bayat', bayat);
      let m = '', sari = false;
      if (bayat) m = `Veri güncel değil: son güncelleme ${new Date(this.son).toLocaleTimeString('tr-TR', { hour12: false })}. Ekrandaki değerler eski.`;
      else if (a.baglanti && a.baglanti.durum === 'edge-yok') m = 'Saha bilgisayarı buluta bağlı değil; değerler gelmiyor.';
      else if (sv('SYS-IN-ESTOP') === 1) m = 'ACİL STOP BASILI';
      else if (yazma && sv('SYS-IN-SAFE') === 1) { m = 'PLC güvenli modda: bilgisayarın hedeflerini uygulamıyor.'; sari = true; }
      b.hidden = !m; b.textContent = m; b.className = 'mk-bant' + (sari ? ' sari' : '');
    },
    alarmlar(aktif) {
      const e = document.getElementById('mkAl'); if (!e) return;
      const l = (aktif || []).filter(a => !a.raf), n = l.length, onaysiz = l.filter(a => !a.onay).length, kritik = l.some(a => a.oncelik === 'kritik' && a.durum === 'aktif');
      e.className = n ? 'rz' + (kritik ? '' : ' sari') : ''; e.textContent = n ? (onaysiz ? `${n} · ${onaysiz} onaysız` : String(n)) : '';
    },
  };
})();
