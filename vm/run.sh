#!/usr/bin/env bash
# Harness de VM: instala cada flavor en una ISO live de Arch bajo QEMU y prueba el arranque.
# Uso: vm/run.sh <caso|all|matrix> | --smoke | clean        (casos: ver case_def)
# Solo toca archivos bajo vm/ (discos como imagenes, nunca discos del host). Sin sudo.
#
# La consola serie de QEMU va por dos FIFOs (-chardev pipe): se lee en segundo plano a un log y se
# escribe por un descriptor abierto. Las esperas buscan patrones en el log sin secuencias ANSI.
set -uo pipefail

VM=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$VM/.." && pwd)
CACHE="$VM/cache"
DISKS="$VM/disks"
LOGS="$VM/logs"
ISO="$CACHE/archlinux-x86_64.iso"
FLAVORS=(arch cachyos omarchy endeavouros)
MATRIX=(arch-luks arch-grub cachyos-luks-grub cachyos-v3 cachyos-v4 cachyos-v2-blocked arch-manual-home)

# Firmware UEFI: rutas de Arch (edk2-ovmf) o de Debian/Ubuntu (ovmf); se pueden forzar por entorno.
ovmf_find() {
  local code vars
  for code in /usr/share/edk2/x64/OVMF_CODE.4m.fd /usr/share/OVMF/OVMF_CODE_4M.fd; do
    [[ -f $code ]] || continue
    vars=${code/CODE/VARS}
    [[ -f $vars ]] && { OVMF_CODE=${OVMF_CODE:-$code}; OVMF_VARS=${OVMF_VARS:-$vars}; return 0; }
  done
  OVMF_CODE=${OVMF_CODE:-/usr/share/edk2/x64/OVMF_CODE.4m.fd}
  OVMF_VARS=${OVMF_VARS:-/usr/share/edk2/x64/OVMF_VARS.4m.fd}
}
ovmf_find

# Aceleracion: KVM si hay /dev/kvm; si no, TCG (emulado, mucho mas lento: los tiempos se multiplican).
if [[ -z ${OARPY_VM_ACCEL:-} ]]; then
  if [[ -w /dev/kvm ]]; then OARPY_VM_ACCEL=kvm; else OARPY_VM_ACCEL=tcg; fi
fi
SLOW=1
[[ $OARPY_VM_ACCEL == tcg ]] && SLOW=${OARPY_VM_SLOW:-6}
INSTALL_TIMEOUT=$((45 * 60 * SLOW))
BOOT_TIMEOUT=$((10 * 60 * SLOW))

log() { printf '[vm] %s\n' "$*"; }

# Opcional, para hosts que solo salen a internet por un proxy HTTP(S) local (p. ej. CI):
#   OARPY_VM_PROXY=http://10.0.2.2:<puerto>   (10.0.2.2 es el host visto desde la VM)
#   OARPY_VM_CA_FILE=<ca.pem>                  CA extra que el proxy usa para TLS (se copia a vm/cache)
# Sin estas variables la VM sale directo a internet (lo normal en tu maquina).
VM_ENV=""
if [[ -n ${OARPY_VM_PROXY:-} ]]; then
  VM_ENV="export https_proxy=$OARPY_VM_PROXY http_proxy=$OARPY_VM_PROXY HTTPS_PROXY=$OARPY_VM_PROXY HTTP_PROXY=$OARPY_VM_PROXY"
fi

# ---------- Casos de prueba ----------
# Una sola tabla: respuestas (vm/answers/<answers>.json), modelo de CPU de QEMU y expectativas.
# QEMU no trae modelos x86-64-v2/v3/v4: se usan modelos reales con exactamente esos niveles
# (Nehalem = v2, Haswell = v3, Skylake-Server = v4 sin avx512_bf16, Intel: no se confunde con znver4).
case_def() {
  C_ID=$1 C_BASE="" C_ANSWERS=$1 C_CPU=host C_LUKS=0 C_BOOTLOADER=systemd-boot C_BLOCKED=0 C_LEVEL=""
  C_REPOS="" C_MIRROR_HAS="" C_MIRROR_HAS_NOT="" C_LEVEL_REPO="" C_CURL=0 C_HOME_DISK=0 C_PREPARE=""
  case $1 in
    arch | cachyos | omarchy | endeavouros) C_BASE=$1 ;;
    curl-arch) C_BASE=arch C_ANSWERS=arch C_CURL=1 ;;
    arch-luks) C_BASE=arch C_LUKS=1 ;;
    arch-grub) C_BASE=arch C_BOOTLOADER=grub ;;
    cachyos-luks-grub) C_BASE=cachyos C_LUKS=1 C_BOOTLOADER=grub C_LEVEL=znver4 ;;
    cachyos-v3)
      C_BASE=cachyos C_CPU=Haswell C_LEVEL=v3 C_LEVEL_REPO=cachyos-v3
      C_REPOS="cachyos-v3 cachyos-core-v3 cachyos-extra-v3 cachyos core extra"
      C_MIRROR_HAS=cachyos-v3-mirrorlist C_MIRROR_HAS_NOT=cachyos-v4-mirrorlist
      ;;
    cachyos-v4)
      C_BASE=cachyos C_CPU=Skylake-Server C_LEVEL=v4 C_LEVEL_REPO=cachyos-v4
      C_REPOS="cachyos-v4 cachyos-core-v4 cachyos-extra-v4 cachyos core extra"
      C_MIRROR_HAS=cachyos-v4-mirrorlist C_MIRROR_HAS_NOT=cachyos-v3-mirrorlist
      ;;
    cachyos-v2-blocked) C_BASE=cachyos C_CPU=Nehalem C_LEVEL=v2 C_BLOCKED=1 ;;
    arch-manual-home)
      # Particiones hechas de antemano (como las tendria el usuario): ESP FAT32 y raiz en vda, y un
      # /home ext4 con datos en un segundo disco (vdb). Se reusa la ESP y se conserva /home.
      C_BASE=arch C_HOME_DISK=1
      C_PREPARE="sgdisk -Z /dev/vda && sgdisk -n1:0:+1G -t1:ef00 -n2:0:0 -t2:8304 /dev/vda && sgdisk -Z /dev/vdb && sgdisk -n1:0:0 -t1:8302 /dev/vdb && partprobe /dev/vda /dev/vdb && udevadm settle && mkfs.fat -F32 /dev/vda1 && mkfs.ext4 -q -F -L home /dev/vdb1 && mount /dev/vdb1 /mnt && mkdir -p /mnt/ana && echo conservado > /mnt/ana/keep.txt && chown -R 4242:4242 /mnt/ana && umount /mnt"
      ;;
    *) return 1 ;;
  esac
  # Sin KVM no existe -cpu host: "max" emula todo lo que TCG sabe hacer.
  [[ $OARPY_VM_ACCEL == tcg && $C_CPU == host ]] && C_CPU=max
  return 0
}
ALL_CASES=(arch cachyos omarchy endeavouros curl-arch arch-luks arch-grub cachyos-luks-grub cachyos-v3 cachyos-v4 cachyos-v2-blocked arch-manual-home)

# ---------- QEMU y consola serie ----------
QEMU_PID="" READER_PID="" SER_FD="" SER_DIR="" SER_RAW="" SER_POS=0 SECRETS=()

# shellcheck disable=SC2317  # se llama desde los traps
kill_all() {
  [[ -n $READER_PID ]] && kill "$READER_PID" 2>/dev/null
  [[ -n $QEMU_PID ]] && kill -9 "$QEMU_PID" 2>/dev/null
  return 0
}
trap 'kill_all' EXIT
trap 'kill_all; exit 130' INT TERM HUP

# Arranca QEMU con la consola serie en $SER_DIR/serial.{in,out} y el log crudo en $1.
start_qemu() {
  local logfile=$1 cpu=$2
  shift 2
  SER_DIR=$(mktemp -d "${XDG_RUNTIME_DIR:-/tmp}/oarpy-vm-XXXXXX")
  SER_RAW=$logfile.raw
  : >"$SER_RAW"
  mkfifo "$SER_DIR/serial.in" "$SER_DIR/serial.out"
  local machine="q35,accel=$OARPY_VM_ACCEL"
  qemu-system-x86_64 -machine "$machine" -cpu "$cpu" -smp 4 -m 6G \
    -drive "if=pflash,format=raw,readonly=on,file=$OVMF_CODE" \
    "$@" \
    -nic user,model=virtio-net-pci -display none \
    -chardev "pipe,id=ser0,path=$SER_DIR/serial" -serial chardev:ser0 \
    -monitor none 2>"$SER_DIR/qemu.err" &
  QEMU_PID=$!
  cat "$SER_DIR/serial.out" >>"$SER_RAW" &
  READER_PID=$!
  exec {SER_FD}>"$SER_DIR/serial.in"
  SER_POS=0
}

qemu_alive() { [[ -n $QEMU_PID ]] && kill -0 "$QEMU_PID" 2>/dev/null; }

# Termina QEMU (si sigue vivo), cierra la serie y deja el log limpio y sin secretos.
finish() {
  local logfile=$1
  [[ -n $SER_FD ]] && exec {SER_FD}>&- 2>/dev/null
  SER_FD=""
  if qemu_alive; then kill -9 "$QEMU_PID" 2>/dev/null; fi
  wait "$QEMU_PID" 2>/dev/null
  [[ -n $READER_PID ]] && { kill "$READER_PID" 2>/dev/null; wait "$READER_PID" 2>/dev/null; }
  QEMU_PID="" READER_PID=""
  if [[ -s $SER_DIR/qemu.err ]]; then log "qemu: $(tail -c 2000 "$SER_DIR/qemu.err")"; fi
  scrub "$SER_RAW"
  clean_text <"$SER_RAW" >"$logfile"
  rm -f -- "$SER_RAW"
  rm -rf -- "$SER_DIR"
}

# Reemplaza los secretos por *** (con expansion de bash: el secreto no pasa por argv).
scrub() {
  local file=$1 text secret
  ((${#SECRETS[@]})) || return 0
  text=$(<"$file")
  for secret in "${SECRETS[@]}"; do [[ -n $secret ]] && text=${text//"$secret"/***}; done
  printf '%s\n' "$text" >"$file"
}

# Quita secuencias ANSI y \r para poder buscar patrones en la salida serie.
clean_text() {
  sed -E $'s/\x1b\\[[0-9;?]*[ -\\/]*[@-~]//g; s/\x1b\\][^\x07\x1b]*(\x07|\x1b\\\\)//g; s/\x1b[()][A-Za-z0-9]//g; s/\x1bP[^\x1b]*\x1b\\\\//g; s/\x1b[78=>\\\\]//g; s/\r//g'
}

# Texto limpio desde el cursor SER_POS (bytes del texto limpio ya consumidos).
ser_fresh() { clean_text <"$SER_RAW" | tail -c +"$((SER_POS + 1))"; }
ser_clean_size() { clean_text <"$SER_RAW" | wc -c; }

ser_send() { [[ -n $SER_FD ]] && { printf '%s' "$1" >&"$SER_FD"; } 2>/dev/null; }

# Con FOLLOW=1, las esperas muestran las lineas OARPY-STEP/RESULT nuevas (progreso del instalador).
FOLLOW=0 FOLLOW_SHOWN=0
_follow_print() {
  local -a lines
  mapfile -t lines < <(grep -E 'OARPY-(STEP|RESULT)' <<<"$1" | grep -vE 'echo |/oarpy/oarpy')
  while ((FOLLOW_SHOWN < ${#lines[@]})); do
    printf '  %s\n' "${lines[FOLLOW_SHOWN]}"
    FOLLOW_SHOWN=$((FOLLOW_SHOWN + 1))
  done
}

# Espera a que una linea del texto nuevo cumpla el regex (grep -E). Avanza el cursor hasta el final.
# (El texto se guarda en una variable antes del grep: con pipefail, un grep -q que corta la tuberia
# haria fallar el pipeline por SIGPIPE aunque haya encontrado el patron.)
ser_wait_for() {
  local re=$1 timeout=$2 what=${3:-$1} start=$SECONDS fresh
  while ((SECONDS - start < timeout)); do
    fresh=$(ser_fresh)
    ((FOLLOW)) && _follow_print "$fresh"
    if grep -qE -- "$re" <<<"$fresh"; then SER_POS=$(ser_clean_size); return 0; fi
    qemu_alive || { log "QEMU terminó esperando $what"; return 1; }
    sleep 1
  done
  log "timeout (${timeout}s) esperando $what"
  return 1
}

# true si la ultima linea (sin terminar) del texto limpio cumple el regex: un prompt que espera.
ser_tail_matches() {
  local text
  text=$(clean_text <"$SER_RAW" | tail -c 400)
  text=${text##*$'\n'}
  grep -qE -- "$1" <<<"$text"
}

# Ejecuta un comando en la shell de la VM y deja RUN_OUT y RUN_CODE (sentinelas unicas).
RUN_N=0
ser_run() {
  local cmd=$1 timeout=${2:-120} id
  RUN_N=$((RUN_N + 1))
  id="$(date +%s)x$RUN_N"
  ser_send "echo __B_${id}__; $cmd; echo __DONE_${id}_\$?__"$'\n'
  if ! ser_wait_for "^__DONE_${id}_[0-9]+__" "$timeout" "fin de \"${cmd:0:60}\""; then
    RUN_OUT="" RUN_CODE=255
    return 1
  fi
  local text
  text=$(clean_text <"$SER_RAW")
  RUN_OUT=$(printf '%s\n' "$text" | awk -v b="__B_${id}__" -v d="^__DONE_${id}_" '
    $0 == b { on = 1; next } $0 ~ d { exit } on { print }')
  RUN_CODE=$(printf '%s\n' "$text" | grep -oE "^__DONE_${id}_[0-9]+__" | tail -1 | grep -oE '[0-9]+__$' | tr -d _)
  RUN_CODE=${RUN_CODE:-255}
  return 0
}

# ---------- Utilidades ----------
must_have() {
  local f
  for f in "$ISO" "$OVMF_CODE" "$OVMF_VARS"; do
    [[ -f $f ]] || { log "falta $f (corre vm/fetch-iso.sh o instala OVMF)"; return 1; }
  done
  for f in qemu-system-x86_64 bsdtar mkfifo sed awk; do
    command -v "$f" >/dev/null 2>&1 || { log "falta $f"; return 1; }
  done
}

iso_uuid() {
  # El UUID del ISO se saca de sus propias entradas de arranque (nada hardcodeado).
  bsdtar -xOf "$ISO" loader/entries/01-archiso-linux.conf | grep -oE 'archisosearchuuid=[^ ]+' | head -1 | cut -d= -f2
}

extract_kernel() {
  local stamp="$CACHE/.kernel-from" key f
  key=$(stat -c %s-%Y "$ISO")
  if [[ -f $CACHE/vmlinuz-linux && -f $CACHE/initramfs-linux.img && $(cat "$stamp" 2>/dev/null) == "$key" ]]; then return 0; fi
  for f in vmlinuz-linux initramfs-linux.img; do
    if ! bsdtar -xOf "$ISO" "arch/boot/x86_64/$f" >"$CACHE/$f" || [[ ! -s $CACHE/$f ]]; then
      log "no pude extraer $f del ISO"
      return 1
    fi
  done
  printf '%s' "$key" >"$stamp"
}

# Disco nuevo (30G por defecto): qcow2 si hay qemu-img; si no, raw esparcido. Deja DISK_SPEC.
make_disk() {
  local name=$1 size=${2:-30G}
  mkdir -p "$DISKS"
  rm -f "$DISKS/$name.qcow2" "$DISKS/$name.img"
  if command -v qemu-img >/dev/null 2>&1; then
    qemu-img create -q -f qcow2 "$DISKS/$name.qcow2" "$size" || return 1
    DISK_SPEC="file=$DISKS/$name.qcow2,if=virtio,format=qcow2"
  else
    truncate -s "$size" "$DISKS/$name.img" || return 1
    DISK_SPEC="file=$DISKS/$name.img,if=virtio,format=raw"
  fi
}

# Discos de un caso como argumentos de QEMU (vda y, si el caso lo pide, vdb para /home).
disk_args() {
  local id=$1 f
  DISK_ARGS=()
  for f in "$id" "$id-home"; do
    [[ $f == "$id-home" ]] && ((!C_HOME_DISK)) && continue
    if [[ -f $DISKS/$f.qcow2 ]]; then DISK_ARGS+=(-drive "file=$DISKS/$f.qcow2,if=virtio,format=qcow2")
    else DISK_ARGS+=(-drive "file=$DISKS/$f.img,if=virtio,format=raw"); fi
  done
}

fresh_vars() { cp "$OVMF_VARS" "$DISKS/$1.VARS.fd"; }

boot_live() {
  local name=$1 logfile=$2 cpu=$3 uuid
  extract_kernel || return 1
  uuid=$(iso_uuid)
  [[ -n $uuid ]] || { log "no encontré archisosearchuuid en loader/entries del ISO"; return 1; }
  start_qemu "$logfile" "$cpu" \
    -drive "if=pflash,format=raw,file=$DISKS/$name.VARS.fd" \
    -cdrom "$ISO" \
    "${DISK_ARGS[@]}" \
    -kernel "$CACHE/vmlinuz-linux" -initrd "$CACHE/initramfs-linux.img" \
    -append "archisobasedir=arch archisosearchuuid=$uuid console=ttyS0,115200 cow_spacesize=4G" \
    -virtfs "local,path=$ROOT,mount_tag=oarpy,security_model=none,readonly=on"
}

power_off() {
  local start=$SECONDS
  ser_send $'poweroff\n'
  while qemu_alive && ((SECONDS - start < 120 * SLOW)); do sleep 2; done
  qemu_alive && log "poweroff no terminó, matando QEMU"
  return 0
}

# Espera el autologin root del live ISO en ttyS0 (si pide login, entra como root sin password).
live_login() {
  local start=$SECONDS sent_root=0
  while ((SECONDS - start < BOOT_TIMEOUT)); do
    qemu_alive || { log "QEMU salió durante el arranque"; return 1; }
    if ser_tail_matches 'root@archiso.*[#%] ?$'; then break; fi
    if ser_tail_matches 'archiso login: ?$'; then
      ((SECONDS - sent_root > 5)) && { sent_root=$SECONDS; ser_send $'root\n'; }
    elif ! ser_tail_matches 'login: ?$'; then
      ser_send $'\n'
    fi
    sleep 2
  done
  ser_tail_matches 'root@archiso.*[#%] ?$' || { log "timeout esperando la shell root del live ISO"; return 1; }
  SER_POS=$(ser_clean_size)
  # zsh (autocorreccion, redibujado de linea) ensucia la serie: se pasa a bash plano y sin eco.
  ser_send $'unsetopt correct 2>/dev/null; exec env PS1= bash --noediting --norc --noprofile\n'
  sleep 2
  ser_send $'stty -echo -onlcr; export TERM=dumb PAGER=cat\n'
  sleep 1
  ser_run true 60
}

live_setup() {
  local label cmd timeout
  while IFS='|' read -r label timeout cmd; do
    log "$label"
    ser_run "$cmd" "$timeout" || return 1
    if [[ $RUN_CODE != 0 ]]; then
      log "$label falló (código $RUN_CODE):"
      printf '%s\n' "$RUN_OUT" | tail -15
      return 1
    fi
  done <<EOF
montando 9p /oarpy|$((60 * SLOW))|mkdir -p /oarpy && mount -t 9p -o trans=virtio,version=9p2000.L oarpy /oarpy && ls /oarpy/oarpy
proxy y CA opcionales|60|${VM_ENV:-true}; if [ -f /oarpy/vm/cache/extra-ca.crt ]; then trust anchor --store /oarpy/vm/cache/extra-ca.crt; fi
esperando red|$((330 * SLOW))|timeout $((300 * SLOW)) sh -c 'until curl -fsI -o /dev/null https://geo.mirror.pkgbuild.com/; do sleep 2; done'
esperando pacman-init (keyring)|$((330 * SLOW))|timeout $((300 * SLOW)) sh -c 'until systemctl is-active --quiet pacman-init.service; do sleep 2; done'
EOF
}

# ---------- Smoke ----------
smoke() {
  local logfile="$LOGS/smoke.log" ok=1 name cmd
  mkdir -p "$LOGS"
  SECRETS=()
  if ! make_disk smoke || ! fresh_vars smoke; then return 1; fi
  C_HOME_DISK=0
  disk_args smoke
  log "smoke: arrancando ISO live ($OARPY_VM_ACCEL)"
  if boot_live smoke "$logfile" "$([[ $OARPY_VM_ACCEL == kvm ]] && echo host || echo max)" && live_login && live_setup; then
    log "login root OK"
    while IFS='|' read -r name cmd; do
      if ser_run "$cmd" 60 && [[ $RUN_CODE == 0 ]]; then echo "  PASS  $name"; else echo "  FAIL  $name"; ok=0; fi
    done <<'EOF'
/run/archiso existe|test -d /run/archiso
/sys/firmware/efi existe (UEFI)|test -d /sys/firmware/efi
uid 0|test $(id -u) -eq 0
lsblk muestra vda|lsblk -dn -o NAME | grep -qx vda
/oarpy montado (oarpy)|test -x /oarpy/oarpy
red (curl mirror)|curl -fsI -o /dev/null https://geo.mirror.pkgbuild.com/
bash >= 5 y jq en el live|test ${BASH_VERSINFO[0]} -ge 5 && jq --version
efivars legibles|ls /sys/firmware/efi/efivars | head -1 | grep -q .
EOF
    power_off
  else
    ok=0
  fi
  finish "$logfile"
  log "smoke: $( ((ok)) && echo PASS || echo FAIL) (log: $logfile)"
  ((ok))
}

# ---------- Caso ----------
CHECKS=()
record() {
  local name=$1 ok=$2 detail=${3:0:200}
  CHECKS+=("$ok|$name|$detail")
  printf '  %s  %s  %s\n' "$( ((ok)) && echo PASS || echo FAIL)" "$name" "$detail"
}

answer() { jq -r "$1" "$VM/answers/$C_ANSWERS.json"; }

# Salida del ultimo ser_run en una sola linea, con los espacios colapsados.
squash_out() {
  local -a words
  read -r -a words <<<"${RUN_OUT//$'\n'/ }"
  printf '%s' "${words[*]}"
}

# Nivel de CPU segun el instalador (lib/detect.sh) y segun ld.so (metodo oficial de CachyOS).
capture_cpu() {
  ser_run "grep -m1 '^model name' /proc/cpuinfo | cut -d: -f2; grep -m1 '^vendor_id' /proc/cpuinfo | cut -d: -f2; grep -m1 '^cpu family' /proc/cpuinfo | cut -d: -f2" 60
  INFO_CPU=$(squash_out)
  ser_run "bash -c 'source /oarpy/lib/detect.sh; cpu_detect; echo \$CPU_LEVEL'" 60
  INFO_DETECTED=$(squash_out)
  ser_run "/lib/ld-linux-x86-64.so.2 --help | grep -E 'x86-64-v[234] \\(supported' | awk '{print \$1}'" 60
  INFO_LDSO=$(squash_out)
  ser_run "grep -m1 '^flags' /proc/cpuinfo | grep -qw avx512_bf16 && echo si || echo no" 60
  INFO_BF16=$(squash_out)
  echo "  CPU live: $INFO_CPU | detectado=$INFO_DETECTED | ld.so=$INFO_LDSO | avx512_bf16=$INFO_BF16"
}

install_case() {
  local id=$1 logfile=$2 answers_path cmd res
  INSTALL_NOTE="OK" INFO_CPU="" INFO_DETECTED="" INFO_LDSO="" INFO_BF16=""
  if ! make_disk "$id" || ! fresh_vars "$id"; then INSTALL_NOTE="no se pudo crear el disco"; return 1; fi
  if ((C_HOME_DISK)) && ! make_disk "$id-home" 10G; then INSTALL_NOTE="no se pudo crear el disco de /home"; return 1; fi
  disk_args "$id"
  log "$id: arrancando ISO live (cpu $C_CPU, $OARPY_VM_ACCEL)"
  if ! boot_live "$id" "$logfile" "$C_CPU" || ! live_login || ! live_setup; then
    INSTALL_NOTE="no arrancó el live o falló la preparación"
    finish "$logfile"
    return 1
  fi
  ((C_CURL)) || capture_cpu
  if [[ -n $C_PREPARE ]]; then
    log "$id: preparando particiones de antemano"
    ser_run "$C_PREPARE" $((300 * SLOW))
    if [[ $RUN_CODE != 0 ]]; then
      INSTALL_NOTE="falló la preparación de particiones: $(tail -n 3 <<<"$RUN_OUT" | tr '\n' '|')"
      finish "$logfile"
      return 1
    fi
  fi
  log "$id: ejecutando instalador (timeout $((INSTALL_TIMEOUT / 60)) min)"
  answers_path="/oarpy/vm/answers/$C_ANSWERS.json"
  # curl-arch: install.sh por pipe (como `curl | bash`), sin OARPY_SRC: baja el codigo publicado.
  if ((C_CURL)); then
    cmd="cat /oarpy/install.sh | OARPY_REF=${OARPY_REF:-main} bash -s -- --real --headless --answers $answers_path"
  else
    cmd="/oarpy/oarpy --real --headless --answers $answers_path"
  fi
  FOLLOW=1 FOLLOW_SHOWN=0
  ser_run "$cmd" "$INSTALL_TIMEOUT"
  FOLLOW=0
  if ((C_BLOCKED)); then
    record "instalador sale con codigo != 0" "$([[ $RUN_CODE != 0 ]] && echo 1 || echo 0)" "codigo $RUN_CODE"
    record "mensaje 'Tu CPU no soporta x86-64-v3'" "$(grep -q 'Tu CPU no soporta x86-64-v3' <<<"$RUN_OUT" && echo 1 || echo 0)" "$(tail -3 <<<"$RUN_OUT" | tr '\n' '|')"
    record "no se ejecuto ningun paso (sin OARPY-STEP)" "$(grep -q 'OARPY-STEP' <<<"$RUN_OUT" && echo 0 || echo 1)" ""
    ser_run "wipefs -n /dev/vda; echo ---; lsblk -rno NAME,TYPE /dev/vda" 60
    local wipe parts
    wipe=$(sed -n '1,/^---$/p' <<<"$RUN_OUT" | sed '$d')
    parts=$(sed -n '/^---$/,$p' <<<"$RUN_OUT" | sed '1d')
    record "disco intacto: wipefs -n vacio" "$([[ -z ${wipe//[[:space:]]/} ]] && echo 1 || echo 0)" "${wipe:-(sin firmas)}"
    record "disco intacto: lsblk sin particiones" "$([[ $(grep -c . <<<"$parts") == 1 ]] && echo 1 || echo 0)" "$(tr '\n' '|' <<<"$parts")"
    power_off
    finish "$logfile"
    local c
    for c in "${CHECKS[@]}"; do [[ ${c%%|*} == 1 ]] || { INSTALL_NOTE="el bloqueo no se comportó como se esperaba"; return 1; }; done
    return 0
  fi
  res=$(grep -oE 'OARPY-RESULT: (OK|FAIL.*)' <<<"$RUN_OUT" | tail -1)
  if [[ $RUN_CODE != 0 || $res != "OARPY-RESULT: OK" ]]; then
    INSTALL_NOTE=${res:-"exit $RUN_CODE, sin OARPY-RESULT"}
    finish "$logfile"
    return 1
  fi
  log "$id: instalación OK, apagando"
  power_off
  finish "$logfile"
  return 0
}

boot_test() {
  local id=$1 logfile=$2 user pw hostname disk fmt start sent_pass=0 saw_prompt=0 sent_grub=0 fresh
  user=$(answer .username) pw=$(answer .password) hostname=$(answer .hostname)
  SECRETS=("$pw")
  disk_args "$id"
  log "$id: arrancando sistema instalado"
  start_qemu "$logfile" "$C_CPU" -drive "if=pflash,format=raw,file=$DISKS/$id.VARS.fd" "${DISK_ARGS[@]}" \
    -virtfs "local,path=$ROOT,mount_tag=oarpy,security_model=none,readonly=on"
  start=$SECONDS
  # Espera el login; en el camino atiende el prompt LUKS (serie) y un menu de GRUB que espere una tecla.
  while :; do
    qemu_alive || { record "boot/login" 0 "QEMU salió durante el arranque"; finish "$logfile"; return; }
    fresh=$(ser_fresh)
    if ser_tail_matches 'login: ?$'; then break; fi
    if ((C_LUKS)) && ser_tail_matches '(Enter passphrase for|Please enter passphrase|password is required to access).*:? ?$'; then
      saw_prompt=1
      if ((sent_pass >= 2)); then record "boot/login" 0 "el prompt de passphrase LUKS volvió a aparecer: passphrase rechazada"; finish "$logfile"; return; fi
      SER_POS=$(ser_clean_size)
      log "$id: prompt LUKS detectado, enviando passphrase (redactada)"
      ser_send "$pw"$'\n'
      sent_pass=$((sent_pass + 1))
    elif ((!sent_grub)) && grep -qE 'GNU GRUB +version' <<<"$fresh" && grep -qE '(Use the|highlighted entry|will be executed automatically)' <<<"$fresh"; then
      sent_grub=1
      log "$id: menú de GRUB visible en serie, enviando Enter"
      ser_send $'\n'
    fi
    if ((SECONDS - start > BOOT_TIMEOUT)); then
      if ((C_LUKS && !saw_prompt)); then record "boot/login" 0 "timeout: nunca apareció el prompt de passphrase LUKS"
      else record "boot/login" 0 "timeout esperando el prompt de login"; fi
      finish "$logfile"
      return
    fi
    sleep 1
  done
  ser_send "$user"$'\n'
  ser_wait_for '[Pp]assword: ?$|[Cc]ontrase.a: ?$' $((30 * SLOW)) "prompt password" || { record "boot/login" 0 "sin prompt de password"; finish "$logfile"; return; }
  ser_send "$pw"$'\n'
  ser_wait_for '[$#] ?$' $((60 * SLOW)) "shell del usuario" || { record "boot/login" 0 "sin shell del usuario"; finish "$logfile"; return; }
  ser_send $'exec env PS1= bash --noediting --norc --noprofile\n'
  sleep 2
  ser_send $'stty -echo -onlcr; export TERM=dumb PAGER=cat LC_ALL=C\n'
  sleep 1
  ser_run true 60
  if [[ -n $VM_ENV ]]; then
    ser_run "$VM_ENV" 30
    ser_run "echo '$pw' | sudo -S -p '' sh -c 'mkdir -p /oarpy && mount -t 9p -o trans=virtio,version=9p2000.L oarpy /oarpy; if [ -f /oarpy/vm/cache/extra-ca.crt ]; then trust anchor --store /oarpy/vm/cache/extra-ca.crt; fi' 2>/dev/null; true" 60
  fi
  log "$id: login como $user OK"
  local sudo="echo '$pw' | sudo -S -p ''" cachy=0
  [[ $C_BASE == cachyos ]] && cachy=1
  check() {
    local name=$1 cmd=$2 test=$3 timeout=${4:-90} ok=0
    ser_run "$cmd" $((timeout * SLOW)) || true
    if eval "$test"; then ok=1; fi
    record "$name" "$ok" "$(tail -n 6 <<<"$RUN_OUT" | tr '\n' '|')"
  }
  if ((cachy)); then check kernel "uname -r" '[[ $RUN_OUT == *cachyos* ]]'
  else check kernel "uname -r" '[[ $RUN_OUT == *arch* && $RUN_OUT != *cachyos* ]]'; fi
  check hostname "cat /etc/hostname" '[[ $RUN_OUT == "$hostname" ]]'
  check "system running" "systemctl is-system-running; systemctl --failed --no-legend --plain | cut -d' ' -f1" '[[ $RUN_OUT =~ ^(running|degraded) ]]'
  check "chroot command" "$sudo test -f /root/oarpy-chroot-ok" '[[ $RUN_CODE == 0 ]]'
  check "pacman repos" "pacman-conf --repo-list | tr '\\n' ' '" \
    '[[ $RUN_CODE == 0 && " $RUN_OUT " == *" core "* && " $RUN_OUT " == *" extra "* ]] && { ((!cachy)) || [[ $RUN_OUT == *cachyos* ]]; } && { [[ -z $C_REPOS ]] || [[ $(squash_out) == "$C_REPOS" ]]; }'
  if [[ -n $C_MIRROR_HAS ]]; then
    check "mirrorlist $C_MIRROR_HAS" "grep -rh '^Include' /etc/pacman.conf /etc/pacman.d/*.conf | sort -u | tr '\\n' ' '" \
      '[[ $RUN_OUT == *"$C_MIRROR_HAS"* ]] && { [[ -z $C_MIRROR_HAS_NOT ]] || [[ $RUN_OUT != *"$C_MIRROR_HAS_NOT"* ]]; }'
  fi
  check "pacman -Sy" "$sudo ${VM_ENV:+env https_proxy=$OARPY_VM_PROXY} pacman -Sy" '[[ $RUN_CODE == 0 ]]' 300
  if [[ -n $C_LEVEL_REPO ]]; then
    check "pacman -Si desde [$C_LEVEL_REPO]" "p=\$(pacman -Sl $C_LEVEL_REPO | awk 'NR==1{print \$2}'); echo \"pkg=\$p\"; pacman -Si $C_LEVEL_REPO/\$p | grep -E '^(Repository|Name|Version)' | tr '\\n' ' '" \
      '[[ $RUN_CODE == 0 && $RUN_OUT =~ pkg=[^[:space:]]+ && $RUN_OUT =~ Repository[[:space:]]*:[[:space:]]*$C_LEVEL_REPO ]]'
  fi
  check "red: ruta por defecto" "ip route | grep -m1 '^default'" '[[ $RUN_CODE == 0 ]]'
  if [[ -n $VM_ENV ]]; then
    check "red: https a archlinux.org (por el proxy)" "curl -fsI -o /dev/null -w '%{http_code}' https://archlinux.org/" '[[ $RUN_CODE == 0 ]]' 60
  else
    check "red: ping archlinux.org" "ping -c1 -W5 archlinux.org | tail -2" '[[ $RUN_CODE == 0 ]]' 60
  fi
  check "NetworkManager activo" "systemctl is-active NetworkManager" '[[ $RUN_OUT == active ]]'
  check "findmnt /boot" "findmnt -n /boot" '[[ $RUN_CODE == 0 ]]'
  check "kernel cmdline: console=ttyS0" "cat /proc/cmdline" '[[ $RUN_OUT == *console=ttyS0* ]]'
  if ((C_LUKS)); then
    check "LUKS: vda2 es crypto_LUKS" "lsblk -rno NAME,TYPE,FSTYPE" 'grep -qx "vda2 part crypto_LUKS" <<<"$RUN_OUT"'
    check "LUKS: / en /dev/mapper/cryptroot" "findmnt -no SOURCE /" '[[ $RUN_OUT == /dev/mapper/cryptroot ]]'
  fi
  if ((C_HOME_DISK)); then
    check "/home montado desde /dev/vdb1" "findmnt -no SOURCE /home" '[[ $RUN_OUT == /dev/vdb1 ]]'
    check "/home conservado (archivo previo intacto)" "cat /home/ana/keep.txt" '[[ $RUN_OUT == conservado ]]'
    check "/home/ana es del usuario" "stat -c %U /home/ana /home/ana/keep.txt | sort -u" '[[ $RUN_OUT == ana ]]'
    check "fstab con /home" "grep -E '[[:space:]]/home[[:space:]]' /etc/fstab" '[[ $RUN_CODE == 0 ]]'
  fi
  if [[ $C_BOOTLOADER == grub ]]; then
    check "GRUB: /boot/grub/grub.cfg" "$sudo test -s /boot/grub/grub.cfg" '[[ $RUN_CODE == 0 ]]'
    check "GRUB: /boot/EFI/BOOT/BOOTX64.EFI (fallback)" "$sudo test -f /boot/EFI/BOOT/BOOTX64.EFI" '[[ $RUN_CODE == 0 ]]'
  fi
  ser_send "sudo -k; sudo -S -p '' poweroff <<< '$pw'"$'\n'
  local wait_start=$SECONDS
  while qemu_alive && ((SECONDS - wait_start < 120 * SLOW)); do sleep 2; done
  finish "$logfile"
}

mmss() { printf '%dm%02ds' $(($1 / 60)) $(($1 % 60)); }

# Corre un caso y agrega su fila al resumen.
SUMMARY=()
run_case() {
  local id=$1 t0=$SECONDS ilog blog install ok_all=1 c ok passed=0 total=0 kernel="-"
  case_def "$id"
  mkdir -p "$LOGS"
  ilog="$LOGS/$id-install.log" blog="$LOGS/$id-boot.log"
  : >"$ilog"; : >"$blog"
  CHECKS=()
  SECRETS=("$(answer .password)")
  if install_case "$id" "$ilog"; then
    install=PASS
    ((C_BLOCKED)) || boot_test "$id" "$blog"
  else
    install="FAIL ($INSTALL_NOTE)"
  fi
  if [[ -n $C_LEVEL && -n $INFO_DETECTED ]]; then
    record "nivel de CPU detectado = $C_LEVEL" "$([[ $INFO_DETECTED == "$C_LEVEL" ]] && echo 1 || echo 0)" \
      "detectado=$INFO_DETECTED ld.so=[$INFO_LDSO] bf16=$INFO_BF16 cpu=$INFO_CPU"
  fi
  for c in "${CHECKS[@]}"; do
    total=$((total + 1))
    ok=${c%%|*}
    if [[ $ok == 1 ]]; then passed=$((passed + 1)); else ok_all=0; fi
    [[ $c == 1\|kernel\|* || $c == 0\|kernel\|* ]] && kernel=${c#*|kernel|} kernel=${kernel%%|*}
  done
  [[ $install == PASS && $total -gt 0 ]] || ok_all=0
  SUMMARY+=("$id|$install|$passed/$total|$( ((ok_all)) && echo 1 || echo 0)|${INFO_DETECTED:-?}|$kernel|$(mmss $((SECONDS - t0)))")
  {
    echo "== $id: install $install ($(mmss $((SECONDS - t0))))"
    [[ -n $INFO_CPU ]] && echo "   cpu: $INFO_CPU | detectado=$INFO_DETECTED | ld.so=[$INFO_LDSO] | avx512_bf16=$INFO_BF16"
    for c in "${CHECKS[@]}"; do
      ok=${c%%|*} c=${c#*|}
      echo "   $([[ $ok == 1 ]] && echo PASS || echo FAIL)  ${c%%|*}  [${c#*|}]"
    done
  } >>"$SUMMARY_DETAIL"
}

print_summary() {
  local file=$1 table=$2 row all=1 id install checks ok level kernel dur
  for row in "${SUMMARY[@]}"; do IFS='|' read -r _ _ _ ok _ <<<"$row"; [[ $ok == 1 ]] || all=0; done
  {
    if ((table)); then
      printf '%-20s %-8s %-8s %-8s %-18s %s\n' caso install checks nivel "uname -r" duracion
      for row in "${SUMMARY[@]}"; do
        IFS='|' read -r id install checks ok level kernel dur <<<"$row"
        printf '%-20s %-8s %-8s %-8s %-18s %s\n' "$id" "${install%% *}" "$checks$([[ $ok == 1 ]] || echo " FAIL")" "$level" "$kernel" "$dur"
      done
      echo
    fi
    cat "$SUMMARY_DETAIL"
    echo
    echo "RESULTADO: $( ((all)) && echo OK || echo FAIL)"
  } | tee "$LOGS/$file"
  ((all))
}

# ---------- main ----------
arg=${1:-}
if [[ $arg == clean ]]; then
  rm -f -- "$DISKS"/*
  log "discos borrados"
  exit 0
fi
valid=0
case $arg in --smoke | all | matrix) valid=1 ;; *) case_def "$arg" 2>/dev/null && valid=1 ;; esac
if ((!valid)); then
  echo "uso: vm/run.sh <$(IFS='|'; echo "${ALL_CASES[*]}")|all|matrix> | --smoke | clean" >&2
  exit 2
fi
must_have || exit 2
rm -f "$CACHE/extra-ca.crt"
if [[ -n ${OARPY_VM_CA_FILE:-} ]]; then cp "$OARPY_VM_CA_FILE" "$CACHE/extra-ca.crt" || exit 2; fi
[[ $OARPY_VM_ACCEL == tcg ]] && log "sin /dev/kvm: QEMU emulado (TCG), tiempos x$SLOW"
if [[ $arg == --smoke ]]; then smoke; exit; fi
case $arg in
  all) ids=("${FLAVORS[@]}") ;;
  matrix) ids=("${MATRIX[@]}") ;;
  *) ids=("$arg") ;;
esac
mkdir -p "$LOGS"
SUMMARY_DETAIL=$(mktemp)
for id in "${ids[@]}"; do run_case "$id"; done
if [[ $arg == matrix ]]; then print_summary matrix-summary.txt 1; else print_summary summary.txt 0; fi
rc=$?
rm -f -- "$SUMMARY_DETAIL"
exit "$rc"
