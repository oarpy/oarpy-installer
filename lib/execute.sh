# shellcheck shell=bash
# Ejecutor del plan (modo real). Corre los pasos EN ORDEN con un runner intercambiable (los tests usan
# uno falso), transmite la salida a stdout y al log, y emite lineas OARPY-* que el harness de la VM
# sigue por la consola serie:
#   OARPY-STEP <n>/<total> <descripcion>       antes de cada paso
#   OARPY-SKIP <n>/<total> <descripcion> (...) paso que no corresponde en este modo
#   OARPY-RESULT: OK | FAIL <n>/<total> <descripcion>
# SECRETOS: la contraseña solo viaja por stdin (PLAN_SECRET) y nunca por argv ni por el entorno; ademas
# toda salida se filtra para que nunca aparezca en stdout ni en el log.
#
# Ganchos (nombres de funcion, opcionales):
#   OARPY_RUNNER            corre "$1" y devuelve su codigo; stdin en _RUN_STDIN si _RUN_HAS_STDIN=1
#   OARPY_INTERACTIVE_SHELL abre `arch-chroot /mnt` con la terminal heredada; devuelve su codigo
#   OARPY_CONFIRM_REBOOT    devuelve 0 si hay que reiniciar

OARPY_LIVE_LOG=${OARPY_LIVE_LOG:-/var/log/oarpy-installer.log}
OARPY_TARGET_LOG=${OARPY_TARGET_LOG:-/mnt/var/log/oarpy-installer.log}
REBOOT_COMMAND=reboot
CLEANUP_COMMANDS=("umount -R /mnt 2>/dev/null || true" "cryptsetup close cryptroot 2>/dev/null || true")

# Runner real: `bash -euo pipefail -c <comando>`. El stdin (secreto) lo escribe printf, que es un
# builtin: nunca aparece en argv ni en el entorno de ningun proceso. Sin stdin, el hijo lee /dev/null.
runner_bash() {
  if [[ ${_RUN_HAS_STDIN:-0} == 1 ]]; then
    { printf '%s' "$_RUN_STDIN" 2>/dev/null; } | bash -euo pipefail -c "$1" 2>&1
    return "${PIPESTATUS[1]}"
  fi
  bash -euo pipefail -c "$1" </dev/null 2>&1
}

# Abre el log del live con permisos 0600 en el descriptor _EXEC_LOG_FD (sin log si no se puede).
_exec_open_log() {
  _EXEC_LOG_FD=""
  local fd
  if (umask 077 && : >>"$OARPY_LIVE_LOG") 2>/dev/null && chmod 600 "$OARPY_LIVE_LOG" 2>/dev/null; then
    exec {fd}>>"$OARPY_LIVE_LOG" && _EXEC_LOG_FD=$fd
  fi
  return 0
}

_exec_close_log() {
  [[ -n ${_EXEC_LOG_FD:-} ]] && exec {_EXEC_LOG_FD}>&-
  _EXEC_LOG_FD=""
}

# Filtro de secretos: lee lineas de stdin y escribe en stdout y en el log, con la contraseña
# reemplazada por ***. Como trabaja por lineas, una contraseña nunca queda partida (no tiene saltos
# de linea: lo validan las respuestas y la TUI).
_exec_redact() {
  local line
  while IFS= read -r line || [[ -n $line ]]; do
    [[ -n $_EXEC_SECRET ]] && line=${line//"$_EXEC_SECRET"/***}
    printf '%s\n' "$line"
    [[ -n ${_EXEC_LOG_FD:-} ]] && printf '%s\n' "$line" >&"$_EXEC_LOG_FD"
  done
  return 0
}

_exec_line() { printf '%s\n' "$1" | _exec_redact; }

# Corre un comando con el runner, filtrando su salida. Devuelve el codigo del comando.
# Uso: _exec_runner <comando> [stdin]   (con un segundo argumento, ese texto va por stdin)
_exec_runner() {
  local code
  if (($# > 1)); then
    _RUN_HAS_STDIN=1 _RUN_STDIN=$2
  else
    _RUN_HAS_STDIN=0 _RUN_STDIN=""
  fi
  "${OARPY_RUNNER:-runner_bash}" "$1" | _exec_redact
  code=${PIPESTATUS[0]}
  _RUN_HAS_STDIN=0 _RUN_STDIN=""
  return "$code"
}

# Corre el paso i (base 0) con el comando dado; devuelve 0 si termino bien.
_exec_step() {
  local i=$1 command=$2 n=$(($1 + 1)) code=0 stdin
  _exec_line "OARPY-STEP $n/$_EXEC_TOTAL ${PLAN_DESC[$i]}"
  _exec_line "\$ $command"
  if [[ -n ${PLAN_SECRET[$i]} ]]; then
    stdin=$(stdin_for "$i" "$_EXEC_SECRET"; printf x)
    _exec_runner "$command" "${stdin%x}" || code=$?
  else
    _exec_runner "$command" || code=$?
  fi
  ((code == 0)) || _exec_line "El paso $n/$_EXEC_TOTAL terminó con código $code"
  return "$code"
}

_exec_copy_log() {
  ((_EXEC_LOG_COPIED)) && return 0
  _EXEC_LOG_COPIED=1
  local dir=${OARPY_TARGET_LOG%/*}
  _exec_runner "mkdir -p $(sh_quote "$dir") && cp $(sh_quote "$OARPY_LIVE_LOG") $(sh_quote "$OARPY_TARGET_LOG")" ||
    _exec_line "aviso: no se pudo copiar el log al sistema instalado"
}

# Mejor esfuerzo tras un fallo: copiar el log si /mnt/var/log existe, desmontar y cerrar LUKS.
_exec_cleanup() {
  local dir=${OARPY_TARGET_LOG%/*} command
  _exec_runner "[ -d $(sh_quote "$dir") ] && cp $(sh_quote "$OARPY_LIVE_LOG") $(sh_quote "$OARPY_TARGET_LOG") || true" || true
  for command in "${CLEANUP_COMMANDS[@]}"; do _exec_runner "$command" || true; done
}

_exec_fail() {
  local i=$1
  _exec_line "OARPY-RESULT: FAIL $((i + 1))/$_EXEC_TOTAL ${PLAN_DESC[$i]}"
  _exec_cleanup
  return 1
}

# Ejecuta PLAN_* en orden. Uso: execute_plan <headless 0/1> <contraseña> [chrootCommand]
# En headless, el paso de shell corre `arch-chroot /mnt sh -c <chrootCommand>` (sin el, se omite).
# Devuelve 0 si todo termino bien y 1 si algo fallo (tras la limpieza).
execute_plan() {
  local headless=$1 has_chroot_command=0 chroot_command="" i last body_end rc=0
  _EXEC_SECRET=$2
  if (($# > 2)); then has_chroot_command=1; chroot_command=$3; fi
  _EXEC_TOTAL=${#PLAN_CMD[@]}
  _EXEC_LOG_COPIED=0
  _exec_open_log
  last=$((_EXEC_TOTAL - 1))
  # El reinicio es siempre el ultimo paso de "Cierre": va despues de OARPY-RESULT: OK.
  local has_reboot=0
  if ((_EXEC_TOTAL > 0)) && [[ ${PLAN_PHASE[$last]} == close && ${PLAN_CMD[$last]} == "$REBOOT_COMMAND" ]]; then
    has_reboot=1
    body_end=$last
  else
    body_end=$_EXEC_TOTAL
  fi
  _execute_body || rc=1
  _exec_close_log
  _EXEC_SECRET=""
  return "$rc"
}

_execute_body() {
  local i n code
  for ((i = 0; i < body_end; i++)); do
    n=$((i + 1))
    [[ ${PLAN_PHASE[$i]} == close ]] && _exec_copy_log
    if [[ ${PLAN_PHASE[$i]} == shell ]]; then
      if ((headless)); then
        if ((!has_chroot_command)); then
          _exec_line "OARPY-SKIP $n/$_EXEC_TOTAL ${PLAN_DESC[$i]} (headless sin chrootCommand)"
          continue
        fi
        _exec_step "$i" "arch-chroot /mnt sh -c $(sh_quote "$chroot_command")" || { _exec_fail "$i"; return 1; }
        continue
      fi
      _exec_line "OARPY-STEP $n/$_EXEC_TOTAL ${PLAN_DESC[$i]}"
      _exec_line "\$ ${PLAN_CMD[$i]}"
      if [[ -n ${OARPY_INTERACTIVE_SHELL:-} ]]; then
        code=0
        "$OARPY_INTERACTIVE_SHELL" || code=$?
        _exec_line "La shell del chroot terminó con código $code"
        continue
      fi
      _exec_line "OARPY-SKIP $n/$_EXEC_TOTAL ${PLAN_DESC[$i]} (sin shell interactiva)"
      continue
    fi
    _exec_step "$i" "${PLAN_CMD[$i]}" || { _exec_fail "$i"; return 1; }
  done
  if ((has_reboot)); then
    local reboot=0
    if ((!headless)) && [[ -n ${OARPY_CONFIRM_REBOOT:-} ]] && "$OARPY_CONFIRM_REBOOT"; then reboot=1; fi
    if ((!reboot)); then
      _exec_line "OARPY-SKIP $_EXEC_TOTAL/$_EXEC_TOTAL ${PLAN_DESC[$last]} (no se reinicia)"
      _exec_line "OARPY-RESULT: OK"
      return 0
    fi
    _exec_line "OARPY-RESULT: OK"
    _exec_step "$last" "${PLAN_CMD[$last]}" || { _exec_fail "$last"; return 1; }
    return 0
  fi
  _exec_line "OARPY-RESULT: OK"
  return 0
}
