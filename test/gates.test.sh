# shellcheck shell=bash
# Puertas de seguridad (lib/gates.sh) con el probe falso de test/lib.sh.

_gate_of() { "$@" && { echo pass; return; }; echo "$GATE_NUMBER"; }

test_todo_en_orden_pasa() {
  state_for arch
  assert_eq "$(_gate_of gates_check_all 0)" pass
}

test_puerta_1_iso_live() {
  FAKE_PATHS=" /sys/firmware/efi "
  assert_eq "$(_gate_of gates_check_environment)" 1
  gates_check_environment || true
  assert_contains "$(gate_message)" "PUERTA DE SEGURIDAD 1/5"
  # un mkdir /run/archiso no alcanza
  FAKE_PATHS=" /run/archiso /sys/firmware/efi " FAKE_CMDLINE="archisobasedir=arch"
  is_archiso_live && fail "mkdir /run/archiso no debia alcanzar"
  # sin archisobasedir= tampoco
  FAKE_PATHS=" /run/archiso /run/archiso/copytoram /run/archiso/airootfs " FAKE_CMDLINE="root=/dev/sda1 copytoram"
  is_archiso_live && fail "sin archisobasedir"
  # copytoram por marcador o por parametro
  FAKE_PATHS=" /run/archiso /run/archiso/copytoram " FAKE_CMDLINE="archisobasedir=arch"
  is_archiso_live || fail "copytoram marcador"
  FAKE_PATHS=" /run/archiso " FAKE_CMDLINE="archisobasedir=arch copytoram=y"
  is_archiso_live || fail "copytoram parametro"
  FAKE_PATHS=" " FAKE_CMDLINE="archisobasedir=arch copytoram"
  is_archiso_live && fail "copytoram sin /run/archiso"
  return 0
}

test_puertas_2_y_3() {
  FAKE_UID=1000
  assert_eq "$(_gate_of gates_check_environment)" 2
  FAKE_UID=0 FAKE_PATHS=" /run/archiso /run/archiso/airootfs "
  assert_eq "$(_gate_of gates_check_environment)" 3
}

test_puerta_4_disco() {
  assert_eq "$(_gate_of gates_check_disk /dev/vdz)" 4
  gates_check_disk /dev/vda1 || true
  assert_contains "$GATE_REASON" "no es un disco entero"
  FAKE_BOOT_DISK=/dev/vda
  gates_check_disk /dev/vda && fail "disco de arranque"
  assert_contains "$GATE_REASON" "arrancó el ISO"
  FAKE_BOOT_DISK="" FAKE_ISO_DISK=/dev/vda
  gates_check_disk /dev/vda && fail "disco del ISO segun cmdline"
  FAKE_ISO_DISK=""
  FAKE_MOUNTS[/dev/vda]=/run/archiso/bootmnt
  gates_check_disk /dev/vda && fail "montado"
  assert_contains "$GATE_REASON" "/run/archiso/bootmnt"
  FAKE_MOUNTS=()
  FAKE_SWAPS="/dev/vda2"
  gates_check_disk /dev/vda && fail "swap"
  FAKE_SWAPS="/dev/vdb2"
  gates_check_disk /dev/vda || fail "swap en otro disco no molesta"
  FAKE_SWAPS=""
  FAKE_FSTYPES[/dev/vdb]=iso9660
  gates_check_disk /dev/vdb && fail "iso9660"
  assert_contains "$GATE_REASON" "iso9660"
  return 0
}

test_puerta_4_falla_cerrado() {
  local what
  for what in mountpoints fstypes names swaps; do
    FAKE_FAIL=" $what "
    gates_check_disk /dev/vda && fail "$what sin consultar debia fallar"
    assert_contains "$GATE_REASON" "No se pudo comprobar"
  done
  return 0
}

test_puerta_4_particiones() {
  gates_check_partition /dev/vda1 || fail "particion valida: $GATE_REASON"
  gates_check_partition /dev/vda && fail "un disco no es una particion"
  assert_contains "$GATE_REASON" "no es una partición"
  FAKE_ISO_DISK=/dev/vdb
  gates_check_partition /dev/vdb1 && fail "particion en el disco del ISO"
  assert_contains "$GATE_REASON" "arrancó el ISO"
  FAKE_ISO_DISK=/dev/sr0 FAKE_FAIL=" parent "
  gates_check_partition /dev/vda1 && fail "sin poder ver el disco padre debia fallar"
  return 0
}

test_puerta_5_confirmacion() {
  gates_check_wipe_confirmed 0 /dev/vda /dev/vdb1 || fail "virtio pasa en headless"
  gates_check_wipe_confirmed 0 /dev/nvme0n1 && fail "nvme sin confirmar"
  assert_eq "$GATE_NUMBER" 5
  assert_contains "$GATE_REASON" "OARPY_I_KNOW_THIS_WIPES=/dev/nvme0n1"
  FAKE_ENV[OARPY_I_KNOW_THIS_WIPES]="/dev/nvme0n1 /dev/sda1"
  gates_check_wipe_confirmed 0 /dev/nvme0n1 /dev/sda1 || fail "ambos confirmados por entorno"
  gates_check_wipe_confirmed 0 /dev/nvme0n1 /dev/sda2 && fail "sda2 no confirmado"
  FAKE_ENV=()
  gates_check_wipe_confirmed 1 /dev/nvme0n1 /dev/sda1 || fail "confirmado en la TUI"
}

test_destino_manual_con_home() {
  state_for arch
  S_PARTITION_MODE=manual S_ESP=/dev/nvme0n1p1 S_ROOT=/dev/nvme0n1p2 S_HOME=/dev/sda1 S_FORMAT_ESP=0 S_FORMAT_HOME=0
  gates_check_targets 1 || fail "$GATE_REASON"
  gates_check_targets 0 && fail "headless sin entorno: la raiz nvme no esta confirmada"
  assert_contains "$GATE_REASON" "/dev/nvme0n1p2"
  assert_not_contains "$GATE_REASON" "/dev/sda1"
  FAKE_ENV[OARPY_I_KNOW_THIS_WIPES]=/dev/nvme0n1p2
  gates_check_targets 0 || fail "la ESP y /home no se formatean: solo hace falta la raiz ($GATE_REASON)"
}

test_destino_canonico_y_home_en_disco_borrado() {
  state_for arch
  FAKE_REALPATH[/dev/disk/by-id/x]=/dev/vdb
  S_DISK=/dev/disk/by-id/x
  gates_check_targets 1 || fail "$GATE_REASON"
  assert_eq "$S_DISK" /dev/vdb "el estado queda con la ruta canonica"
  FAKE_REALPATH[/dev/disk/by-label/home]=/dev/vdb1
  S_HOME=/dev/disk/by-label/home
  gates_check_targets 1 && fail "/home en el disco que se borra"
  assert_contains "$GATE_REASON" "disco que se borra"
  return 0
}

test_probe_real_falla_en_este_host() {
  (
    source "$OARPY_ROOT/lib/gates.sh"
    [[ -d /run/archiso ]] && skip "este host parece el ISO live"
    gates_check_environment && fail "el host no es el ISO live"
    assert_eq "$GATE_NUMBER" 1
  )
}
