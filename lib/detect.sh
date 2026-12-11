# shellcheck shell=bash
# Deteccion de solo lectura: nivel de CPU (/proc/cpuinfo, sin procesos) y discos (lsblk).

CPU_LEVELS=(v1 v2 v3 v4 znver4)
CPU_V2_FLAGS=(cx16 lahf_lm popcnt sse4_1 sse4_2 ssse3)
CPU_V3_FLAGS=(avx avx2 bmi1 bmi2 f16c fma abm movbe xsave)
CPU_V4_FLAGS=(avx512f avx512bw avx512cd avx512dq avx512vl)

declare -A CPU_LEVEL_LABELS=(
  [v1]="x86-64 base"
  [v2]="x86-64-v2"
  [v3]="x86-64-v3 (AVX2, BMI2, FMA)"
  [v4]="x86-64-v4 (AVX-512)"
  [znver4]="znver4 (AMD Zen 4/5)"
)

_cpu_has_all() {
  local flags=" $1 " flag
  shift
  for flag in "$@"; do [[ $flags == *" $flag "* ]] || return 1; done
  return 0
}

# Nivel de CPU a partir de los flags. Los niveles son acumulativos (v3 exige v2, v4 exige v3).
# znver4 solo para AMD familia 25 o 26 (Zen 4/5) con AVX-512 y avx512_bf16.
# Uso: cpu_level_from_flags "<flags>" [vendor] [familia]
cpu_level_from_flags() {
  local flags=$1 vendor=${2:-} family=${3:-0}
  _cpu_has_all "$flags" "${CPU_V2_FLAGS[@]}" || { echo v1; return; }
  _cpu_has_all "$flags" "${CPU_V3_FLAGS[@]}" || { echo v2; return; }
  _cpu_has_all "$flags" "${CPU_V4_FLAGS[@]}" || { echo v3; return; }
  if [[ $vendor == AuthenticAMD ]] && [[ $family == 25 || $family == 26 ]] && _cpu_has_all "$flags" avx512_bf16; then
    echo znver4
    return
  fi
  echo v4
}

_cpu_rank() {
  case $1 in v1) echo 0 ;; v2) echo 1 ;; v3) echo 2 ;; v4) echo 3 ;; znver4) echo 4 ;; *) echo 99 ;; esac
}

# Un nivel elegido es seguro si la CPU detectada es igual o superior.
cpu_level_supported() {
  local chosen detected
  chosen=$(_cpu_rank "$1")
  detected=$(_cpu_rank "$2")
  ((chosen <= detected))
}

# Lee /proc/cpuinfo (solo lectura, builtin read) y deja CPU_DETECTED (1/0), CPU_VENDOR, CPU_FAMILY,
# CPU_MODEL_NAME y CPU_LEVEL. Si no se puede leer se asume v1 (el nivel mas seguro).
cpu_detect() {
  local path=${1:-/proc/cpuinfo} line key value flags=""
  CPU_DETECTED=0 CPU_VENDOR="" CPU_FAMILY=0 CPU_MODEL_NAME="" CPU_LEVEL=v1
  [[ -r $path ]] || return 0
  while IFS= read -r line || [[ -n $line ]]; do
    [[ -z $line ]] && break # solo el primer procesador
    key=${line%%:*}
    key=${key%"${key##*[![:space:]]}"}
    value=${line#*:}
    value=${value#"${value%%[![:space:]]*}"}
    case $key in
      vendor_id) CPU_VENDOR=$value ;;
      "cpu family") CPU_FAMILY=$value ;;
      "model name") CPU_MODEL_NAME=$value ;;
      flags) flags=$value ;;
    esac
  done <"$path" || return 0
  [[ $CPU_FAMILY =~ ^[0-9]+$ ]] || CPU_FAMILY=0
  CPU_DETECTED=1
  CPU_LEVEL=$(cpu_level_from_flags "$flags" "$CPU_VENDOR" "$CPU_FAMILY")
}

ucode_package() {
  case $1 in
    GenuineIntel) echo intel-ucode ;;
    AuthenticAMD) echo amd-ucode ;;
    *) echo "" ;;
  esac
}

# Discos enteros de la salida JSON de lsblk (por stdin), como ruta<TAB>tamaño<TAB>modelo.
parse_lsblk_json() {
  jq -r '(.blockdevices // [])[] | select(.type == "disk" and (.name | type) == "string")
    | "/dev/\(.name)\t\(.size // "?")\t\((.model // "") | gsub("^\\s+|\\s+$"; "") | if . == "" then "(sin modelo)" else . end)"'
}

# Solo lectura: lsblk -J -d. Deja DISKS (lineas ruta<TAB>tamaño<TAB>modelo); vacio si lsblk falla.
disks_detect() {
  local out
  DISKS=()
  if out=$(lsblk -J -d -o NAME,SIZE,MODEL,TYPE 2>/dev/null) && [[ -n $out ]]; then
    mapfile -t DISKS < <(parse_lsblk_json <<<"$out")
  fi
  return 0
}

# Particiones de la salida JSON de `lsblk -J -p -o ...` (por stdin), una por linea, con los campos
# separados por \x1f (no por tabs: `read` colapsa tabs seguidos y un campo vacio correria a los demas):
# ruta, tamaño, fstype, label, tipo de particion, disco, modelo del disco, montada (0/1)
parse_lsblk_partitions() {
  jq -r 'def clean: (. // "") | tostring | gsub("[\t\n\u001f]"; " ") | gsub("^\\s+|\\s+$"; "");
    (.blockdevices // [])[] | select(.type == "disk") as $d
    | ($d.children // [])[] | select(.type == "part")
    | [.name, (.size | clean), (.fstype | clean), (.label | clean), (.parttypename | clean), $d.name, ($d.model | clean),
       (if ([(.mountpoints // [])[] | select(. != null)] | length) > 0 then "1" else "0" end)]
    | join("\u001f")'
}

# Solo lectura: deja PARTITIONS (ver parse_lsblk_partitions). Vacio si lsblk no esta disponible.
partitions_detect() {
  local out
  PARTITIONS=()
  if out=$(lsblk -J -p -o NAME,SIZE,TYPE,FSTYPE,LABEL,PARTTYPENAME,MOUNTPOINTS,MODEL 2>/dev/null) && [[ -n $out ]]; then
    mapfile -t PARTITIONS < <(parse_lsblk_partitions <<<"$out")
  fi
  return 0
}
