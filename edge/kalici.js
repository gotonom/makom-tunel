// Kalıcı JSON dosyaları: elektrik kesilse de yarım kalmayan yazma ve bozuk dosyayı sessizce silmeyen okuma.
'use strict';
const fs = require('fs');
const path = require('path');

// Önce geçici dosyaya yazar, diske indirir (fsync), eskisini .bak olarak saklar, sonra yerine koyar.
function yaz(dosya, icerik) {
  fs.mkdirSync(path.dirname(dosya), { recursive: true });
  const tmp = dosya + '.tmp';
  const fd = fs.openSync(tmp, 'w');
  try { fs.writeSync(fd, icerik); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  try { fs.copyFileSync(dosya, dosya + '.bak'); } catch (e) { /* ilk yazma */ }
  fs.renameSync(tmp, dosya);
}

// Okur. Dosya yoksa { yok: true }. Bozuksa dosyayı .bozuk-ZAMAN adıyla saklar, .bak'tan dener ve uyarır.
function oku(dosya, uyar) {
  let metin;
  try { metin = fs.readFileSync(dosya, 'utf8'); }
  catch (e) {
    if (e.code === 'ENOENT') return { yok: true };
    uyar(`${path.basename(dosya)} okunamadı (${e.code || e.message}); yedekten deneniyor`);
    return yedek(dosya, uyar);
  }
  try { return { veri: JSON.parse(metin) }; }
  catch (e) {
    const ad = `${dosya}.bozuk-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    try { fs.renameSync(dosya, ad); } catch (e2) { /* */ }
    uyar(`${path.basename(dosya)} bozuk (${e.message}); ${path.basename(ad)} olarak saklandı, yedekten deneniyor`);
    return yedek(dosya, uyar);
  }
}
function yedek(dosya, uyar) {
  try { const v = JSON.parse(fs.readFileSync(dosya + '.bak', 'utf8')); uyar(`${path.basename(dosya)} yedekten (.bak) geri yüklendi; son değişiklikler eksik olabilir`); return { veri: v, yedekten: true }; }
  catch (e) { uyar(`${path.basename(dosya)} yedeği de okunamadı; veri boş başlıyor, bozuk dosya saklandı`); return { bozuk: true }; }
}

module.exports = { yaz, oku };
