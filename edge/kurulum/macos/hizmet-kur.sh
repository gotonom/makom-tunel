#!/bin/bash
# MAKOM saha servisini macOS sistem hizmeti olarak kurar (yönetici yetkisi ister).
set -euo pipefail
KAYNAK="$(cd "$(dirname "$0")" && pwd)/com.gotonom.makom-edge.plist"
HEDEF=/Library/LaunchDaemons/com.gotonom.makom-edge.plist
launchctl bootout system/com.gotonom.makom-edge 2>/dev/null || true
cp "$KAYNAK" "$HEDEF"
chown root:wheel "$HEDEF"
chmod 644 "$HEDEF"
launchctl bootstrap system "$HEDEF"
launchctl enable system/com.gotonom.makom-edge
echo "MAKOM servisi kuruldu."
