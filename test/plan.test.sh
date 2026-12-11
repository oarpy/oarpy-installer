# shellcheck shell=bash
# Plan de instalacion (lib/plan.sh): orden de fases, repos por flavor, secretos y particiones.

test_fases_en_orden() {
  state_for arch
  plan_generate
  local joined last="" phase
  for phase in "${PLAN_PHASE[@]}"; do [[ $phase != "$last" ]] && joined+="$phase " && last=$phase; done
  assert_eq "$joined" "storage repos pacstrap chroot shell close "
  assert_eq "${PLAN_CMD[-1]}" "reboot"
  assert_eq "${PLAN_CMD[$(plan_index '^arch-chroot /mnt$')]}" "arch-chroot /mnt"
}

test_nada_desmonta_antes_de_la_shell() {
  state_for cachyos
  S_LUKS=1
  plan_generate
  local shell umount
  shell=$(plan_index '^arch-chroot /mnt$')
  umount=$(plan_index '^umount -R /mnt$')
  ((umount > shell)) || fail "umount antes de la shell"
  assert_eq "${PLAN_CMD[$((umount + 1))]}" "cryptsetup close cryptroot"
}

test_la_contrasena_nunca_esta_en_un_comando() {
  local luks i joined
  for luks in 0 1; do
    state_for arch
    S_LUKS=$luks
    plan_generate
    for i in "${!PLAN_CMD[@]}"; do assert_not_contains "${PLAN_CMD[$i]}" "$TEST_PASSWORD"; done
    local -a secret=()
    for i in "${!PLAN_CMD[@]}"; do [[ -n ${PLAN_SECRET[$i]} ]] && secret+=("${PLAN_CMD[$i]}"); done
    joined=$(join_by "|" "${secret[@]}")
    if ((luks)); then
      assert_eq "$joined" "cryptsetup luksFormat --type luks2 --batch-mode --key-file=- /dev/vda2|cryptsetup open --key-file=- /dev/vda2 cryptroot|arch-chroot /mnt chpasswd"
    else
      assert_eq "$joined" "arch-chroot /mnt chpasswd"
    fi
    i=$(plan_index 'chpasswd$')
    assert_eq "$(stdin_for "$i" "$TEST_PASSWORD"; printf x)" "ana:$TEST_PASSWORD"$'\n'x
    assert_eq "$(display_command "$i")" "printf %s 'ana:<contraseña>' | arch-chroot /mnt chpasswd"
    stdin_for 0 x >/dev/null && fail "el paso 0 no usa stdin"
  done
  return 0
}

test_stdin_respeta_caracteres_especiales() {
  state_for arch
  plan_generate
  local i pw='a&b\c$d*e'"'"'f{password}'
  i=$(plan_index 'chpasswd$')
  assert_eq "$(stdin_for "$i" "$pw"; printf x)" "ana:$pw"$'\n'x
}

test_luks_sin_salto_de_linea() {
  state_for arch
  S_LUKS=1
  plan_generate
  local i
  i=$(plan_index 'luksFormat')
  assert_eq "$(stdin_for "$i" "$TEST_PASSWORD"; printf x)" "${TEST_PASSWORD}x"
  assert_match "$(plan_cmd 'HOOKS=')" 'encrypt filesystems'
}

test_cada_comando_es_bash_valido() {
  local flavor luks bl mode home
  for flavor in arch cachyos omarchy endeavouros; do
    for luks in 0 1; do
      for bl in systemd-boot grub; do
        for mode in wipe manual; do
          for home in "" /dev/vdb1; do
            state_for "$flavor"
            S_LUKS=$luks S_BOOTLOADER=$bl S_PARTITION_MODE=$mode S_ESP=/dev/sda1 S_ROOT=/dev/nvme0n1p2 S_HOME=$home S_FORMAT_HOME=0 S_FORMAT_ESP=0
            S_KERNEL_PARAMS=("console=ttyS0,115200")
            plan_generate
            local i
            for i in "${!PLAN_CMD[@]}"; do
              [[ ${PLAN_PHASE[$i]} == shell ]] && continue
              bash -n -c "${PLAN_CMD[$i]}" 2>/dev/null || fail "$flavor $mode ${PLAN_DESC[$i]}: ${PLAN_CMD[$i]}"
            done
          done
        done
      done
    done
  done
}

test_cachyos_repos_antes_de_core_y_bootstrap() {
  state_for cachyos
  plan_generate
  local recv first_u last_u restore write
  recv=$(plan_index 'recv-keys F3B607488DB35A47 --keyserver keyserver.ubuntu.com')
  first_u=$(plan_index 'pacman -U')
  restore=$(plan_index '^cp -f /etc/pacman.conf.oarpy-base /etc/pacman.conf && rm -f /etc/pacman.conf.pacnew$')
  write=$(plan_index 'oarpy-repos.conf$')
  ((recv < first_u && first_u < restore && restore < write)) || fail "orden key/bootstrap/restore/repos: $recv $first_u $restore $write"
  assert_contains "$(plan_cmd '^sed -i .*core')" "/i Include = /etc/pacman.d/oarpy-repos.conf"
  assert_contains "${PLAN_CMD[$write]}" "'[cachyos-v3]' 'Include = /etc/pacman.d/cachyos-v3-mirrorlist' '' '[cachyos-core-v3]'"
  assert_contains "$(plan_cmd '^pacstrap')" "linux-cachyos"
  local n=0 i
  for i in "${!PLAN_CMD[@]}"; do [[ ${PLAN_CMD[$i]} == *"pacman -U --noconfirm"* ]] && n=$((n + 1)); done
  assert_eq "$n" 5 "paquetes de bootstrap"
}

test_cachyos_nivel_de_cpu_cambia_repos() {
  state_for cachyos AuthenticAMD v4
  plan_generate
  assert_contains "$(plan_cmd 'oarpy-repos.conf$')" "[cachyos-v4]"
  assert_not_contains "$(plan_cmd 'oarpy-repos.conf$')" "[cachyos-v3]"
  state_for cachyos AuthenticAMD v2
  plan_generate
  assert_contains "$(plan_cmd 'Tu CPU no soporta')" "exit 1"
  assert_eq "$(plan_index 'oarpy-repos.conf$')" -1
  assert_eq "$(state_validate "$STEP_REPOS")" "$CPU_UNSUPPORTED_MESSAGE"
}

test_omarchy_al_final_y_keyring_despues_de_syy() {
  state_for omarchy
  plan_generate
  assert_contains "$(plan_cmd '>> /etc/pacman.conf$')" "printf '\\nInclude = %s\\n' /etc/pacman.d/oarpy-repos.conf"
  assert_eq "$(plan_index 'Architecture')" -1
  local syy keyring
  syy=$(plan_index '^pacman -Syy$')
  keyring=$(plan_index '^pacman -S --noconfirm --needed omarchy-keyring$')
  ((keyring > syy)) || fail "omarchy-keyring antes de -Syy"
  assert_contains "$(plan_cmd 'recv-keys')" "40DFB630FF42BCFFB047046CF0134EE680CAC571 --keyserver keys.openpgp.org"
  assert_contains "$(plan_cmd '^pacstrap')" "omarchy-keyring"
  assert_not_contains "$(plan_cmd '^pacstrap')" " omarchy "
}

test_archlinux_keyring_primero_en_todos_los_flavors() {
  local flavor refresh other
  for flavor in arch cachyos omarchy endeavouros; do
    state_for "$flavor"
    plan_generate
    refresh=$(plan_index '^pacman -Sy --noconfirm archlinux-keyring$')
    ((refresh >= 0)) || fail "$flavor sin refresco de archlinux-keyring"
    for other in 'recv-keys' 'pacman -U ' 'oarpy-repos.conf' '^pacman -Syy?$' 'populate archlinux'; do
      local at
      at=$(plan_index "$other")
      ((at < 0 || refresh < at)) || fail "$flavor: keyring despues de $other"
    done
  done
}

test_arch_no_toca_pacman_conf() {
  state_for arch
  plan_generate
  assert_eq "$(plan_index 'pacman-conf|oarpy-base|oarpy-repos')" -1
  assert_eq "$(plan_cmd '^pacman -Sy$')" "pacman -Sy"
}

test_microcode_por_vendor() {
  state_for arch AuthenticAMD
  plan_generate
  assert_contains "$(plan_cmd 'entries/oarpy.conf')" '"initrd /amd-ucode.img" "initrd /initramfs-linux.img"'
  state_for arch GenuineIntel
  plan_generate
  assert_contains "$(plan_cmd 'entries/oarpy.conf')" "intel-ucode.img"
  state_for arch ""
  plan_generate
  assert_not_contains "$(plan_cmd 'entries/oarpy.conf')" "ucode"
  assert_not_contains "$(plan_cmd '^pacstrap')" "ucode"
}

test_kernel_params_y_grub() {
  state_for arch
  S_KERNEL_PARAMS=("console=ttyS0,115200" loglevel=7)
  plan_generate
  assert_contains "$(plan_cmd 'entries/oarpy.conf')" '"options root=UUID=$(blkid -s UUID -o value /dev/vda2) rw console=ttyS0,115200 loglevel=7"'
  state_for arch
  S_BOOTLOADER=grub S_KERNEL_PARAMS=(console=ttyS0)
  plan_generate
  assert_contains "$(plan_cmd 'GRUB_CMDLINE_LINUX')" 'GRUB_CMDLINE_LINUX=\"console=ttyS0\"'
  assert_contains "$(plan_cmd 'grub-install')" "--removable"
  (($(plan_index 'bootctl') < 0)) || fail "GRUB no usa bootctl"
}

test_nvme_numera_con_p() {
  state_for arch
  S_DISK=/dev/nvme0n1
  plan_generate
  assert_eq "$(plan_cmd '^mkfs.fat')" "mkfs.fat -F32 /dev/nvme0n1p1"
  assert_eq "$(plan_cmd '^mkfs.ext4')" "mkfs.ext4 -F /dev/nvme0n1p2"
}

test_wipe_con_home_en_otro_disco() {
  state_for arch
  S_DISK=/dev/nvme0n1 S_HOME=/dev/sda1 S_FORMAT_HOME=1
  plan_generate
  local fmt_root fmt_home mount_root mount_home
  fmt_root=$(plan_index '^mkfs.ext4 -F /dev/nvme0n1p2$')
  fmt_home=$(plan_index '^mkfs.ext4 -F /dev/sda1$')
  mount_root=$(plan_index '^mount /dev/nvme0n1p2 /mnt$')
  mount_home=$(plan_index '^mount --mkdir /dev/sda1 /mnt/home$')
  ((fmt_root < fmt_home && fmt_home < mount_root && mount_root < mount_home)) || fail "orden: $fmt_root $fmt_home $mount_root $mount_home"
  ((mount_home < $(plan_index 'genfstab'))) || fail "/home montado despues de genfstab"
  assert_eq "$(plan_index 'sgdisk.*sda')" -1 "el disco de /home no se reparticiona"
  assert_eq "$(state_validate "$STEP_DISK")" ""
}

test_home_conservado_no_se_formatea() {
  state_for arch
  S_DISK=/dev/nvme0n1 S_HOME=/dev/sda1 S_FORMAT_HOME=0
  plan_generate
  assert_eq "$(plan_index 'mkfs.* /dev/sda1')" -1
  assert_contains "$(plan_cmd 'blkid -s TYPE -o value /dev/sda1')" "no tiene un sistema de archivos"
  assert_contains "$(plan_cmd 'chown -R')" "if [ -d /mnt/home/ana ]; then arch-chroot /mnt chown -R 'ana': /home/ana; fi"
  (($(plan_index 'chown -R') > $(plan_index 'useradd'))) || fail "chown antes de useradd"
}

test_manual_usa_las_particiones_elegidas() {
  state_for arch
  S_PARTITION_MODE=manual S_ESP=/dev/sda1 S_ROOT=/dev/nvme0n1p2 S_HOME=/dev/sdb1 S_FORMAT_ESP=0 S_FORMAT_HOME=1 S_LUKS=1
  plan_generate
  assert_eq "$(plan_index 'sgdisk|wipefs|partprobe')" -1 "manual no toca tablas de particiones"
  assert_eq "$(plan_index '^mkfs.fat')" -1 "la ESP se reusa"
  assert_contains "$(plan_cmd 'blkid -s TYPE -o value /dev/sda1')" '= vfat ]'
  assert_eq "$(plan_cmd 'luksFormat')" "cryptsetup luksFormat --type luks2 --batch-mode --key-file=- /dev/nvme0n1p2"
  assert_eq "$(plan_cmd '^mkfs.ext4 -F /dev/mapper')" "mkfs.ext4 -F /dev/mapper/cryptroot"
  assert_eq "$(plan_cmd '^mkfs.ext4 -F /dev/sdb1')" "mkfs.ext4 -F /dev/sdb1"
  assert_eq "$(plan_cmd 'umask=0077')" "mount --mkdir -o umask=0077 /dev/sda1 /mnt/boot"
  assert_contains "$(plan_cmd 'entries/oarpy.conf')" "cryptdevice=UUID=\$(blkid -s UUID -o value /dev/nvme0n1p2):cryptroot"
  S_FORMAT_ESP=1
  plan_generate
  assert_eq "$(plan_cmd '^mkfs.fat')" "mkfs.fat -F32 /dev/sda1"
  local -a wipes
  mapfile -t wipes < <(state_wipe_targets)
  assert_eq "${wipes[*]}" "/dev/sda1 /dev/nvme0n1p2 /dev/sdb1"
}

test_validacion_del_destino() {
  state_for arch
  S_DISK=/dev/nvme0n1 S_HOME=/dev/nvme0n1p3
  assert_contains "$(state_validate "$STEP_DISK")" "está en el disco que se borra"
  S_PARTITION_MODE=manual S_ESP="" S_ROOT="" S_HOME=""
  assert_eq "$(state_validate "$STEP_DISK")" "Elegí la partición EFI (ESP)."
  S_ESP=/dev/sda1
  assert_eq "$(state_validate "$STEP_DISK")" "Elegí la partición para la raíz (/)."
  S_ROOT=/dev/sda1
  assert_contains "$(state_validate "$STEP_DISK")" "distintas"
  S_ROOT=/dev/nvme0n1p2 S_HOME=/dev/nvme0n1p2
  assert_contains "$(state_validate "$STEP_DISK")" "/home tiene que ir"
  S_HOME='/dev/sda;rm'
  assert_contains "$(state_validate "$STEP_DISK")" "inválida"
  S_HOME=/dev/sdb1
  assert_eq "$(state_validate "$STEP_DISK")" ""
  assert_eq "$(partition_disk /dev/nvme0n1p3)" /dev/nvme0n1
  assert_eq "$(partition_disk /dev/sda12)" /dev/sda
  assert_eq "$(partition_disk /dev/mmcblk0p1)" /dev/mmcblk0
}

test_bootstrap_falla_claro_sin_coincidencias() {
  local dir cmd out
  dir=$(mktemp -d)
  cmd=$(bootstrap_command https://mirror.example/repo/ cachyos-keyring)
  printf '#!/bin/sh\necho %s\n' "'<a href=\"otro-1-1-any.pkg.tar.zst\">x</a>'" >"$dir/curl"
  printf '#!/bin/sh\necho "PACMAN $*"\n' >"$dir/pacman"
  chmod +x "$dir/curl" "$dir/pacman"
  out=$(PATH="$dir:$PATH" bash -euo pipefail -c "$cmd" 2>&1) && fail "debia fallar"
  assert_contains "$out" "No se encontró cachyos-keyring en https://mirror.example/repo/"
  assert_not_contains "$out" "PACMAN"
  printf '#!/bin/sh\necho %s\n' "'<a href=\"cachyos-keyring-1-1-any.pkg.tar.zst\">a</a> <a href=\"cachyos-keyring-20240331-1-any.pkg.tar.zst\">b</a>'" >"$dir/curl"
  out=$(PATH="$dir:$PATH" bash -euo pipefail -c "$cmd" 2>&1) || fail "debia instalar: $out"
  assert_eq "$out" "PACMAN -U --noconfirm https://mirror.example/repo/cachyos-keyring-20240331-1-any.pkg.tar.zst"
  printf '#!/bin/sh\nexit 22\n' >"$dir/curl"
  PATH="$dir:$PATH" bash -euo pipefail -c "$cmd" >/dev/null 2>&1 && fail "curl fallido debia cortar"
  rm -rf "$dir"
}

# Sandbox: corre los comandos del plan contra un pacman.conf falso (sin pacman real).
_sandbox() {
  SB=$(mktemp -d)
  mkdir -p "$SB/pacman.d" "$SB/bin"
  printf '%s\n' "[options]" "#Architecture = auto" "" "[core]" "Include = /etc/pacman.d/mirrorlist" "" "[extra]" "Include = /etc/pacman.d/mirrorlist" "" >"$SB/pacman.conf"
  cat >"$SB/bin/pacman-conf" <<EOF
#!/bin/bash
list() { while IFS= read -r l; do case "\$l" in "[options]") ;; "["*"]") n=\${l#[}; echo "\${n%]}";; "Include = "*) f=\${l#Include = }; [ -f "\$f" ] && list "\$f";; esac; done < "\$1"; }
list $SB/pacman.conf
EOF
  chmod +x "$SB/bin/pacman-conf"
}
_sb_run() { PATH="$SB/bin:$PATH" bash -euo pipefail -c "${1//\/etc\/pacman./$SB/pacman.}" 2>&1; }

test_ediciones_de_pacman_conf_y_asserts() {
  local flavor want desc i out
  for flavor in cachyos omarchy; do
    _sandbox
    state_for "$flavor"
    plan_generate
    for desc in '^Escribir los repos' '^Incluirlos' '^Verificar que pacman.conf incluye' '^Ajustar Architecture' '^Verificar Architecture' '^Verificar que los repos quedaron'; do
      i=$(plan_index_desc "$desc")
      ((i >= 0)) || continue
      out=$(_sb_run "${PLAN_CMD[$i]}") || fail "$flavor ${PLAN_DESC[$i]}: $out"
    done
    if [[ $flavor == cachyos ]]; then want="cachyos-v3 cachyos-core-v3 cachyos-extra-v3 cachyos core extra"; else want="core extra omarchy"; fi
    assert_eq "$(PATH="$SB/bin:$PATH" pacman-conf --repo-list | tr '\n' ' ')" "$want "
    rm -rf "$SB"
  done
}

test_los_asserts_fallan_si_la_edicion_no_se_aplico() {
  _sandbox
  state_for cachyos
  plan_generate
  local include arch order out
  include=${PLAN_CMD[$(plan_index_desc '^Verificar que pacman.conf incluye')]}
  arch=${PLAN_CMD[$(plan_index_desc '^Verificar Architecture')]}
  order=${PLAN_CMD[$(plan_index_desc '^Verificar que los repos quedaron')]}
  out=$(_sb_run "$include") && fail "include debia fallar"
  assert_match "$out" "no incluye .*oarpy-repos.conf.*no se aplicó"
  out=$(_sb_run "$arch") && fail "architecture debia fallar"
  out=$(_sb_run "$order") && fail "orden debia fallar"
  assert_contains "$out" "repos esperados en este orden: cachyos-v3 cachyos-core-v3 cachyos-extra-v3 cachyos core. Orden real: core extra"
  printf '[cachyos-v3]\n[cachyos-core-v3]\n[cachyos-extra-v3]\n[cachyos]\n' >"$SB/pacman.d/oarpy-repos.conf"
  printf '[core]\n[extra]\nInclude = %s\n' "$SB/pacman.d/oarpy-repos.conf" >"$SB/pacman.conf"
  out=$(_sb_run "$order") && fail "orden incorrecto debia fallar"
  assert_contains "$out" "Orden real: core extra cachyos-v3"
  printf 'Include = %s\n[core]\n[extra]\n' "$SB/pacman.d/oarpy-repos.conf" >"$SB/pacman.conf"
  _sb_run "$order" >/dev/null || fail "orden correcto debia pasar"
  printf '#!/bin/sh\nexit 1\n' >"$SB/bin/pacman-conf"
  out=$(_sb_run "$order") && fail "pacman-conf roto debia fallar"
  assert_contains "$out" "pacman-conf --repo-list falló"
  rm -rf "$SB"
}

test_snapshot_y_restauracion_de_pacman_conf() {
  _sandbox
  state_for cachyos
  plan_generate
  local save restore base
  save=${PLAN_CMD[$(plan_index_desc '^Guardar una copia')]}
  restore=${PLAN_CMD[$(plan_index_desc '^Restaurar el pacman.conf')]}
  base=$(<"$SB/pacman.conf")
  _sb_run "$save" >/dev/null || fail "snapshot"
  printf '[options]\n# pisado\n' >"$SB/pacman.conf"
  : >"$SB/pacman.conf.pacnew"
  _sb_run "$save" >/dev/null || fail "segundo snapshot"
  assert_eq "$(<"$SB/pacman.conf.oarpy-base")" "$base" "un rerun no guarda el conf pisado"
  _sb_run "$restore" >/dev/null || fail "restore"
  assert_eq "$(<"$SB/pacman.conf")" "$base"
  [[ -e $SB/pacman.conf.pacnew ]] && fail "quedo el .pacnew"
  rm -rf "$SB"
}
