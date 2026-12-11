# shellcheck shell=bash
# Paquetes obligatorios y opcionales (necesita el flavor cargado con flavor_load).

# Obligatorios para un TTY que arranque y pueda clonar tu repo de UI a mano (git), uno por linea.
required_packages() {
  local -a list=(base "$F_KERNEL" linux-firmware networkmanager sudo git nano)
  local ucode
  ucode=$(ucode_package "$S_CPU_VENDOR")
  [[ -n $ucode ]] && list+=("$ucode")
  [[ $S_BOOTLOADER == grub ]] && list+=(grub efibootmgr)
  ((S_LUKS)) && list+=(cryptsetup)
  list+=("${F_EXTRA_PACKAGES[@]}")
  # El sistema instalado necesita el keyring del flavor para actualizarse (omarchy-keyring no esta en
  # extraPackages). Arch oficial ya lo trae como dependencia de pacman.
  flavor_uses_official_fallback || list+=("${F_KEYRING_PACKAGES[@]}")
  unique_lines "${list[@]}"
}

# El paquete de headers depende del flavor: "linux-headers" se traduce al del kernel elegido.
resolve_optional() {
  if [[ $1 == linux-headers ]]; then echo "$F_HEADERS"; else echo "$1"; fi
}

# Opcionales elegidos que existen en OPTIONAL_PACKAGES, uno por linea.
selected_optional() {
  local pkg entry
  for pkg in "${S_OPTIONAL[@]}"; do
    for entry in "${OPTIONAL_PACKAGES[@]}"; do
      [[ ${entry%%$'\t'*} == "$pkg" ]] && { printf '%s\n' "$pkg"; break; }
    done
  done
}

# Lista final para pacstrap: obligatorios + opcionales elegidos + extra, sin repetidos.
final_packages() {
  local -a list required optional
  mapfile -t required < <(required_packages)
  mapfile -t optional < <(selected_optional)
  list=("${required[@]}")
  local pkg
  for pkg in "${optional[@]}"; do list+=("$(resolve_optional "$pkg")"); done
  list+=("${S_EXTRA[@]}")
  unique_lines "${list[@]}"
}
