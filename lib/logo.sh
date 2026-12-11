# shellcheck shell=bash
# Logo de la TUI: el avatar de GitHub del autor dibujado con medios bloques (▀), dos pixeles por celda.
# Las grillas (assets/avatar-32.txt y avatar-16.txt) las genera tools/avatar.sh desde el avatar; aca
# solo se leen con builtins de bash (sin procesos, sin red).
#
# Modo de color (OARPY_COLOR o deteccion): truecolor, 256, 16 (consola de Linux) o none (NO_COLOR).

OARPY_ASSETS_DIR=${OARPY_ASSETS_DIR:-$OARPY_ROOT/assets}

# Paleta VGA de la consola de Linux (indices 0-15).
_LOGO_VGA=(000000 aa0000 00aa00 aa5500 0000aa aa00aa 00aaaa aaaaaa 555555 ff5555 55ff55 ffff55 5555ff ff55ff 55ffff ffffff)
declare -A _LOGO_CACHE=()

logo_color_mode() {
  if [[ -n ${OARPY_COLOR:-} ]]; then printf '%s' "$OARPY_COLOR"; return; fi
  if [[ -n ${NO_COLOR:-} || ${TERM:-} == dumb ]]; then printf none; return; fi
  if [[ ${TERM:-} == linux ]]; then printf 16; return; fi
  case ${COLORTERM:-} in truecolor | 24bit) printf truecolor; return ;; esac
  printf 256
}

# Distancia al cuadrado entre dos colores RRGGBB (en REPLY, sin subshells).
_logo_dist() {
  local a=$1 b=$2
  local dr=$((16#${a:0:2} - 16#${b:0:2})) dg=$((16#${a:2:2} - 16#${b:2:2})) db=$((16#${a:4:2} - 16#${b:4:2}))
  REPLY=$((dr * dr + dg * dg + db * db))
}

# Indice de la paleta VGA mas cercano (en REPLY); con limite 8 solo mira los primeros 8 (fondos).
_logo_nearest16() {
  local hex=$1 limit=${2:-16} i best=0 best_d=-1
  for ((i = 0; i < limit; i++)); do
    _logo_dist "$hex" "${_LOGO_VGA[$i]}"
    if ((best_d < 0 || REPLY < best_d)); then best=$i best_d=$REPLY; fi
  done
  REPLY=$best
}

# Indice xterm-256 mas cercano (en REPLY): cubo 6x6x6 o escala de grises.
_logo_nearest256() {
  local hex=$1 c v i d best_d cube cube_d gray step
  local -a levels=(0 95 135 175 215 255) idx=()
  for c in 0 2 4; do
    v=$((16#${hex:c:2})) best_d=-1
    for i in 0 1 2 3 4 5; do
      d=$(((v - levels[i]) * (v - levels[i])))
      if ((best_d < 0 || d < best_d)); then best_d=$d idx[c]=$i; fi
    done
  done
  cube=$((16 + 36 * idx[0] + 6 * idx[2] + idx[4]))
  printf -v v '%02x%02x%02x' "${levels[idx[0]]}" "${levels[idx[2]]}" "${levels[idx[4]]}"
  _logo_dist "$hex" "$v"
  cube_d=$REPLY
  step=$((((16#${hex:0:2} + 16#${hex:2:2} + 16#${hex:4:2}) / 3 - 8) / 10))
  ((step < 0)) && step=0
  ((step > 23)) && step=23
  gray=$((8 + 10 * step))
  printf -v v '%02x%02x%02x' "$gray" "$gray" "$gray"
  _logo_dist "$hex" "$v"
  if ((REPLY < cube_d)); then REPLY=$((232 + step)); else REPLY=$cube; fi
}

# Parametros SGR (en REPLY) para un color de frente (fg) o de fondo (bg) en el modo dado.
_logo_sgr() {
  local kind=$1 hex=$2 mode=$3 key="$1$2$3" out
  if [[ -n ${_LOGO_CACHE[$key]+x} ]]; then REPLY=${_LOGO_CACHE[$key]}; return; fi
  case $mode in
    truecolor)
      if [[ $kind == fg ]]; then out="38;2"; else out="48;2"; fi
      out+=";$((16#${hex:0:2}));$((16#${hex:2:2}));$((16#${hex:4:2}))"
      ;;
    256)
      _logo_nearest256 "$hex"
      if [[ $kind == fg ]]; then out="38;5;$REPLY"; else out="48;5;$REPLY"; fi
      ;;
    *)
      if [[ $kind == fg ]]; then
        _logo_nearest16 "$hex"
        if ((REPLY < 8)); then out="22;3$REPLY"; else out="1;3$((REPLY - 8))"; fi
      else
        _logo_nearest16 "$hex" 8
        out="4$REPLY"
      fi
      ;;
  esac
  _LOGO_CACHE[$key]=$out
  REPLY=$out
}

# Deja en LOGO_LINES las lineas del logo (con secuencias de color). Uso: logo_render <32|16>
# Sin color (o si falta la grilla) deja un logo de texto.
logo_render() {
  local size=$1 mode file line y x top bottom cell REPLY
  local -a rows=() upper lower
  mode=$(logo_color_mode)
  file="$OARPY_ASSETS_DIR/avatar-$size.txt"
  LOGO_LINES=()
  if [[ $mode == none || ! -r $file ]]; then
    LOGO_LINES=("  .-\"\"\"-.  " " /  o o  \\ " " |   ^   | " "  \\ === /  " "   '---'   ")
    return 0
  fi
  while IFS= read -r line; do
    [[ -z $line || $line == \#* ]] && continue
    rows+=("$line")
  done <"$file"
  for ((y = 0; y + 1 < ${#rows[@]}; y += 2)); do
    read -r -a upper <<<"${rows[y]}"
    read -r -a lower <<<"${rows[y + 1]}"
    line=""
    for x in "${!upper[@]}"; do
      top=${upper[x]} bottom=${lower[x]:-${upper[x]}}
      _logo_sgr fg "$top" "$mode"
      cell="\e[$REPLY;"
      _logo_sgr bg "$bottom" "$mode"
      line+="$cell${REPLY}m▀"
    done
    LOGO_LINES+=("$line\e[0m")
  done
}

# Imprime el logo con un margen a la izquierda.
logo_print() {
  local size=${1:-32} indent=${2:-2} line pad
  printf -v pad '%*s' "$indent" ""
  logo_render "$size"
  for line in "${LOGO_LINES[@]}"; do printf '%s%b\n' "$pad" "$line"; done
}
