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
  .mk-bar .sag{margin-left:auto;font-size:12px;opacity:.8;white-space:nowrap;padding-left:10px}`;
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
    alarmlar(aktif) {
      const e = document.getElementById('mkAl'); if (!e) return;
      const l = (aktif || []).filter(a => !a.raf), n = l.length, onaysiz = l.filter(a => !a.onay).length, kritik = l.some(a => a.oncelik === 'kritik' && a.durum === 'aktif');
      e.className = n ? 'rz' + (kritik ? '' : ' sari') : ''; e.textContent = n ? (onaysiz ? `${n} · ${onaysiz} onaysız` : String(n)) : '';
    },
  };
})();
