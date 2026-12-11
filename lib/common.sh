# shellcheck shell=bash
# Utilidades comunes: rutas del proyecto, citado para el shell y mensajes.
# Este archivo solo define funciones y constantes: no ejecuta nada al cargarse.

OARPY_ROOT=${OARPY_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}
OARPY_FLAVORS_DIR=${OARPY_FLAVORS_DIR:-$OARPY_ROOT/flavors}

# Codigo de salida cuando falla una puerta de seguridad, o los argumentos/respuestas son invalidos.
GATE_EXIT_CODE=2

# Cita un valor para el shell con comillas simples: abc -> 'abc', a'b -> 'a'\''b'.
sh_quote() {
  local value=${1//\'/\'\\\'\'}
  printf "'%s'" "$value"
}

# Une los argumentos con el separador del primero: join_by ", " a b c -> a, b, c
join_by() {
  local sep=$1 out="" item first=1
  shift
  for item in "$@"; do
    if ((first)); then out=$item; first=0; else out+="$sep$item"; fi
  done
  printf '%s' "$out"
}

# true si el primer argumento esta entre los demas.
contains() {
  local needle=$1 item
  shift
  for item in "$@"; do [[ $item == "$needle" ]] && return 0; done
  return 1
}

# Imprime los argumentos sin repetidos, uno por linea, en el orden de aparicion.
unique_lines() {
  local -A seen=()
  local item
  for item in "$@"; do
    [[ -n ${seen[$item]+x} ]] && continue
    seen[$item]=1
    printf '%s\n' "$item"
  done
}

err() { printf '%s\n' "$*" >&2; }
