# shellcheck shell=bash
# install.sh sin red: OARPY_SRC usa este checkout.

test_install_sh_sintaxis_y_shellcheck() {
  bash -n "$OARPY_ROOT/install.sh" || fail "sintaxis"
  command -v shellcheck >/dev/null 2>&1 || skip "shellcheck no instalado"
  shellcheck "$OARPY_ROOT/install.sh" || fail "shellcheck"
}

test_install_sh_headless_fuera_del_iso_sale_con_2() {
  [[ -d /run/archiso ]] && skip "este host parece el ISO live"
  command -v jq >/dev/null 2>&1 || skip "falta jq"
  local cwd out code=0
  cwd=$(mktemp -d)
  cp "$OARPY_ROOT/vm/answers/arch.json" "$cwd/a.json"
  out=$(cd "$cwd" && OARPY_SRC=$OARPY_ROOT bash "$OARPY_ROOT/install.sh" --headless --answers a.json 2>&1) || code=$?
  assert_eq "$code" 2 "$out"
  assert_match "$out" $'(^|\n)\[oarpy\] '
  assert_contains "$out" "PUERTA DE SEGURIDAD 1/5"
  rm -rf "$cwd"
}

test_install_sh_oarpy_src_invalido_sale_con_1() {
  local out code=0
  out=$(OARPY_SRC=/no/existe bash "$OARPY_ROOT/install.sh" 2>&1) || code=$?
  assert_eq "$code" 1
  assert_contains "$out" "OARPY_SRC"
}

test_install_sh_sin_gum_fuera_del_iso_no_instala_nada() {
  [[ -d /run/archiso ]] && skip "este host parece el ISO live"
  local bin out code=0 tool
  bin=$(mktemp -d)
  # PATH sin gum: solo lo minimo para que corra el script
  for tool in bash cat cut dirname grep id jq mktemp rm tr; do ln -s "$(command -v "$tool")" "$bin/$tool"; done
  out=$(PATH=$bin OARPY_SRC=$OARPY_ROOT bash "$OARPY_ROOT/install.sh" 2>&1 </dev/null) || code=$?
  assert_eq "$code" 1 "$out"
  assert_contains "$out" "faltan gum"
  assert_contains "$out" "sudo pacman -S gum"
  rm -rf "$bin"
}

test_shellcheck_de_todo_el_proyecto() {
  command -v shellcheck >/dev/null 2>&1 || skip "shellcheck no instalado"
  (cd "$OARPY_ROOT" && shellcheck -s bash oarpy lib/*.sh test/*.sh tools/*.sh vm/*.sh) || fail "shellcheck"
}
