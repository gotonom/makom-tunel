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
  .mk-komut .ok{color:#1b7f4b}.mk-komut .bad{color:#c0262d}`;
  document.head.appendChild(st);
  const SAY = [['/tesis', 'Genel bakış'], ['/bunker.html', 'Bunker'], ['/tunel.html', 'Tünel'], ['/oda.html', 'Odalar'], ['/alarmlar', 'Alarmlar'], ['/ayarlar', 'Ayarlar'], ['/sinyaller', 'Sinyaller']];
  let bar;
  window.MakomBar = {
    kur(durum) {
      if (bar) return;
      bar = document.createElement('nav'); bar.className = 'mk-bar'; bar.setAttribute('aria-label', 'Canlı sayfalar');
      const yol = location.pathname.replace(/\/$/, '');
      bar.innerHTML = `<b>MAKOM · ${durum && durum.bulut ? 'bulut' : 'saha'}</b>` + SAY.map(([u, ad]) => `<a href="${u}"${yol === u ? ' class="secili"' : ''}>${ad}${u === '/alarmlar' ? '<span id="mkAl"></span>' : ''}</a>`).join('')
        + `<span class="sag">${durum && durum.ben && durum.bulut ? String(durum.ben.kim).replace(/[<>&"]/g, '') : 'yerel panel'}</span>`;
      document.body.insertBefore(bar, document.body.firstChild);
      // panelin kendi modül menüsü (demo merkezine götürür) canlıda gizlenir; üstteki menü yerini alır
      const eski = document.querySelector('nav.sitenav'); if (eski) eski.hidden = true;
      if (durum && durum.alarmlar) this.alarmlar(durum.alarmlar.aktif || []);
    },
    // Canlı komut kartı (tünel ve oda panelleri). tanim: [{ ad, tur: 'bool'|'yuzde', kod, geri }], yerinden sonra eklenir.
    // Yazma sahada kapalıysa veya rol yetmiyorsa kart çıkmaz. Her komut servisin yazma kapısından geçer (aralık, izin listesi).
    komutKart(yer, unite, tanim, durum) {
      this.durum = durum || this.durum;
      const D = this.durum || {}, rolOk = !D.bulut || ['operator', 'yonetici'].includes(D.ben && D.ben.rol);
      if (!D.ayar || !D.ayar.yazma || !rolOk) { if (this.kart) { this.kart.remove(); this.kart = null; } return; }
      if (this.kart && this.kart.dataset.u === unite) return;
      if (this.kart) this.kart.remove();
      const k = this.kart = document.createElement('section'); k.className = 'mk-komut'; k.dataset.u = unite; k.setAttribute('aria-label', 'Komutlar');
      k.innerHTML = `<h2>KOMUTLAR · ${unite}</h2><p class="alt">Hedefler PLC'ye yazılır; PLC kendi sınırlarını uygular ve uyguladığı değeri geri bildirir.</p><div class="uyar" hidden></div>
        <div class="izg">${tanim.map((t, i) => `<div class="ek" data-i="${i}"><b>${t.ad}</b>${t.tur === 'bool'
          ? `<div class="sat"><button class="ac" data-v="1">Çalıştır</button><button class="dur" data-v="0">Durdur</button></div>`
          : `<div class="sat"><input type="range" min="0" max="100" step="1" value="0" aria-label="${t.ad}"><input type="number" min="0" max="100" step="1" value="0" aria-label="${t.ad} değeri"><button>Yaz</button></div>`}<div class="du"></div></div>`).join('')}</div>`;
      yer.after(k);
      tanim.forEach((t, i) => {
        const e = k.querySelector(`.ek[data-i="${i}"]`), du = e.querySelector('.du');
        const gonder = async (deger, onayMetni) => {
          if (onayMetni && !confirm(onayMetni)) return;
          du.className = 'du'; du.textContent = 'gönderiliyor…';
          try {
            const r = await fetch('/api/yaz', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kod: `${unite}-${t.kod}`, deger }) });
            const j = await r.json().catch(() => ({}));
            du.className = 'du ' + (r.ok ? 'ok' : 'bad'); du.textContent = r.ok ? (j.atlandi ? 'PLC zaten bu değerde' : `${deger} yazıldı · geri bildirim bekleniyor`) : (j.hata || `HTTP ${r.status}`);
          } catch (x) { du.className = 'du bad'; du.textContent = x.message; }
          e.dataset.son = Date.now();
        };
        if (t.tur === 'bool') e.querySelectorAll('button').forEach(b => b.onclick = () => gonder(+b.dataset.v, `${unite} · ${t.ad}: ${b.dataset.v === '1' ? 'çalıştırılsın' : 'durdurulsun'} mı?`));
        else {
          const r = e.querySelector('input[type=range]'), n = e.querySelector('input[type=number]');
          r.oninput = () => { n.value = r.value; e.dataset.dokundu = '1'; }; n.oninput = () => { r.value = n.value; e.dataset.dokundu = '1'; };
          e.querySelector('button').onclick = () => gonder(+n.value);
        }
      });
      this.tanim = tanim;
    },
    komutGuncelle(a, unite) {
      const k = this.kart; if (!k || !a || k.dataset.u !== unite) return;
      const v = kod => { const x = a.d[`${unite}-${kod}`]; return x && x[2] === 'iyi' ? x[0] : null; };
      const rem = a.d['SYS-IN-REMOTE'], uyar = k.querySelector('.uyar');
      const uzaktan = rem && rem[2] === 'iyi' && rem[0] === 1;
      uyar.hidden = uzaktan; uyar.textContent = 'PLC uzaktan kontrolde değil: komut yazılır ama PLC uygulamaz. Sinyaller sayfasından uzaktan kontrol isteyin.';
      this.tanim.forEach((t, i) => {
        const e = k.querySelector(`.ek[data-i="${i}"]`), du = e.querySelector('.du');
        if (e.dataset.son && Date.now() - e.dataset.son < 6000) return;   // komut mesajı biraz kalsın
        if (t.tur === 'bool') { const c = v(t.geri), h = v(t.kod); du.className = 'du'; du.textContent = `durum: ${c == null ? '—' : c ? 'çalışıyor' : 'duruyor'} · istek ${h == null ? '—' : h ? 'çalış' : 'dur'}`; }
        else {
          const h = v(t.kod), g = t.geri ? v(t.geri) : null;
          if (!e.dataset.dokundu && h != null) { e.querySelector('input[type=range]').value = h; e.querySelector('input[type=number]').value = Math.round(h); }
          du.className = 'du'; du.textContent = `hedef ${h == null ? '—' : h.toLocaleString('tr-TR') + ' %'}${t.geri ? ` · PLC uyguluyor ${g == null ? '—' : g.toLocaleString('tr-TR') + ' %'}` : ''}`;
        }
      });
    },
    alarmlar(aktif) {
      const e = document.getElementById('mkAl'); if (!e) return;
      const l = (aktif || []).filter(a => !a.raf), n = l.length, onaysiz = l.filter(a => !a.onay).length, kritik = l.some(a => a.oncelik === 'kritik' && a.durum === 'aktif');
      e.className = n ? 'rz' + (kritik ? '' : ' sari') : ''; e.textContent = n ? (onaysiz ? `${n} · ${onaysiz} onaysız` : String(n)) : '';
    },
  };
})();
