# shellcheck shell=bash
# tools/repo-check.sh: la reescritura a la raiz temporal (sin red).

_load_repo_check() { source "$OARPY_ROOT/tools/repo-check.sh"; }
ROOT_TMP=/proj/tmp/repo-check/x

test_reescribe_etc_incluido_el_contenido_del_sed() {
  _load_repo_check
  assert_eq "$(rewrite_to_root "sed -i '/^\\[core\\]/i Include = /etc/pacman.d/oarpy-repos.conf' /etc/pacman.conf" "$ROOT_TMP")" \
    "sed -i '/^\\[core\\]/i Include = $ROOT_TMP/etc/pacman.d/oarpy-repos.conf' $ROOT_TMP/etc/pacman.conf"
}

test_no_confunde_urls_ni_el_i_de_sed() {
  _load_repo_check
  (rewrite_to_root "printf '%s\\n' 'Server = https://pkgs.omarchy.org/stable/\$arch' > /etc/pacman.d/x" "$ROOT_TMP" >/dev/null) || fail "URL tomada como ruta"
}

test_aborta_ante_prohibidos_o_rutas_afuera() {
  _load_repo_check
  local cmd
  for cmd in "pacman -U x" "pacman-key --init" "pacstrap /mnt" "mount /dev/x /mnt" "sgdisk -Z /dev/x" "mkfs.ext4 /dev/x" "arch-chroot /mnt" "sudo ls"; do
    (rewrite_to_root "$cmd" "$ROOT_TMP" >/dev/null 2>&1) && fail "no aborto: $cmd"
    assert_contains "$( (rewrite_to_root "$cmd" "$ROOT_TMP") 2>&1)" "prohibido"
  done
  assert_contains "$( (rewrite_to_root "cp a /var/lib/pacman/x" "$ROOT_TMP") 2>&1)" "fuera de la raiz"
  assert_contains "$( (rewrite_to_root "cat /home/user/file" "$ROOT_TMP") 2>&1)" "fuera de la raiz"
}
