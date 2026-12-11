# shellcheck shell=bash
# Helpers de los tests: carga las librerias del instalador, asserts y un probe falso de las puertas
# (por defecto: un ISO live valido, root, UEFI, y discos virtio /dev/vda y /dev/vdb sin montar).

for _lib in common flavors detect state packages plan describe answers gates execute cli logo; do
  # shellcheck source=/dev/null
  source "$OARPY_ROOT/lib/$_lib.sh"
done
unset _lib

TEST_PASSWORD="claveSuperSecreta99"

fail() { printf 'assert: %s\n' "$*" >&2; exit 1; }
skip() { echo "$*"; exit 77; }
assert_eq() { [[ $1 == "$2" ]] || fail "${3:-} esperado «$2», obtenido «$1»"; }
assert_ne() { [[ $1 != "$2" ]] || fail "${3:-} no debia ser «$2»"; }
assert_match() { [[ $1 =~ $2 ]] || fail "${3:-} «$1» no cumple /$2/"; }
assert_no_match() { [[ ! $1 =~ $2 ]] || fail "${3:-} «$1» no debia cumplir /$2/"; }
assert_contains() { [[ $1 == *"$2"* ]] || fail "${3:-} no contiene «$2»: $1"; }
assert_not_contains() { [[ $1 != *"$2"* ]] || fail "${3:-} no debia contener «$2»: $1"; }

# Estado base: AMD v3, usuario ana, disco /dev/vda en modo wipe, flavor dado (arch por defecto).
state_for() {
  local flavor=${1:-arch} vendor=${2-AuthenticAMD} level=${3:-v3}
  state_init "$level" "$vendor" 1 /dev/vda
  S_USERNAME=ana S_PASSWORD=$TEST_PASSWORD S_PASSWORD_CONFIRM=$TEST_PASSWORD S_FLAVOR=$flavor
  flavor_load "$flavor" || fail "no carga el flavor $flavor"
}

# Indice del primer paso cuyo comando cumple el regex (-1 si no hay).
plan_index() {
  local re=$1 i
  for i in "${!PLAN_CMD[@]}"; do [[ ${PLAN_CMD[$i]} =~ $re ]] && { echo "$i"; return; }; done
  echo -1
}
# Indice del primer paso cuya descripcion cumple el regex.
plan_index_desc() {
  local re=$1 i
  for i in "${!PLAN_DESC[@]}"; do [[ ${PLAN_DESC[$i]} =~ $re ]] && { echo "$i"; return; }; done
  echo -1
}
plan_cmd() { local i; i=$(plan_index "$1"); ((i >= 0)) || fail "no hay paso /$1/"; printf '%s' "${PLAN_CMD[$i]}"; }

# ---- probe falso de las puertas ----------------------------------------------------------------
FAKE_PATHS=" /run/archiso /run/archiso/airootfs /sys/firmware/efi "
FAKE_UID=0
FAKE_CMDLINE="BOOT_IMAGE=/arch/boot/x86_64/vmlinuz-linux archisobasedir=arch archisosearchuuid=2026-01-01-00-00-00-00 copytoram"
declare -A FAKE_TYPES=([/dev/vda]=disk [/dev/vda1]=part [/dev/vda2]=part [/dev/vdb]=disk [/dev/vdb1]=part
  [/dev/sda]=disk [/dev/sda1]=part [/dev/nvme0n1]=disk [/dev/nvme0n1p1]=part [/dev/nvme0n1p2]=part [/dev/sr0]=rom)
declare -A FAKE_REALPATH=()
declare -A FAKE_ENV=()
declare -A FAKE_MOUNTS=() FAKE_FSTYPES=()
FAKE_BOOT_DISK=/dev/sr0
FAKE_ISO_DISK=/dev/sr0
FAKE_SWAPS=""
FAKE_FAIL=" " # consultas que "no se pudieron hacer": mountpoints fstypes names swaps parent

probe_exists() { [[ $FAKE_PATHS == *" $1 "* ]]; }
probe_uid() { printf '%s' "$FAKE_UID"; }
probe_env() { printf '%s' "${FAKE_ENV[$1]:-}"; }
probe_cmdline() { printf '%s' "$FAKE_CMDLINE"; }
probe_is_mountpoint() { [[ $FAKE_PATHS == *" $1 "* && $1 == /run/archiso/* ]]; }
probe_realpath() { printf '%s' "${FAKE_REALPATH[$1]:-$1}"; }
probe_block_type() { [[ -n ${FAKE_TYPES[$1]:-} ]] || return 1; printf '%s' "${FAKE_TYPES[$1]}"; }
probe_boot_disk() { [[ -n $FAKE_BOOT_DISK ]] || return 1; printf '%s' "$FAKE_BOOT_DISK"; }
probe_iso_disk() { [[ -n $FAKE_ISO_DISK ]] || return 1; printf '%s' "$FAKE_ISO_DISK"; }
probe_parent_disk() { [[ $FAKE_FAIL != *" parent "* ]] || return 1; partition_disk "$1"; }
probe_mountpoints() { [[ $FAKE_FAIL != *" mountpoints "* ]] || return 1; [[ -n ${FAKE_MOUNTS[$1]:-} ]] && printf '%s\n' "${FAKE_MOUNTS[$1]}"; return 0; }
probe_fstypes() { [[ $FAKE_FAIL != *" fstypes "* ]] || return 1; printf '%s\n' "${FAKE_FSTYPES[$1]:-vfat}"; }
probe_names() { [[ $FAKE_FAIL != *" names "* ]] || return 1; printf '%s\n' "$1" "${1}1" "${1}2"; }
probe_swaps() { [[ $FAKE_FAIL != *" swaps "* ]] || return 1; local -a s; read -r -a s <<<"$FAKE_SWAPS"; ((${#s[@]})) && printf '%s\n' "${s[@]}"; return 0; }

# ---- runner falso del ejecutor -------------------------------------------------------------------
# Registra cada comando (y su stdin) en $RUN_LOG; FAKE_FAIL_ON=<regex> hace fallar el comando que cumpla.
RUN_LOG=""
fake_runner() {
  local stdin=""
  [[ ${_RUN_HAS_STDIN:-0} == 1 ]] && stdin=$_RUN_STDIN
  printf 'CMD %s\nSTDIN %s\n' "$1" "$stdin" >>"$RUN_LOG"
  printf 'salida de: %s\n' "$1"
  if [[ -n ${FAKE_FAIL_ON:-} && $1 =~ $FAKE_FAIL_ON ]]; then return 3; fi
  return 0
}
