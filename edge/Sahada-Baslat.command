#!/bin/bash
# MAKOM saha servisi: Finder'da çift tıklayınca başlar ve paneli tarayıcıda açar.
# Bu pencere açık kaldıkça servis çalışır; kapatmak için pencerede Ctrl+C.
# Mac çalışırken uykuya geçmez (caffeinate). Yazma kapalı başlar.
# kısayoldan (Makom klasöründeki MAKOM-Saha-Baslat.command) açılsa da asıl klasöre geçer
cd "$(dirname "$(readlink -f "$0" 2>/dev/null || echo "$0")")" || exit 1
if lsof -nP -iTCP:8080 -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Servis zaten çalışıyor; panel açılıyor."
  open "http://127.0.0.1:8080"
  exit 0
fi
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js bulunamadı. nodejs.org'dan LTS sürümünü kurun."; read -r -p "Kapatmak için Enter"; exit 1
fi
[ -d node_modules ] || npm install --omit=dev
echo "MAKOM servisi başlıyor · panel: http://127.0.0.1:8080 · durdurmak için Ctrl+C"
( sleep 3; open "http://127.0.0.1:8080" ) &
exec caffeinate -dims node servis.js
