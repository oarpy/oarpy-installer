# shellcheck shell=bash
# Ejecutor (lib/execute.sh) con el runner falso de test/lib.sh.

_setup_exec() {
  WORK=$(mktemp -d)
  RUN_LOG=$WORK/runs
  : >"$RUN_LOG"
  OARPY_RUNNER=fake_runner
  OARPY_LIVE_LOG=$WORK/live.log
  OARPY_TARGET_LOG=$WORK/mnt/var/log/oarpy-installer.log
  state_for arch
  plan_generate
}

test_ejecuta_todo_en_orden() {
  _setup_exec
  local out total=${#PLAN_CMD[@]}
  out=$(execute_plan 1 "$TEST_PASSWORD") || fail "debia terminar bien"
  assert_contains "$out" "OARPY-STEP 1/$total ${PLAN_DESC[0]}"
  assert_contains "$out" "OARPY-SKIP $((total - 2))/$total"
  assert_contains "$out" "(headless sin chrootCommand)"
  assert_contains "$out" "OARPY-SKIP $total/$total Reiniciar (se ofrece al terminar) (no se reinicia)"
  assert_eq "$(tail -n 1 <<<"$out")" "OARPY-RESULT: OK"
  grep -q '^CMD reboot$' "$RUN_LOG" && fail "headless nunca reinicia"
  local copy umount
  copy=$(grep -n "^CMD mkdir -p '$WORK/mnt/var/log' && cp" "$RUN_LOG" | cut -d: -f1)
  umount=$(grep -n '^CMD umount -R /mnt$' "$RUN_LOG" | cut -d: -f1)
  ((copy > 0 && copy < umount)) || fail "el log se copia antes del cierre"
  rm -rf "$WORK"
}

test_shell_headless_con_chroot_command() {
  _setup_exec
  local out
  out=$(execute_plan 1 "$TEST_PASSWORD" "touch /root/ok; echo 'x'") || fail "debia terminar bien"
  grep -qF "CMD arch-chroot /mnt sh -c 'touch /root/ok; echo '\\''x'\\'''" "$RUN_LOG" || fail "comando del chroot: $(grep chroot "$RUN_LOG")"
  rm -rf "$WORK"
}

test_un_paso_que_falla_corta_y_limpia() {
  _setup_exec
  FAKE_FAIL_ON='^mkfs.ext4'
  local out code=0 n
  out=$(execute_plan 1 "$TEST_PASSWORD") || code=$?
  assert_eq "$code" 1
  n=$(($(plan_index '^mkfs.ext4') + 1))
  assert_contains "$out" "El paso $n/${#PLAN_CMD[@]} terminó con código 3"
  assert_contains "$out" "OARPY-RESULT: FAIL $n/${#PLAN_CMD[@]} Formatear la raiz en ext4"
  grep -q '^CMD mount /dev/vda2 /mnt$' "$RUN_LOG" && fail "no debia seguir"
  grep -q '^CMD umount -R /mnt 2>/dev/null || true$' "$RUN_LOG" || fail "limpieza: umount"
  grep -q '^CMD cryptsetup close cryptroot 2>/dev/null || true$' "$RUN_LOG" || fail "limpieza: cryptsetup"
  rm -rf "$WORK"
}

test_la_contrasena_solo_por_stdin_y_redactada() {
  _setup_exec
  S_LUKS=1
  plan_generate
  local out
  # el comando del chroot repite la contraseña: igual no debe verse
  out=$(execute_plan 1 "$TEST_PASSWORD" "echo $TEST_PASSWORD") || fail "debia terminar bien"
  assert_not_contains "$out" "$TEST_PASSWORD"
  assert_not_contains "$(<"$OARPY_LIVE_LOG")" "$TEST_PASSWORD"
  assert_contains "$out" "***"
  grep "^CMD " "$RUN_LOG" | grep -v 'sh -c' | grep -qF "$TEST_PASSWORD" && fail "la contraseña en un comando"
  grep -qxF "STDIN $TEST_PASSWORD" "$RUN_LOG" || fail "luks recibe la contraseña sin salto"
  grep -qxF "STDIN ana:$TEST_PASSWORD" "$RUN_LOG" || fail "chpasswd recibe usuario:contraseña"
  rm -rf "$WORK"
}

test_contrasenas_cortas_tambien_se_redactan() {
  _setup_exec
  local out pw
  for pw in a ab; do
    : >"$OARPY_LIVE_LOG"
    out=$(_EXEC_SECRET=$pw; printf 'xx%sxx\nzz%s\n' "$pw" "$pw" | _exec_redact)
    assert_eq "$out" $'xx***xx\nzz***'
  done
  rm -rf "$WORK"
}

test_el_log_se_crea_con_modo_600() {
  _setup_exec
  execute_plan 1 "$TEST_PASSWORD" >/dev/null || fail "debia terminar bien"
  assert_eq "$(stat -c %a "$OARPY_LIVE_LOG")" 600
  rm -rf "$WORK"
}

test_modo_interactivo_shell_y_reinicio() {
  _setup_exec
  SHELL_CALLED=0
  fake_shell() { echo "SHELL" >>"$RUN_LOG"; return 7; }
  yes_reboot() { return 0; }
  local out
  out=$(OARPY_INTERACTIVE_SHELL=fake_shell OARPY_CONFIRM_REBOOT=yes_reboot execute_plan 0 "$TEST_PASSWORD") || fail "debia terminar bien"
  grep -qx SHELL "$RUN_LOG" || fail "no abrio la shell"
  grep -q '^CMD arch-chroot /mnt$' "$RUN_LOG" && fail "la shell no va por el runner"
  assert_contains "$out" "La shell del chroot terminó con código 7"
  grep -q '^CMD reboot$' "$RUN_LOG" || fail "debia reiniciar"
  local ok reboot
  ok=$(grep -n 'OARPY-RESULT: OK' <<<"$out" | cut -d: -f1)
  reboot=$(grep -n "OARPY-STEP ${#PLAN_CMD[@]}/" <<<"$out" | cut -d: -f1)
  ((ok < reboot)) || fail "el OK va antes del reinicio"
  rm -rf "$WORK"
}

test_el_runner_real_pasa_stdin_y_codigo() {
  local out code=0
  out=$(_RUN_HAS_STDIN=1 _RUN_STDIN=$'hola\nmundo\n' runner_bash 'cat; echo err >&2; exit 4') || code=$?
  assert_eq "$code" 4
  assert_eq "$out" $'hola\nmundo\nerr'
  out=$(runner_bash 'set -o | grep -E "^(errexit|nounset|pipefail) " | tr -s " \t" " " | tr "\n" ,')
  assert_eq "$out" "errexit on,nounset on,pipefail on,"
}
