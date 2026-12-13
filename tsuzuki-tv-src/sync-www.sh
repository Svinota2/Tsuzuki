#!/usr/bin/env bash
# ============================================================
#  Копирует интерфейс из ПК-версии в Android-проект.
#  Запуск:  ./sync-www.sh /путь/к/tsuzuki   (по умолчанию ../tsuzuki)
#  Интерфейс у обеих версий общий: правишь src/renderer на ПК —
#  запускаешь этот скрипт — собираешь APK.
# ============================================================
set -euo pipefail
cd "$(dirname "$0")"
SRC="${1:-../tsuzuki-src}/src/renderer"
OUT="app/src/main/assets/www"
[ -f "$SRC/index.html" ] || { echo "Не найден $SRC/index.html"; exit 1; }

# The checked-in host list is not part of the shared desktop renderer.
[ -s "$OUT/adblock-hosts.txt" ] || { echo "Восстанови $OUT/adblock-hosts.txt из Git перед синхронизацией"; exit 1; }
DST="$(mktemp -d "${OUT}.tmp.XXXXXX")"
trap 'rm -rf "$DST"' EXIT
cp -r "$SRC"/. "$DST"/
rm -f "$DST/views/player.js.bak" "$DST/styles/redesign-desktop.css"
cp "$OUT/adblock-hosts.txt" "$DST"/
cp tv-web/android-api.js tv-web/tv-nav.js tv-web/tv.css tv-web/redesign-tv.css tv-web/player-embed.html "$DST"/

# index.html: ширина страницы под ТВ, мост к Android, навигация пультом
python3 - "$DST/index.html" <<'PY'
import sys, re
p = sys.argv[1]
s = open(p, encoding='utf-8').read()
s = s.replace('  <link rel="stylesheet" href="styles/redesign-desktop.css" />\n', '', 1)
s = s.replace('<meta charset="UTF-8" />', '<meta charset="UTF-8" />\n  <meta name="viewport" content="width=1280" />', 1)
s = s.replace('<link rel="stylesheet" href="styles/app.css" />', '<link rel="stylesheet" href="styles/app.css" />\n  <link rel="stylesheet" href="tv.css" />\n  <link rel="stylesheet" href="redesign-tv.css" />', 1)
s = s.replace('<script type="module" src="app.js"></script>', '<script src="android-api.js"></script>\n  <script type="module" src="app.js"></script>\n  <script src="tv-nav.js" defer></script>', 1)
# сайты не грузим внутрь — Shikimori идёт через Java-мост
open(p, 'w', encoding='utf-8').write(s)
PY
rm -rf "$OUT"
mv "$DST" "$OUT"
echo "Готово: $OUT"
