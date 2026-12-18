#!/bin/bash
# Saha bilgisayarını MAKOM bulut paneline bağlar ve anahtarı edge/ayarlar.yerel.json dosyasına yazar
# (yalnız bu kullanıcı okuyabilir), sonra servisi yeniden başlatır.
#
#   bulut-anahtari.sh          Railway'deki mevcut EDGE_TOKEN'ı sorar.
#   bulut-anahtari.sh --yeni   Yeni bir anahtar üretir ve panoya kopyalar; Railway'de EDGE_TOKEN'a
#                              yapıştırılınca eski anahtarı taşıyan bütün kopyalar (eski bilgisayar,
#                              kurulum paketi) buluta bağlanamaz.
set -euo pipefail
EDGE="$(cd "$(dirname "$0")/../.." && pwd)"
YENI=0
if [ "${1:-}" = "--yeni" ]; then YENI=1; shift; fi
ADRES="${1:-https://makom-tunel-production.up.railway.app}"

if [ "$YENI" = 1 ]; then
  TOKEN="$(openssl rand -hex 32)"
  printf '%s' "$TOKEN" | pbcopy
else
  read -r -s -p "EDGE_TOKEN (Railway → makom-tunel → Variables): " TOKEN; echo
  [ -n "$TOKEN" ] || { echo "Anahtar boş, bir şey değişmedi."; exit 1; }
fi

umask 077
printf '{ "bulut_adres": "%s", "edge_token": "%s" }\n' "$ADRES" "$TOKEN" > "$EDGE/ayarlar.yerel.json"
chmod 600 "$EDGE/ayarlar.yerel.json"
pkill -f "node servis.js" || true   # launchd servisi 10 sn içinde anahtarla yeniden başlatır

if [ "$YENI" = 1 ]; then
  echo "Yeni anahtar bu Mac'e kaydedildi ve panoya kopyalandı."
  echo "Şimdi Railway → makom-tunel → Variables → EDGE_TOKEN değerini silip ⌘V ile yapıştırın ve kaydedin."
  echo "Railway yeniden başlayana kadar (1-2 dk) bağlantı hatası görmek normal."
else
  echo "Kaydedildi. Servis yeniden başlıyor; 15 sn sonra: tail -5 ~/Library/Logs/makom-edge.log"
fi
