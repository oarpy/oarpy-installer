# shellcheck shell=bash
# Puertas de seguridad del modo real. El modo real SOLO puede correr dentro del ISO live de Arch (en una
# VM descartable). La logica usa funciones probe_* que solo leen el sistema; los tests las redefinen
# con un probe falso (test/lib/fake-probe.sh).
#
# Resultado: las funciones gates_* devuelven 0 si pasan; si no, dejan GATE_NUMBER y GATE_REASON y
# devuelven 1. gate_message arma el texto "PUERTA DE SEGURIDAD n/5 FALLÓ: ...".

ISO_MARKER=/run/archiso
EFI_MARKER=/sys/firmware/efi
WIPE_ENV=OARPY_I_KNOW_THIS_WIPES
AIROOTFS=/run/archiso/airootfs
BOOTMNT=/run/archiso/bootmnt
COPYTORAM_MARKER=/run/archiso/copytoram
# Discos virtio: la unica clase de disco que se acepta sin confirmacion extra por entorno.
VIRTIO_DISK_RE='^/dev/vd[a-z]+$'

# ---- probe real (solo lectura) -----------------------------------------------------------------
# Las funciones que devuelven listas imprimen una linea por elemento y devuelven 1 si no se pudo consultar.

probe_exists() { [[ -e $1 ]]; }
probe_uid() { printf '%s' "${EUID:--1}"; }
probe_env() { local name=$1; printf '%s' "${!name:-}"; }
probe_cmdline() { local text=""; [[ -r /proc/cmdline ]] && text=$(</proc/cmdline); printf '%s' "$text"; }
probe_is_mountpoint() { mountpoint -q "$1" 2>/dev/null; }
probe_realpath() { realpath -e -- "$1" 2>/dev/null; }

_lsblk_first() {
  local out
  out=$(timeout 5 lsblk "$@" 2>/dev/null) || return 1
  out=${out%%$'\n'*}
  out=${out#"${out%%[![:space:]]*}"}
  printf '%s' "${out%"${out##*[![:space:]]}"}"
}

_lsblk_lines() {
  local out line
  out=$(timeout 5 lsblk -rnpo "$1" "$2" 2>/dev/null) || return 1
  while IFS= read -r line; do
    line=${line#"${line%%[![:space:]]*}"}
    line=${line%"${line##*[![:space:]]}"}
    [[ -n $line ]] && printf '%s\n' "$line"
  done <<<"$out"
  return 0
}

# TYPE de lsblk ("disk", "part", "rom", ...); exit 1 si no existe.
probe_block_type() {
  local value
  value=$(_lsblk_first -dno TYPE "$1") || return 1
  [[ -n $value ]] || return 1
  printf '%s' "$value"
}

# Disco entero que contiene a un dispositivo (o el mismo si ya es un disco).
_parent_disk() {
  local parent
  parent=$(_lsblk_first -dno PKNAME "$1") || parent=""
  if [[ -n $parent ]]; then printf '/dev/%s' "$parent"; else printf '%s' "$1"; fi
}

# Disco que contiene a una particion (lsblk PKNAME); exit 1 si no se puede consultar.
probe_parent_disk() {
  local parent
  parent=$(_lsblk_first -dno PKNAME "$1") || return 1
  [[ -n $parent ]] || return 1
  printf '/dev/%s' "$parent"
}

# Disco desde el que arranco el ISO segun findmnt; exit 1 si no se sabe (p. ej. con copytoram).
probe_boot_disk() {
  local source
  source=$(timeout 5 findmnt -n -o SOURCE "$BOOTMNT" 2>/dev/null) || return 1
  source=${source%%$'\n'*}
  [[ $source == /dev/* ]] || return 1
  _parent_disk "$source"
}

# Disco del ISO segun /proc/cmdline (archisosearchuuid=/archisolabel= -> blkid -> disco padre).
probe_iso_disk() {
  local cmdline token uuid="" label="" device
  cmdline=$(probe_cmdline)
  for token in $cmdline; do
    case $token in
      archisosearchuuid=*) uuid=${token#*=} ;;
      archisolabel=*) label=${token#*=} ;;
    esac
  done
  if [[ -n $uuid ]]; then device=$(timeout 5 blkid -U "$uuid" 2>/dev/null) || return 1
  elif [[ -n $label ]]; then device=$(timeout 5 blkid -L "$label" 2>/dev/null) || return 1
  else return 1; fi
  device=${device%%$'\n'*}
  [[ -n $device ]] || return 1
  probe_realpath "$(_parent_disk "$device")"
}

probe_mountpoints() { _lsblk_lines MOUNTPOINTS "$1"; }
probe_fstypes() { _lsblk_lines FSTYPE "$1"; }
probe_names() { _lsblk_lines NAME "$1"; }

# Dispositivos de swap activos (/proc/swaps).
probe_swaps() {
  local line first=1
  [[ -r /proc/swaps ]] || return 1
  while IFS= read -r line; do
    ((first)) && { first=0; continue; }
    line=${line%%[[:space:]]*}
    [[ -n $line ]] && printf '%s\n' "$line"
  done </proc/swaps
  return 0
}

# ---- logica de las puertas ---------------------------------------------------------------------

_gate_fail() { GATE_NUMBER=$1; GATE_REASON=$2; return 1; }

gate_message() { printf 'PUERTA DE SEGURIDAD %s/5 FALLÓ: %s' "$GATE_NUMBER" "$GATE_REASON"; }

_cmdline_has_param() {
  local token
  for token in $1; do [[ $token == "$2" || $token == "$2="* ]] && return 0; done
  return 1
}

# Evidencia de que corremos en un ISO live de archiso: no alcanza con que exista /run/archiso (un
# `mkdir` lo falsifica). Hace falta archisobasedir= en /proc/cmdline Y (airootfs o bootmnt montados,
# o copytoram: el ISO se copio a RAM y se desmonto, pero queda el marcador o el parametro).
is_archiso_live() {
  local cmdline
  cmdline=$(probe_cmdline)
  [[ $cmdline =~ (^|[[:space:]])archisobasedir= ]] || return 1
  probe_is_mountpoint "$AIROOTFS" && return 0
  probe_is_mountpoint "$BOOTMNT" && return 0
  probe_exists "$ISO_MARKER" && { probe_exists "$COPYTORAM_MARKER" || _cmdline_has_param "$cmdline" copytoram; }
}

# Puertas 1 a 3: dependen solo del entorno, se pueden chequear antes de conocer el disco.
gates_check_environment() {
  if ! is_archiso_live; then
    _gate_fail 1 "No se detectó el ISO live de Arch (se exige archisobasedir= en /proc/cmdline y $AIROOTFS o $BOOTMNT montados, o copytoram). oarpy-installer solo corre dentro del ISO live oficial de Arch: arrancá la máquina desde el ISO."
    return 1
  fi
  if [[ $(probe_uid) != 0 ]]; then
    _gate_fail 2 "El modo real necesita correr como root (uid 0)."
    return 1
  fi
  if ! probe_exists "$EFI_MARKER"; then
    _gate_fail 3 "El sistema no arrancó en UEFI (falta $EFI_MARKER). El plan es solo UEFI."
    return 1
  fi
  return 0
}

# Ruta canonica del disco (symlinks resueltos); si no se puede resolver devuelve la original.
resolve_disk() {
  local resolved=""
  [[ -n $1 ]] && resolved=$(probe_realpath "$1")
  printf '%s' "${resolved:-$1}"
}

# Comprobaciones comunes a un disco o una particion de destino: ruta /dev/ canonica, sin montajes, sin
# swap activo, sin iso9660 y que no sea (ni este en) el medio del ISO. Uso: _gates_device <ruta> <tipo>
# Falla CERRADO: cada comprobacion que no se puede hacer es un rechazo, no un pase.
_gates_device() {
  local requested=$1 want=$2 dev alias="" type what
  if [[ $want == disk ]]; then what="El disco"; else what="La partición"; fi
  dev=$(resolve_disk "$requested")
  # El plan interpola la ruta en comandos de shell: solo rutas /dev/ simples.
  if ! [[ $dev =~ ^/dev/[A-Za-z0-9._+-]+(/[A-Za-z0-9._+-]+)*$ ]]; then
    _gate_fail 4 "La ruta canónica de $requested ($dev) no es una ruta /dev/ válida."
    return 1
  fi
  [[ $dev != "$requested" ]] && alias=" ($requested)"
  if ! type=$(probe_block_type "$dev"); then _gate_fail 4 "$what $dev$alias no existe."; return 1; fi
  if [[ $type != "$want" ]]; then
    if [[ $want == disk ]]; then
      _gate_fail 4 "$dev$alias no es un disco entero (tipo: $type). Hay que indicar el disco, no una partición."
    else
      _gate_fail 4 "$dev$alias no es una partición (tipo: $type)."
    fi
    return 1
  fi
  local unknown="por seguridad no se instala sobre algo que no se puede verificar."
  local -a mounts swaps names fstypes used=()
  local out
  if ! out=$(probe_mountpoints "$dev"); then _gate_fail 4 "No se pudo comprobar los puntos de montaje de $dev: $unknown"; return 1; fi
  mapfile -t mounts < <([[ -n $out ]] && printf '%s\n' "$out")
  if ((${#mounts[@]})); then
    _gate_fail 4 "$dev o alguna de sus particiones está montada ($(join_by ", " "${mounts[@]}")): puede ser el medio del ISO o un sistema en uso. Desmontala o elegí otro destino."
    return 1
  fi
  if ! out=$(probe_swaps); then _gate_fail 4 "No se pudo comprobar el swap activo de $dev: $unknown"; return 1; fi
  mapfile -t swaps < <([[ -n $out ]] && printf '%s\n' "$out")
  if ! out=$(probe_names "$dev"); then _gate_fail 4 "No se pudo comprobar las particiones de $dev: $unknown"; return 1; fi
  mapfile -t names < <([[ -n $out ]] && printf '%s\n' "$out")
  local swap real
  for swap in "${swaps[@]}"; do
    real=$(probe_realpath "$swap") || real=$swap
    if contains "$swap" "${names[@]}" || contains "${real:-$swap}" "${names[@]}"; then used+=("$swap"); fi
  done
  if ((${#used[@]})); then
    _gate_fail 4 "$dev tiene swap activo ($(join_by ", " "${used[@]}")): hacé swapoff antes o elegí otro destino."
    return 1
  fi
  if ! out=$(probe_fstypes "$dev"); then _gate_fail 4 "No se pudo comprobar los sistemas de archivos de $dev: $unknown"; return 1; fi
  mapfile -t fstypes < <([[ -n $out ]] && printf '%s\n' "$out")
  if contains iso9660 "${fstypes[@]}"; then
    _gate_fail 4 "$dev contiene un sistema de archivos iso9660: es (o parece) el medio del ISO live. No se puede instalar sobre él."
    return 1
  fi
  local disk=$dev found
  if [[ $want == part ]]; then
    if ! disk=$(probe_parent_disk "$dev"); then _gate_fail 4 "No se pudo comprobar en qué disco está $dev: $unknown"; return 1; fi
  fi
  for found in "$(probe_boot_disk)" "$(probe_iso_disk)"; do
    if [[ -n $found ]] && [[ $(resolve_disk "$found") == "$disk" ]]; then
      _gate_fail 4 "$dev es (o está en) el dispositivo desde el que arrancó el ISO live: no se puede instalar sobre él."
      return 1
    fi
  done
  return 0
}

# Puerta 4 para un disco entero (modo wipe, o antes de abrir cfdisk).
gates_check_disk() {
  if [[ -z $1 ]]; then _gate_fail 4 "No hay un disco de destino."; return 1; fi
  _gates_device "$1" disk
}

# Puerta 4 para una particion (ESP, raiz o /home).
gates_check_partition() {
  if [[ -z $1 ]]; then _gate_fail 4 "Falta una partición de destino."; return 1; fi
  _gates_device "$1" part
}

# Puerta 5: lo que se va a BORRAR tiene que estar confirmado. En la TUI lo confirma el usuario
# escribiendo el nombre del destino (confirmed=1). En headless, los discos virtio (la VM de pruebas)
# pasan; cualquier otro dispositivo tiene que estar en OARPY_I_KNOW_THIS_WIPES (rutas separadas por
# espacios). Uso: gates_check_wipe_confirmed <confirmed 0/1> <dispositivo>...
gates_check_wipe_confirmed() {
  local confirmed=$1 dev disk allowed
  shift
  ((confirmed)) && return 0
  allowed=" $(probe_env "$WIPE_ENV") "
  for dev in "$@"; do
    disk=$(partition_disk "$dev")
    [[ $disk =~ $VIRTIO_DISK_RE ]] && continue
    if [[ $allowed != *" $dev "* ]]; then
      _gate_fail 5 "$dev no está en un disco virtio (/dev/vd*). Para borrarlo definí $WIPE_ENV=$dev en el entorno (varias rutas separadas por espacios)."
      return 1
    fi
  done
  return 0
}

# Puertas 4 y 5 para el destino del estado (S_*): canoniza las rutas EN el estado, controla cada
# disco o particion y lo que se borra. Uso: gates_check_targets <confirmado 0/1>
gates_check_targets() {
  local confirmed=$1 p
  if [[ $S_PARTITION_MODE == wipe ]]; then
    S_DISK=$(resolve_disk "$S_DISK")
    gates_check_disk "$S_DISK" || return 1
  else
    S_ESP=$(resolve_disk "$S_ESP")
    S_ROOT=$(resolve_disk "$S_ROOT")
    for p in "$S_ESP" "$S_ROOT"; do gates_check_partition "$p" || return 1; done
  fi
  if [[ -n $S_HOME ]]; then
    S_HOME=$(resolve_disk "$S_HOME")
    gates_check_partition "$S_HOME" || return 1
    if [[ $S_PARTITION_MODE == wipe ]]; then
      local home_disk
      home_disk=$(probe_parent_disk "$S_HOME") || { _gate_fail 4 "No se pudo comprobar en qué disco está $S_HOME."; return 1; }
      if [[ $home_disk == "$S_DISK" ]]; then
        _gate_fail 4 "La partición de /home ($S_HOME) está en el disco que se borra ($S_DISK)."
        return 1
      fi
    fi
  fi
  local problem
  problem=$(_state_validate_targets)
  if [[ -n $problem ]]; then _gate_fail 4 "$problem"; return 1; fi
  local -a targets
  mapfile -t targets < <(state_wipe_targets)
  gates_check_wipe_confirmed "$confirmed" "${targets[@]}"
}

# Las cinco puertas, en orden, para el destino del estado; se queda con la primera que falla.
# Uso: gates_check_all <confirmado 0/1>
gates_check_all() {
  gates_check_environment || return 1
  gates_check_targets "$1"
}
