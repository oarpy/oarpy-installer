#!/usr/bin/env bash
# Regenera el logo de la TUI a partir del avatar de GitHub.
#   tools/avatar.sh [usuario]      (por defecto: oarpy)
# Baja el avatar (https://avatars.githubusercontent.com/<usuario>, el mismo de github.com/<usuario>.png),
# recorta el fondo, lo escala y escribe las grillas de colores
# que dibuja lib/logo.sh: assets/avatar-32.txt (32x32) y assets/avatar-16.txt (16x16). Tambien guarda la
# imagen original en assets/avatar.png. Necesita curl e ImageMagick (magick o convert). Solo corre en
# la maquina de desarrollo: el instalador usa las grillas ya generadas y no baja nada.
set -euo pipefail

user=${1:-oarpy}
[[ $user =~ ^[A-Za-z0-9-]+$ ]] || { echo "usuario de GitHub inválido: $user" >&2; exit 2; }
root=$(cd "$(dirname "$0")/.." && pwd)
assets="$root/assets"

if command -v magick >/dev/null 2>&1; then im=(magick)
elif command -v convert >/dev/null 2>&1; then im=(convert)
else echo "falta ImageMagick (magick o convert)" >&2; exit 1; fi

work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
mkdir -p "$assets"

echo "Bajando el avatar de https://avatars.githubusercontent.com/$user ..."
curl -fsSL --retry 3 -o "$work/avatar.png" "https://avatars.githubusercontent.com/$user?s=460"

# Color de fondo = pixel (0,0). Se recorta el borde de ese color y se vuelve a un cuadrado con margen.
bg=$("${im[@]}" "$work/avatar.png" -format '#%[hex:p{0,0}]' info:)
"${im[@]}" "$work/avatar.png" -alpha remove -background "$bg" -fuzz 6% -trim +repage "$work/trim.png"
wh=$("${im[@]}" "$work/trim.png" -format '%w %h' info:)
w=${wh% *} h=${wh#* }
side=$(((w > h ? w : h) * 106 / 100))
"${im[@]}" "$work/trim.png" -background "$bg" -gravity center -extent "${side}x${side}" "$work/square.png"

# Escribe una grilla: una fila por linea, colores RRGGBB separados por espacios.
grid() {
  local size=$1 out=$2
  {
    echo "# Avatar de GitHub de $user (https://avatars.githubusercontent.com/$user), ${size}x${size}."
    echo "# Generado por tools/avatar.sh: una fila por linea, colores RRGGBB."
    "${im[@]}" "$work/square.png" -scale "${size}x${size}!" -depth 8 txt:- |
      awk -v n="$size" 'NR > 1 {
        split($1, xy, /[,:]/); hex = $3; sub(/^#/, "", hex); hex = substr(hex, 1, 6)
        row[xy[2]] = row[xy[2]] (xy[1] == 0 ? "" : " ") hex
      } END { for (y = 0; y < n; y++) print row[y] }'
  } >"$out"
  echo "escrito $out"
}

grid 32 "$assets/avatar-32.txt"
grid 16 "$assets/avatar-16.txt"
cp "$work/avatar.png" "$assets/avatar.png"
echo "escrito $assets/avatar.png"
