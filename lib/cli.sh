# shellcheck shell=bash
# Argumentos y flujos sin TTY del instalador (testeables con probes y runners falsos):
#   oarpy                                        TUI: instala de verdad tras confirmar (solo en el ISO live)
#   oarpy --headless --answers <archivo.json>    sin TUI: valida, ejecuta e imprime el progreso
# No hay modo simulacion: todo lo que se confirma se ejecuta. Las puertas de seguridad (lib/gates.sh)
# impiden correr fuera del ISO live oficial de Arch.

USAGE="uso: oarpy [--headless --answers <archivo.json>]
  (sin opciones)            TUI: instala Arch de verdad (solo dentro del ISO live oficial de Arch)
  --headless                sin TUI: valida las respuestas, chequea las puertas e instala
  --answers <archivo.json>  respuestas para --headless (ver ARCHITECTURE.md)"

# Deja CLI_HEADLESS y CLI_ANSWERS. Si los argumentos son invalidos deja CLI_ERROR y devuelve 1.
cli_parse() {
  CLI_HEADLESS=0 CLI_ANSWERS="" CLI_ERROR=""
  local has_answers=0
  while (($#)); do
    case $1 in
      --headless) CLI_HEADLESS=1 ;;
      --answers)
        if (($# < 2)) || [[ $2 == --* ]]; then CLI_ERROR="--answers necesita un archivo .json"; return 1; fi
        CLI_ANSWERS=$2 has_answers=1
        shift
        ;;
      --answers=*) CLI_ANSWERS=${1#--answers=} has_answers=1 ;;
      *) CLI_ERROR="opción desconocida: $1"; return 1 ;;
    esac
    shift
  done
  if ((CLI_HEADLESS && !has_answers)); then CLI_ERROR="--headless necesita --answers <archivo.json>"; return 1; fi
  if ((!CLI_HEADLESS && has_answers)); then CLI_ERROR="--answers solo se usa con --headless"; return 1; fi
  return 0
}

_cli_print_errors() {
  local e
  err "Respuestas inválidas en $1:"
  for e in "${ANSWERS_ERRORS[@]}"; do err "  - $e"; done
}

# Flujo headless: puertas 1-3, respuestas, puertas 4-5 y ejecucion.
# Devuelve el codigo de salida (0, 1 si fallo un paso, 2 si una puerta o las respuestas fallan).
cli_run_headless() {
  if ! gates_check_environment; then
    err "$(gate_message)"
    return "$GATE_EXIT_CODE"
  fi
  if [[ ! -r $CLI_ANSWERS || -d $CLI_ANSWERS ]]; then
    err "No se pudo leer $CLI_ANSWERS: no existe o no es legible"
    return "$GATE_EXIT_CODE"
  fi
  if ! answers_parse "$CLI_ANSWERS"; then
    _cli_print_errors "$CLI_ANSWERS"
    return "$GATE_EXIT_CODE"
  fi
  cpu_detect "${OARPY_CPUINFO:-/proc/cpuinfo}"
  if ! answers_to_state; then
    _cli_print_errors "$CLI_ANSWERS"
    return "$GATE_EXIT_CODE"
  fi
  # Desde aca TODO (puertas, plan, estado) usa las rutas canonicas (gates_check_targets las fija).
  if ! gates_check_targets 0; then
    err "$(gate_message)"
    return "$GATE_EXIT_CODE"
  fi
  plan_generate
  if ((A_HAS_CHROOT_COMMAND)); then
    execute_plan 1 "$S_PASSWORD" "$A_CHROOT_COMMAND" || return 1
  else
    execute_plan 1 "$S_PASSWORD" || return 1
  fi
  return 0
}

# Ejecucion tras la confirmacion de la TUI: se re-chequean las cinco puertas (la 5 la cumplio el
# usuario al escribir el nombre del destino) y el ejecutor corre el plan con la shell interactiva del
# chroot y la pregunta de reinicio. Devuelve el codigo de salida.
cli_run_interactive() {
  if ! gates_check_all 1; then
    err "$(gate_message)"
    return "$GATE_EXIT_CODE"
  fi
  plan_generate
  OARPY_INTERACTIVE_SHELL=${OARPY_INTERACTIVE_SHELL:-chroot_shell_real} \
    OARPY_CONFIRM_REBOOT=${OARPY_CONFIRM_REBOOT:-ui_confirm_reboot} \
    execute_plan 0 "$S_PASSWORD" || return 1
  return 0
}

# Shell REAL del chroot con la terminal heredada. Solo se llama desde el ejecutor en modo real, ya
# validado por las puertas. El codigo de `exit` del usuario no es un error de la instalacion.
chroot_shell_real() {
  local code=0 line
  {
    echo
    echo "Instalación base lista. Ahora estás en el sistema nuevo (arch-chroot /mnt) como root."
    echo "Instalá tu repo de UI a mano; por ejemplo:"
    while IFS= read -r line; do echo "  \$ $line"; done < <(chroot_hint_lines "$S_USERNAME")
    echo
  } >/dev/tty
  arch-chroot /mnt </dev/tty >/dev/tty 2>&1 || code=$?
  return "$code"
}

# Comandos de ejemplo para correr dentro del chroot (genericos, con el usuario real).
chroot_hint_lines() {
  local user=${1:-<usuario>}
  echo "su - $user"
  echo "git clone <tu-repo>"
  echo "cd <repo> && ./install.sh"
  echo "exit   # vuelve al instalador"
}

# Entrada del instalador (la llama ./oarpy). Devuelve el codigo de salida.
oarpy_main() {
  if ((BASH_VERSINFO[0] < 5)); then
    err "oarpy-installer necesita bash >= 5."
    return 1
  fi
  if ! cli_parse "$@"; then
    err "$CLI_ERROR"
    err "$USAGE"
    return "$GATE_EXIT_CODE"
  fi
  if ! command -v jq >/dev/null 2>&1; then
    err "Falta jq (en Arch: pacman -S jq)."
    return 1
  fi
  if ((CLI_HEADLESS)); then
    cli_run_headless
    return
  fi
  # Puertas 1-3 antes de dibujar nada; las del destino (4-5) se chequean al confirmar.
  if ! gates_check_environment; then
    err "$(gate_message)"
    return "$GATE_EXIT_CODE"
  fi
  if [[ ! -t 0 || ! -t 1 ]]; then
    err "oarpy-installer necesita una terminal interactiva (TTY)."
    return 1
  fi
  if ! command -v gum >/dev/null 2>&1; then
    err "Falta gum (en el ISO live: pacman -Sy gum)."
    return 1
  fi
  local ids
  ids=$(flavors_list) || return 1
  mapfile -t FLAVOR_IDS <<<"$ids"
  cpu_detect "${OARPY_CPUINFO:-/proc/cpuinfo}"
  disks_detect
  if ((${#DISKS[@]} == 0)); then
    err "lsblk no encontró ningún disco."
    return 1
  fi
  local first_disk=${DISKS[0]%%$'\t'*}
  state_init "$CPU_LEVEL" "$CPU_VENDOR" "$CPU_DETECTED" "$first_disk"

  ui_run || return 1
  [[ $UI_RESULT == install ]] || return 0
  # La TUI termino: se re-chequean las cinco puertas y el ejecutor corre el plan en la terminal
  # normal, con la shell del chroot y la pregunta de reinicio.
  printf '\e[H\e[2J\e[3J'
  cli_run_interactive
}
