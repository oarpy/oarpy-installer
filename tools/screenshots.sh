#!/usr/bin/env bash
# Regenera las capturas de screenshots/ recorriendo la TUI real (gum) dentro de tmux.
# Como el instalador solo corre en el ISO live, las capturas usan una VISTA PREVIA: un lanzador
# temporal que carga lib/*.sh y reemplaza el entorno por uno falso (ISO live, discos NVMe + HDD,
# CPU) y el ejecutor por uno que solo imprime los comandos. No ejecuta nada ni toca discos.
# Cada pantalla se captura con `tmux capture-pane -e`, se pasa a HTML (tools/ansi2html.awk) y se
# fotografia con Chromium headless.
# Necesita: tmux, gum, jq, awk y chromium (o CHROME=/ruta/al/binario).
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
out="$root/screenshots"
work=$(mktemp -d)
session="oarpy-shots-$$"
cols=100 rows=34

chrome=${CHROME:-}
if [[ -z $chrome ]]; then
  for c in chromium chromium-browser google-chrome google-chrome-stable; do
    command -v "$c" >/dev/null 2>&1 && { chrome=$c; break; }
  done
fi
[[ -n $chrome ]] || { echo "falta chromium (o definí CHROME=/ruta/al/binario)" >&2; exit 1; }
for tool in tmux gum jq awk; do command -v "$tool" >/dev/null 2>&1 || { echo "falta $tool" >&2; exit 1; }; done

cleanup() { tmux kill-session -t "$session" 2>/dev/null || true; rm -rf -- "$work"; }
trap cleanup EXIT

cp "$root/test/fixtures/cpuinfo-v3" "$work/cpuinfo"
cat >"$work/lsblk.json" <<'EOF2'
{"blockdevices": [
  {"name": "/dev/nvme0n1", "size": "476.9G", "type": "disk", "model": "Samsung SSD 980", "children": [
    {"name": "/dev/nvme0n1p1", "size": "1G", "type": "part", "fstype": "vfat", "label": "ESP", "parttypename": "EFI System", "mountpoints": [null]},
    {"name": "/dev/nvme0n1p2", "size": "475.9G", "type": "part", "fstype": null, "label": null, "parttypename": "Linux root (x86-64)", "mountpoints": [null]}]},
  {"name": "/dev/sda", "size": "1.8T", "type": "disk", "model": "WDC WD20EZRZ", "children": [
    {"name": "/dev/sda1", "size": "1.8T", "type": "part", "fstype": "ext4", "label": "home", "parttypename": "Linux home", "mountpoints": [null]}]}
]}
EOF2

cat >"$work/preview.sh" <<EOF2
#!/usr/bin/env bash
# VISTA PREVIA para capturas: entorno y ejecutor falsos. No ejecuta ningun comando del plan.
set -o nounset -o pipefail
OARPY_ROOT='$root'
for lib in common flavors detect state packages plan describe answers gates execute cli logo ui; do
  source "\$OARPY_ROOT/lib/\$lib.sh"
done
gates_check_environment() { return 0; }
gates_check_targets() { return 0; }
gates_check_all() { return 0; }
disks_detect() { mapfile -t DISKS < <(jq '{blockdevices: [.blockdevices[] | {name: (.name | ltrimstr("/dev/")), size, model, type}]}' '$work/lsblk.json' | parse_lsblk_json); }
partitions_detect() { mapfile -t PARTITIONS < <(parse_lsblk_partitions <'$work/lsblk.json'); }
preview_runner() { printf '(vista previa: no se ejecuta)\\n'; sleep 0.03; return 0; }
chroot_shell_real() { echo; echo "(vista previa) acá se abre arch-chroot /mnt"; return 0; }
ui_confirm_reboot() { return 1; }
OARPY_RUNNER=preview_runner
OARPY_LIVE_LOG='$work/live.log'
OARPY_TARGET_LOG='$work/target.log'
OARPY_CPUINFO='$work/cpuinfo'
oarpy_main "\$@"
EOF2
chmod +x "$work/preview.sh"

tmux new-session -d -s "$session" -x "$cols" -y "$rows" \
  -e "PATH=$PATH" -e COLORTERM=truecolor -e TERM=xterm-256color -e LANG=C.UTF-8 \
  "cd '$root' && '$work/preview.sh'; sleep 60"

# Espera (hasta 15 s) a que la pantalla muestre el texto dado: gum descarta lo que se tipea antes de
# dibujarse, asi que cada tecla se manda recien cuando su pantalla esta lista.
wait_for() {
  local text=$1 i
  for ((i = 0; i < 75; i++)); do
    tmux capture-pane -t "$session" -p | grep -qF -- "$text" && { sleep 0.3; return 0; }
    sleep 0.2
  done
  echo "no apareció «$text» en la pantalla:" >&2
  tmux capture-pane -t "$session" -p >&2
  exit 1
}
keys() { tmux send-keys -t "$session" "$@"; sleep 0.3; }
type_text() { tmux send-keys -t "$session" -l "$1"; sleep 0.3; }

shot() {
  local name=$1
  sleep 0.8
  tmux capture-pane -t "$session" -e -p >"$work/$name.txt"
  awk -f "$root/tools/ansi2html.awk" "$work/$name.txt" >"$work/$name.html"
  "$chrome" --headless --no-sandbox --disable-gpu --hide-scrollbars --force-device-scale-factor=1 \
    --window-size=$((cols * 9 + 32)),$((rows * 18 + 32)) --screenshot="$out/$name.png" "file://$work/$name.html" >/dev/null 2>&1
  echo "escrito screenshots/$name.png"
}

mkdir -p "$out"
rm -f "$out"/*.png
wait_for "¿Empezamos?"
shot 01-bienvenida
keys Enter                         # Empezar
wait_for "Idioma del sistema"
shot 02-idioma
keys Enter
wait_for "Distribución de teclado"
keys Enter
wait_for "Zona horaria"
type_text "buenos"
wait_for "Buenos_Aires"
shot 03-zona-horaria
keys Enter
wait_for "¿Dónde instalar?"
shot 04-disco-modo
keys Down Enter                    # particiones existentes
wait_for "Elegir las particiones ahora"
keys Enter
wait_for "Partición EFI"
shot 05-particion-esp
keys Enter                         # nvme0n1p1
wait_for "¿Formatearla?"
keys Enter                         # reusar sin formatear
wait_for "Partición para la raíz"
shot 06-particion-raiz
keys Enter                         # nvme0n1p2
wait_for "¿Dónde va /home?"
keys Down                          # sda1 (HDD)
shot 07-particion-home
keys Enter
wait_for "¿Formatearla?"
keys Enter                         # conservar los datos
wait_for "Cifrado de la raíz"
keys Enter
wait_for "Gestor de arranque"
keys Enter
wait_for "Nombre de usuario"
type_text "ana"
keys Enter
wait_for "Nombre del equipo"
keys Enter
wait_for "Contraseña"
type_text "secreto1"
keys Enter
wait_for "Repetir contraseña"
type_text "otra-cosa"
keys Enter                         # contraseñas distintas
wait_for "no coinciden"
shot 08-usuario-error
type_text "secreto1"
keys Enter
wait_for "Repetir contraseña"
type_text "secreto1"
keys Enter
wait_for "Arch flavor"
keys Down                          # CachyOS
shot 09-flavor
keys Enter
wait_for "Nivel de CPU"
shot 10-nivel-cpu
keys Enter
wait_for "Ver las notas"
shot 11-repositorios
keys Enter                         # Continuar
wait_for "Paquetes opcionales"
shot 12-paquetes
keys Enter
wait_for "Ver el plan completo"
shot 13-resumen
keys Enter                         # Instalar
wait_for "para confirmar"
type_text "nvme0n1p2"
shot 14-confirmar
keys Enter
wait_for "OARPY-RESULT: OK"
shot 15-instalacion
