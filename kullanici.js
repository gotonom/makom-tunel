// Bulut paneli için kullanıcı girdisi üretir: node kullanici.js <ad> <rol>
// Şifreyi sorar (ekranda görünmez) ve PANEL_KULLANICILAR'a eklenecek satırı yazar. Şifrenin kendisi hiçbir yere kaydedilmez.
// Roller: izleyici (yalnız görür), operator (hedef, parametre, reçete uygulama, program, alarm onayı), yonetici (+ PLC bağlantısı, harita, alarm kuralları, reçete kaydı).
// Birden çok kullanıcı ";" ile ayrılır:  railway variables --set "PANEL_KULLANICILAR=ata:yonetici:scrypt$…;tarkan:operator:scrypt$…"
'use strict';
const crypto = require('crypto');
const readline = require('readline');

const [ad, rol] = process.argv.slice(2);
if (!ad || !/^[a-z0-9._-]{2,40}$/i.test(ad) || !['izleyici', 'operator', 'yonetici'].includes(rol)) {
  console.error('Kullanım: node kullanici.js <ad> <izleyici|operator|yonetici>');
  process.exit(1);
}
function sor(soru) {
  return new Promise(ok => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = s => { if (s.includes(soru)) process.stdout.write(s); };
    rl.question(soru, c => { rl.close(); process.stdout.write('\n'); ok(c); });
  });
}
(async () => {
  const s1 = process.env.SIFRE || await sor('Şifre (en az 10 karakter): ');
  if (s1.length < 10) { console.error('Şifre en az 10 karakter olmalı'); process.exit(1); }
  if (!process.env.SIFRE) { const s2 = await sor('Şifre (tekrar): '); if (s1 !== s2) { console.error('Şifreler aynı değil'); process.exit(1); } }
  const tuz = crypto.randomBytes(16);
  const ozet = crypto.scryptSync(s1, tuz, 32);
  console.log(`${ad.toLowerCase()}:${rol}:scrypt$${tuz.toString('hex')}$${ozet.toString('hex')}`);
})();
