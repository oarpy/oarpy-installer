# shellcheck shell=bash
# Argumentos, respuestas headless (lib/cli.sh, lib/answers.sh), flavors, deteccion y logo.

_answers() {
  # Uso: _answers '<filtro jq>'  -> archivo con vm/answers/arch.json modificado
  local file
  file=$(mktemp)
  jq "$1" "$OARPY_ROOT/vm/answers/arch.json" >"$file"
  printf '%s' "$file"
}

test_cli_parse() {
  cli_parse || fail "sin argumentos es la TUI"
  cli_parse --headless --answers a.json || fail "headless"
  assert_eq "$CLI_ANSWERS" a.json
  cli_parse --headless --answers=b.json || fail "--answers="
  assert_eq "$CLI_ANSWERS" b.json
  cli_parse --headless && fail "headless sin answers"
  assert_contains "$CLI_ERROR" "--headless necesita --answers"
  cli_parse --answers a.json && fail "answers sin headless"
  cli_parse --real && fail "--real ya no existe"
  assert_contains "$CLI_ERROR" "opción desconocida: --real"
  cli_parse --headless --answers --x && fail "answers sin archivo"
  return 0
}

test_respuestas_validas_y_defaults() {
  local f
  f=$(_answers 'del(.partitionMode, .luks, .bootloader, .cpuLevel, .extraPackages, .kernelParams, .chrootCommand)')
  answers_parse "$f" || fail "${ANSWERS_ERRORS[*]}"
  assert_eq "$A_PARTITION_MODE $A_LUKS $A_BOOTLOADER $A_CPU_LEVEL ${#A_EXTRA[@]} $A_HAS_CHROOT_COMMAND $A_HOME" "wipe 0 systemd-boot auto 0 0 "
  assert_eq "$A_PASSWORD" "oarpy-test-123"
  rm -f "$f"
}

test_respuestas_invalidas() {
  local f all
  f=$(_answers '. + {foo: 1, luks: "si", extraPackages: ["ok", "Mal Paquete"], kernelParams: ["a b"], bootloader: "lilo", cpuLevel: "v9", disk: "/dev/vda;rm", formatHome: "no"} | del(.hostname)')
  answers_parse "$f" && fail "debia fallar"
  all=$(printf '%s\n' "${ANSWERS_ERRORS[@]}")
  for want in 'clave desconocida: "foo"' 'falta la clave "hostname"' '"disk" inválido' '"luks" debe ser true o false' \
    '"bootloader" debe ser uno de' '"cpuLevel" debe ser uno de' 'nombre de paquete inválido: "Mal Paquete"' \
    'parámetro inválido: "a b"' '"formatHome" debe ser true o false'; do
    assert_contains "$all" "$want"
  done
  printf 'no es json' >"$f"
  answers_parse "$f" && fail "json roto"
  assert_contains "${ANSWERS_ERRORS[0]}" "JSON inválido"
  rm -f "$f"
}

test_respuestas_manual_con_home() {
  local f
  f=$(_answers 'del(.disk) + {partitionMode: "manual", esp: "/dev/nvme0n1p1", root: "/dev/nvme0n1p2", home: "/dev/sda1", formatEsp: false, formatHome: false}')
  answers_parse "$f" || fail "${ANSWERS_ERRORS[*]}"
  CPU_LEVEL=v3 CPU_VENDOR=AuthenticAMD CPU_DETECTED=1
  answers_to_state || fail "${ANSWERS_ERRORS[*]}"
  assert_eq "$S_PARTITION_MODE $S_ESP $S_ROOT $S_HOME $S_FORMAT_ESP $S_FORMAT_HOME" "manual /dev/nvme0n1p1 /dev/nvme0n1p2 /dev/sda1 0 0"
  f=$(_answers 'del(.disk) + {partitionMode: "manual", esp: "/dev/vda1"}')
  answers_parse "$f" && fail "manual sin root"
  assert_contains "${ANSWERS_ERRORS[*]}" 'falta la clave "root"'
  f=$(_answers '. + {esp: "/dev/vda1"}')
  answers_parse "$f" && fail "esp en wipe"
  rm -f "$f"
}

test_answers_to_state_usa_los_validadores() {
  local f
  f=$(_answers '. + {username: "Ana", flavor: "cachyos", cpuLevel: "v4"}')
  answers_parse "$f" || fail "${ANSWERS_ERRORS[*]}"
  CPU_LEVEL=v3 CPU_VENDOR=AuthenticAMD CPU_DETECTED=1
  answers_to_state && fail "debia fallar"
  assert_contains "${ANSWERS_ERRORS[*]}" "Usuario inválido"
  assert_contains "${ANSWERS_ERRORS[*]}" "no cumple el nivel v4"
  f=$(_answers '. + {flavor: "nope"}')
  answers_parse "$f" || fail "parse"
  answers_to_state && fail "flavor desconocido"
  assert_contains "${ANSWERS_ERRORS[0]}" 'flavor desconocido: "nope" (disponibles: arch, cachyos, omarchy, endeavouros)'
  rm -f "$f"
}

test_headless_ejecuta_con_puertas_ok() {
  local f work out code=0
  work=$(mktemp -d)
  f=$(_answers '.')
  RUN_LOG=$work/runs OARPY_RUNNER=fake_runner OARPY_LIVE_LOG=$work/live.log OARPY_TARGET_LOG=$work/t/log
  OARPY_CPUINFO=$OARPY_ROOT/test/fixtures/cpuinfo-v3
  cli_parse --headless --answers "$f"
  out=$(cli_run_headless 2>&1) || code=$?
  assert_eq "$code" 0 "$out"
  assert_contains "$out" "OARPY-RESULT: OK"
  grep -q "^CMD arch-chroot /mnt sh -c 'touch /root/oarpy-chroot-ok'$" "$RUN_LOG" || fail "chrootCommand"
  rm -rf "$work" "$f"
}

test_headless_puertas_y_respuestas_salen_con_2() {
  local f out code
  f=$(_answers '.')
  RUN_LOG=$(mktemp) OARPY_RUNNER=fake_runner
  cli_parse --headless --answers "$f"
  FAKE_UID=1000
  code=0; out=$(cli_run_headless 2>&1) || code=$?
  assert_eq "$code" 2
  assert_contains "$out" "PUERTA DE SEGURIDAD 2/5"
  FAKE_UID=0 FAKE_ISO_DISK=/dev/vda
  code=0; out=$(cli_run_headless 2>&1) || code=$?
  assert_eq "$code" 2
  assert_contains "$out" "PUERTA DE SEGURIDAD 4/5"
  FAKE_ISO_DISK=/dev/sr0
  cli_parse --headless --answers /no/existe.json
  code=0; out=$(cli_run_headless 2>&1) || code=$?
  assert_eq "$code" 2
  [[ -s $RUN_LOG ]] && fail "no debia ejecutar nada"
  rm -f "$f" "$RUN_LOG"
}

test_oarpy_en_este_host_sale_con_2() {
  [[ -d /run/archiso ]] && skip "este host parece el ISO live"
  local out code=0
  out=$("$OARPY_ROOT/oarpy" --headless --answers "$OARPY_ROOT/vm/answers/arch.json" 2>&1) || code=$?
  assert_eq "$code" 2
  assert_contains "$out" "PUERTA DE SEGURIDAD 1/5"
  code=0
  out=$("$OARPY_ROOT/oarpy" </dev/null 2>&1) || code=$?
  assert_eq "$code" 2 "la TUI tambien se niega fuera del ISO"
  code=0
  out=$("$OARPY_ROOT/oarpy" --real 2>&1) || code=$?
  assert_eq "$code" 2
}

test_flavors_validos_y_orden() {
  local ids
  ids=$(flavors_list) || fail "perfiles invalidos"
  assert_eq "$(tr '\n' ' ' <<<"$ids")" "arch cachyos omarchy endeavouros "
}

test_flavor_roto_nombra_el_archivo() {
  local dir out
  dir=$(mktemp -d)
  printf '{"id": "Mal", "repos": [{"name": "x"}], "placement": "medio", "kernel": {}}' >"$dir/roto.json"
  out=$(flavor_validate_file "$dir/roto.json") && fail "debia ser invalido"
  for want in "roto.json:" '"id" solo admite' 'repos[0] necesita exactamente uno' '"placement" debe ser' 'falta "keyring"' '"kernel" necesita'; do
    assert_contains "$out" "$want"
  done
  printf 'nope' >"$dir/x.json"
  out=$(flavor_validate_file "$dir/x.json") && fail "json roto"
  assert_contains "$out" "x.json: JSON invalido"
  jq '.bootstrap.mirrorDir = "http://x/"' "$OARPY_ROOT/flavors/cachyos.json" >"$dir/c.json"
  out=$(flavor_validate_file "$dir/c.json") && fail "bootstrap http"
  assert_contains "$out" "URL https"
  rm -rf "$dir"
}

test_niveles_de_cpu() {
  local v2="cx16 lahf_lm popcnt sse4_1 sse4_2 ssse3" v3="avx avx2 bmi1 bmi2 f16c fma abm movbe xsave" v4="avx512f avx512bw avx512cd avx512dq avx512vl"
  assert_eq "$(cpu_level_from_flags "fpu")" v1
  assert_eq "$(cpu_level_from_flags "$v2")" v2
  assert_eq "$(cpu_level_from_flags "$v2 ${v3/movbe/}")" v2 "sin movbe"
  assert_eq "$(cpu_level_from_flags "$v2 $v3")" v3
  assert_eq "$(cpu_level_from_flags "$v2 $v3 $v4 avx512_bf16" GenuineIntel 6)" v4
  assert_eq "$(cpu_level_from_flags "$v2 $v3 $v4 avx512_bf16" AuthenticAMD 25)" znver4
  assert_eq "$(cpu_level_from_flags "$v2 $v3 $v4" AuthenticAMD 26)" v4
  cpu_level_supported v3 v4 || fail "v3 en v4"
  cpu_level_supported znver4 v4 && fail "znver4 en v4"
  cpu_detect "$OARPY_ROOT/test/fixtures/cpuinfo-v3"
  assert_eq "$CPU_DETECTED $CPU_LEVEL $CPU_VENDOR $CPU_FAMILY" "1 v3 AuthenticAMD 23"
  cpu_detect /no/existe
  assert_eq "$CPU_DETECTED $CPU_LEVEL" "0 v1"
}

test_lsblk_discos_y_particiones() {
  local json
  json=$(<"$OARPY_ROOT/test/fixtures/lsblk.json")
  assert_eq "$(jq '{blockdevices: [.blockdevices[] | {name: (.name | ltrimstr("/dev/")), size, model, type}]}' <<<"$json" | parse_lsblk_json | tr '\t' '|' | tr '\n' ';')" \
    "/dev/nvme0n1|476.9G|Samsung SSD 980;/dev/sda|931.5G|WDC WD10EZEX;"
  assert_eq "$(parse_lsblk_partitions <<<"$json" | tr '\037' '|' | tr '\n' ';')" \
    "/dev/nvme0n1p1|512M|vfat|ESP|EFI System|/dev/nvme0n1|Samsung SSD 980|0;/dev/nvme0n1p2|476.4G|||Linux filesystem|/dev/nvme0n1|Samsung SSD 980|0;/dev/sda1|931.5G|ext4|datos|Linux filesystem|/dev/sda|WDC WD10EZEX|1;"
}

test_logo_del_avatar() {
  local mode
  for mode in truecolor 256 16; do
    OARPY_COLOR=$mode logo_render 32
    assert_eq "${#LOGO_LINES[@]}" 16 "$mode"
    OARPY_COLOR=$mode logo_render 16
    assert_eq "${#LOGO_LINES[@]}" 8 "$mode"
  done
  OARPY_COLOR=truecolor logo_render 16
  assert_contains "${LOGO_LINES[0]}" "38;2;"
  OARPY_COLOR=none logo_render 32
  assert_not_contains "${LOGO_LINES[*]}" $'\e'
  [[ $(head -1 "$OARPY_ROOT/assets/avatar-32.txt") == "# Avatar de GitHub de oarpy"* ]] || fail "cabecera del avatar"
}

test_etiquetas_de_particiones_con_campos_vacios() {
  source "$OARPY_ROOT/lib/ui.sh"
  OARPY_COLOR=none
  mapfile -t PARTITIONS < <(parse_lsblk_partitions <"$OARPY_ROOT/test/fixtures/lsblk.json")
  assert_eq "$(_ui_partition_label "${PARTITIONS[1]}")" "/dev/nvme0n1p2  476.4G  sin formato  [Linux filesystem]  en /dev/nvme0n1 (Samsung SSD 980)"
  assert_eq "$(_ui_partition_label "${PARTITIONS[2]}")" "/dev/sda1  931.5G  ext4  «datos»  [Linux filesystem]  en /dev/sda (WDC WD10EZEX)  (MONTADA)"
  assert_eq "$(_ui_partition_field /dev/nvme0n1p2 5)" /dev/nvme0n1
  assert_eq "$(_ui_partition_field /dev/nvme0n1p1 2)" vfat
  assert_eq "$(_ui_partition_items /dev/nvme0n1p1 | cut -f2 | tr '\n' ' ')" "/dev/nvme0n1p2 /dev/sda1 "
}
