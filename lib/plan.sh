# shellcheck shell=bash
# Generacion pura del plan de instalacion: (estado S_* + flavor F_*) -> arrays PLAN_*.
# IMPORTANTE: son solo textos. Nada de este archivo ejecuta comandos (eso es lib/execute.sh).
#
# Cada paso i tiene:
#   PLAN_PHASE[i]   storage | repos | pacstrap | chroot | shell | close
#   PLAN_DESC[i]    descripcion
#   PLAN_CMD[i]     comando, SIN secretos: nunca contiene la contraseña
#   PLAN_SECRET[i]  "password" si el paso necesita la contraseña por stdin (el ejecutor la inyecta)
#   PLAN_STDIN[i]   lo que se escribe por stdin; {password} se reemplaza por la contraseña

PHASES=(storage repos pacstrap chroot shell close)
declare -A PHASE_LABELS=(
  [storage]="Particionado, formato y montaje"
  [repos]="Configurar repos en el live"
  [pacstrap]="Instalar base (pacstrap)"
  [chroot]="Configurar el sistema (chroot)"
  [shell]="Shell en el chroot"
  [close]="Cierre"
)

PASSWORD_PLACEHOLDER="<contraseña>"
REPOS_DROPIN=/etc/pacman.d/oarpy-repos.conf
PACMAN_CONF=/etc/pacman.conf
PACMAN_CONF_BASE=/etc/pacman.conf.oarpy-base
CHROOT_SHELL_COMMAND="arch-chroot /mnt"

_plan_add() {
  PLAN_PHASE+=("$1")
  PLAN_DESC+=("$2")
  PLAN_CMD+=("$3")
  PLAN_SECRET+=("${4:-}")
  PLAN_STDIN+=("${5:-}")
}

# Texto exacto del stdin del paso i (vacio y exit 1 si no usa secretos). Solo lo usa el ejecutor.
stdin_for() {
  local i=$1 password=$2 template
  [[ -n ${PLAN_SECRET[$i]} ]] || return 1
  template=${PLAN_STDIN[$i]:-"{password}"}
  printf '%s' "${template/"{password}"/"$password"}"
}

# Comando para mostrar (resumen, simulacion): con stdin secreto, con el marcador <contraseña>.
display_command() {
  local i=$1 shown
  if [[ -z ${PLAN_SECRET[$i]} ]]; then
    printf '%s' "${PLAN_CMD[$i]}"
    return
  fi
  shown=${PLAN_STDIN[$i]:-"{password}"}
  shown=${shown/"{password}"/"$PASSWORD_PLACEHOLDER"}
  shown=${shown%$'\n'}
  printf 'printf %%s %s | %s' "$(sh_quote "$shown")" "${PLAN_CMD[$i]}"
}

# /dev/vda -> /dev/vda2; /dev/nvme0n1 -> /dev/nvme0n1p2
partition_path() {
  if [[ $1 =~ [0-9]$ ]]; then printf '%sp%s' "$1" "$2"; else printf '%s%s' "$1" "$2"; fi
}

_die_cmd() { printf '{ echo %s >&2; exit 1; }' "$(sh_quote "$1")"; }

# Resuelve el archivo actual de un paquete versionado desde el listado del mirror y lo instala.
# Solo construye el texto; nada se ejecuta aqui.
bootstrap_command() {
  local dir=$1 pkg=$2 re fail
  [[ $dir == */ ]] || dir+=/
  re="$pkg-[0-9][^\"<> /]*-(any|x86_64)\\.pkg\\.tar\\.zst"
  # Con pipefail, un grep sin coincidencias hace fallar la asignacion: se corta con un mensaje claro.
  fail=$(sh_quote "No se encontró $pkg en $dir")
  printf 'file=$(curl -fsS %s | grep -oE %s | sort -uV | tail -1) || { echo %s >&2; exit 1; }; pacman -U --noconfirm %s$file' \
    "$dir" "$(sh_quote "$re")" "$fail" "$dir"
}

# Falla si pacman.conf no incluye el drop-in de repos (la edicion no se aplico).
assert_include_command() {
  local conf=${1:-$PACMAN_CONF}
  printf 'grep -q %s %s || %s' "$(sh_quote "^Include = $REPOS_DROPIN\$")" "$conf" \
    "$(_die_cmd "ERROR: $conf no incluye $REPOS_DROPIN: la edicion de pacman.conf no se aplicó.")"
}

# Falla si pacman.conf no tiene `Architecture = <arch>` (descomentada).
assert_architecture_command() {
  local arch=$1 conf=${2:-$PACMAN_CONF}
  printf 'grep -q %s %s || %s' "$(sh_quote "^Architecture = $arch")" "$conf" \
    "$(_die_cmd "ERROR: $conf no tiene \"Architecture = $arch\": la edicion no se aplicó.")"
}

# Falla si `pacman-conf --repo-list` no contiene los repos dados como subsecuencia en ese orden.
assert_repo_order_command() {
  local want message
  want=$(join_by " " "$@")
  message="ERROR: pacman.conf no tiene los repos esperados en este orden: $want. Orden real:"
  printf '%s' "list=\$(pacman-conf --repo-list) || $(_die_cmd "ERROR: pacman-conf --repo-list falló: pacman.conf es inválido."); "
  printf '%s' "printf '%s\\n' \"\$list\" | awk -v want=$(sh_quote "$want") 'BEGIN{n=split(want,w,\" \");i=1} i<=n&&\$0==w[i]{i++} END{exit !(i>n)}' "
  printf '%s' "|| { echo $(sh_quote "$message") \$(printf '%s' \"\$list\" | tr '\\n' ' ') >&2; exit 1; }"
}

# Lineas del bloque de un repo (indice en F_REPO_*).
_repo_block() {
  local i=$1
  printf '%s\n' "[${F_REPO_NAMES[$i]}]"
  [[ -n ${F_REPO_SIGLEVELS[$i]} ]] && printf '%s\n' "SigLevel = ${F_REPO_SIGLEVELS[$i]}"
  if [[ -n ${F_REPO_INCLUDES[$i]} ]]; then
    printf '%s\n' "Include = ${F_REPO_INCLUDES[$i]}"
  else
    printf '%s\n' "Server = ${F_REPO_SERVERS[$i]}"
  fi
}

# Genera el plan en PLAN_*. Necesita el estado (S_*) y el flavor cargado (flavor_load "$S_FLAVOR").
plan_generate() {
  PLAN_PHASE=() PLAN_DESC=() PLAN_CMD=() PLAN_SECRET=() PLAN_STDIN=()
  _plan_storage
  _plan_repos
  _plan_pacstrap
  _plan_chroot
  _plan_add shell "Abre una shell root interactiva en el sistema nuevo para que instales tu repo de UI a mano; al salir (exit) sigue el cierre" "$CHROOT_SHELL_COMMAND"
  _plan_add close "Desmontar todo (recien despues de salir de la shell)" "umount -R /mnt"
  ((S_LUKS)) && _plan_add close "Cerrar el volumen cifrado" "cryptsetup close cryptroot"
  _plan_add close "Reiniciar (se ofrece al terminar)" "reboot"
}

_plan_storage() {
  local disk=$S_DISK
  state_targets
  # Rerun idempotente: un intento anterior pudo dejar /mnt montado o cryptroot abierto.
  _plan_add storage "Limpiar restos de un intento anterior (/mnt y cryptroot)" \
    "umount -R /mnt 2>/dev/null || true; cryptsetup close cryptroot 2>/dev/null || true"
  if [[ $S_PARTITION_MODE == wipe ]]; then
    _plan_add storage "Borrar la tabla de particiones de $disk" "wipefs -af $disk && sgdisk --zap-all $disk"
    _plan_add storage "Crear la particion ESP de 1 GiB" "sgdisk -n1:0:+1G -t1:ef00 -c1:ESP $disk"
    if ((S_LUKS)); then
      _plan_add storage "Crear la particion raiz (tipo LUKS)" "sgdisk -n2:0:0 -t2:8309 -c2:root $disk"
    else
      _plan_add storage "Crear la particion raiz con el resto del disco" "sgdisk -n2:0:0 -t2:8300 -c2:root $disk"
    fi
    _plan_add storage "Releer la tabla de particiones y esperar a udev" "partprobe $disk && udevadm settle"
  fi
  if ((S_LUKS)); then
    # La frase de paso es la contraseña del usuario, por stdin y SIN salto de linea (con --key-file=-
    # cryptsetup lee hasta EOF): asi coincide con lo que se tipea al arrancar.
    _plan_add storage "Cifrar la raiz con LUKS2 (frase de paso = contraseña, por stdin)" \
      "cryptsetup luksFormat --type luks2 --batch-mode --key-file=- $T_ROOT" password
    _plan_add storage "Abrir el volumen cifrado" "cryptsetup open --key-file=- $T_ROOT cryptroot" password
  fi
  if [[ $S_PARTITION_MODE == wipe ]]; then
    _plan_add storage "Formatear la ESP en FAT32" "mkfs.fat -F32 $T_ESP"
  elif ((S_FORMAT_ESP)); then
    _plan_add storage "Formatear la ESP $T_ESP en FAT32 (borra su contenido)" "mkfs.fat -F32 $T_ESP"
  else
    _plan_add storage "Verificar que la ESP $T_ESP es FAT (se reusa sin formatear)" \
      "[ \"\$(blkid -s TYPE -o value $T_ESP)\" = vfat ] || $(_die_cmd "ERROR: $T_ESP no tiene un sistema de archivos FAT: no sirve como ESP sin formatear.")"
  fi
  if [[ $S_PARTITION_MODE == wipe ]]; then
    _plan_add storage "Formatear la raiz en ext4" "mkfs.ext4 -F $T_ROOT_DEVICE"
  else
    _plan_add storage "Formatear la raiz $T_ROOT en ext4" "mkfs.ext4 -F $T_ROOT_DEVICE"
  fi
  if [[ -n $S_HOME ]]; then
    if ((S_FORMAT_HOME)); then
      _plan_add storage "Formatear /home ($S_HOME) en ext4" "mkfs.ext4 -F $S_HOME"
    else
      _plan_add storage "Verificar que /home ($S_HOME) ya tiene un sistema de archivos (se conserva)" \
        "[ -n \"\$(blkid -s TYPE -o value $S_HOME)\" ] || $(_die_cmd "ERROR: $S_HOME no tiene un sistema de archivos: elegí formatearla.")"
    fi
  fi
  _plan_add storage "Montar la raiz en /mnt" "mount $T_ROOT_DEVICE /mnt"
  _plan_add storage "Montar la ESP en /mnt/boot" "mount --mkdir -o umask=0077 $T_ESP /mnt/boot"
  [[ -n $S_HOME ]] && _plan_add storage "Montar /home ($S_HOME) en /mnt/home" "mount --mkdir $S_HOME /mnt/home"
  return 0
}

_plan_repos() {
  local -a repos=() names=() lines=() quoted=()
  local i key cmd keyring
  mapfile -t repos < <(flavor_effective_repo_indexes "$S_CPU_LEVEL")
  for i in "${repos[@]}"; do names+=("${F_REPO_NAMES[$i]}"); done
  # reflector puede tardar o fallar sin red estable: si falla se queda con la mirrorlist del live.
  _plan_add repos "Regenerar la mirrorlist oficial de Arch (si falla, queda la del live)" \
    "systemctl stop reflector.service 2>/dev/null || true; reflector --latest 20 --protocol https --sort rate --download-timeout 10 --save /etc/pacman.d/mirrorlist.oarpy && install -m 644 /etc/pacman.d/mirrorlist.oarpy /etc/pacman.d/mirrorlist || echo 'aviso: reflector falló, se mantiene la mirrorlist del live' >&2"
  # Para TODO flavor y antes de importar keys o instalar nada: el keyring del ISO puede estar vencido.
  _plan_add repos "Actualizar archlinux-keyring en el live (el del ISO puede estar vencido)" "pacman -Sy --noconfirm archlinux-keyring"
  _plan_add repos "Iniciar el keyring del live y cargar las keys de Arch" "pacman-key --init && pacman-key --populate archlinux"
  if flavor_uses_official_fallback; then
    keyring=$(join_by " " "${F_KEYRING_PACKAGES[@]}")
    _plan_add repos "$F_NAME: sin repos propios, se usan solo los oficiales" "pacman -Sy --noconfirm --needed ${keyring:-archlinux-keyring}"
  else
    for key in "${!F_KEY_IDS[@]}"; do
      cmd="pacman-key --recv-keys ${F_KEY_IDS[$key]}"
      [[ -n ${F_KEY_SERVERS[$key]} ]] && cmd+=" --keyserver ${F_KEY_SERVERS[$key]}"
      cmd+=" && pacman-key --lsign-key ${F_KEY_IDS[$key]}"
      _plan_add repos "Importar y firmar la key ${F_KEY_IDS[$key]}" "$cmd"
    done
    if ((${#F_BOOTSTRAP_PACKAGES[@]})); then
      # El `pacman -U` de un paquete del flavor (p. ej. cachyos-keyring/pacman) puede pisar /etc/pacman.conf:
      # se guarda el original (solo la primera vez: un rerun no debe guardar un conf ya editado) y se restaura.
      _plan_add repos "Guardar una copia de pacman.conf antes del bootstrap" "[ -f $PACMAN_CONF_BASE ] || cp -p $PACMAN_CONF $PACMAN_CONF_BASE"
      local pkg
      for pkg in "${F_BOOTSTRAP_PACKAGES[@]}"; do
        _plan_add repos "Instalar $pkg (version actual del listado) en el live" "$(bootstrap_command "$F_BOOTSTRAP_DIR" "$pkg")"
      done
      _plan_add repos "Restaurar el pacman.conf original (el bootstrap pudo reemplazarlo)" "cp -f $PACMAN_CONF_BASE $PACMAN_CONF && rm -f $PACMAN_CONF.pacnew"
    fi
    if [[ -n $F_MIRRORLIST_URL ]]; then
      _plan_add repos "Descargar la mirrorlist del flavor" "curl -fsSL $(sh_quote "$F_MIRRORLIST_URL") -o ${F_MIRRORLIST_FILE:-/etc/pacman.d/$F_ID-mirrorlist}"
    fi
    if ((F_OVERRIDE_ENABLED)); then
      _plan_add repos "Reemplazar la mirrorlist de Arch por la del flavor" "printf '%s\\n' $(sh_quote "Server = $F_OVERRIDE_STABLE") > /etc/pacman.d/mirrorlist"
    fi
    if ((${#repos[@]} == 0)) && ((F_HAS_CPU_LEVELS)); then
      _plan_add repos "BLOQUEADO: tu nivel de CPU no tiene repos en este flavor" "echo $(sh_quote "$CPU_UNSUPPORTED_MESSAGE") >&2 && exit 1"
    fi
    if ((${#repos[@]})); then
      local first=1 line
      for i in "${repos[@]}"; do
        ((first)) || lines+=("")
        first=0
        mapfile -t -O "${#lines[@]}" lines < <(_repo_block "$i")
      done
      for line in "${lines[@]}"; do quoted+=("$(sh_quote "$line")"); done
      _plan_add repos "Escribir los repos de $F_NAME ($(join_by ", " "${names[@]}"))" "printf '%s\\n' $(join_by " " "${quoted[@]}") > $REPOS_DROPIN"
      if [[ $F_PLACEMENT == before-core ]]; then
        _plan_add repos "Incluirlos en pacman.conf antes de [core]" "sed -i '/^\\[core\\]/i Include = $REPOS_DROPIN' /etc/pacman.conf"
      else
        _plan_add repos "Incluirlos al final de pacman.conf (despues de core/extra/multilib)" "printf '\\nInclude = %s\\n' $REPOS_DROPIN >> /etc/pacman.conf"
      fi
      _plan_add repos "Verificar que pacman.conf incluye los repos" "$(assert_include_command "$PACMAN_CONF")"
      if [[ -n $F_ARCHITECTURE ]]; then
        _plan_add repos "Ajustar Architecture = $F_ARCHITECTURE" "sed -i 's/^#\\?Architecture = .*/Architecture = $F_ARCHITECTURE/' /etc/pacman.conf"
        _plan_add repos "Verificar Architecture = $F_ARCHITECTURE" "$(assert_architecture_command "$F_ARCHITECTURE")"
      fi
      if [[ $F_PLACEMENT == before-core ]]; then
        _plan_add repos "Verificar que los repos quedaron en el orden esperado" "$(assert_repo_order_command "${names[@]}" core)"
      else
        _plan_add repos "Verificar que los repos quedaron en el orden esperado" "$(assert_repo_order_command core extra "${names[@]}")"
      fi
    fi
  fi
  if flavor_uses_official_fallback; then
    _plan_add repos "Sincronizar las bases de datos con los repos nuevos" "pacman -Sy"
  else
    _plan_add repos "Sincronizar las bases de datos con los repos nuevos" "pacman -Syy"
    if ((!F_HAS_BOOTSTRAP)) && ((${#F_KEYRING_PACKAGES[@]})); then
      _plan_add repos "Instalar $(join_by ", " "${F_KEYRING_PACKAGES[@]}") desde el repo ya agregado" \
        "pacman -S --noconfirm --needed $(join_by " " "${F_KEYRING_PACKAGES[@]}")"
    fi
  fi
  # pacstrap sin -K usa /mnt/etc/pacman.d/gnupg: se copia el del live (con las keys del flavor ya
  # importadas y firmadas). Antes se cierran gpg-agent/dirmngr para no copiar sockets.
  _plan_add repos "Llevar el keyring (con las keys ya firmadas) al sistema destino" \
    "gpgconf --homedir /etc/pacman.d/gnupg --kill all 2>/dev/null || true; mkdir -p /mnt/etc/pacman.d && cp -a /etc/pacman.d/gnupg /mnt/etc/pacman.d/gnupg && rm -f /mnt/etc/pacman.d/gnupg/S.*"
}

_plan_pacstrap() {
  local -a packages
  mapfile -t packages < <(final_packages)
  _plan_add pacstrap "Instalar la base minima con el kernel $F_KERNEL" "pacstrap -C /etc/pacman.conf /mnt $(join_by " " "${packages[@]}")"
}

_plan_chroot() {
  local chroot="arch-chroot /mnt" root_part root_device user tz=$S_TIMEZONE loc=$S_LOCALE
  state_targets
  root_part=$T_ROOT
  root_device=$T_ROOT_DEVICE
  user=$(sh_quote "$S_USERNAME")
  # pacstrap -C usa el pacman.conf del live pero NO lo copia: sin esto el sistema instalado no
  # tendria los repos del flavor (ni su mirrorlist). Va primero, justo despues de pacstrap.
  if ! flavor_uses_official_fallback; then
    _plan_add chroot "Copiar pacman.conf, repos y mirrorlists del flavor al sistema" \
      "cp /etc/pacman.conf /mnt/etc/pacman.conf && cp /etc/pacman.d/*mirrorlist $REPOS_DROPIN /mnt/etc/pacman.d/"
  fi
  # Sin argumentos pacman-key puebla TODOS los keyrings instalados (archlinux + el del flavor).
  _plan_add chroot "Poblar los keyrings instalados (flavor incluido) en el sistema nuevo" "$chroot pacman-key --populate"
  _plan_add chroot "Generar fstab" "genfstab -U /mnt >> /mnt/etc/fstab"
  _plan_add chroot "Zona horaria" \
    "[ -e /mnt/usr/share/zoneinfo/$tz ] && $chroot ln -sf /usr/share/zoneinfo/$tz /etc/localtime && ($chroot hwclock --systohc || echo 'aviso: sin reloj de hardware, se omite hwclock' >&2)"
  _plan_add chroot "Generar el locale" \
    "sed -i 's/^#$loc /$loc /' /mnt/etc/locale.gen && grep -q '^$loc ' /mnt/etc/locale.gen && $chroot locale-gen"
  _plan_add chroot "Idioma y teclado de la consola" "echo LANG=$loc > /mnt/etc/locale.conf && echo KEYMAP=$S_KEYMAP > /mnt/etc/vconsole.conf"
  _plan_add chroot "Nombre del equipo" "echo $(sh_quote "$S_HOSTNAME") > /mnt/etc/hostname"
  if ((S_LUKS)); then
    _plan_add chroot "Agregar el hook encrypt al initramfs" \
      "sed -i 's/^HOOKS=.*/HOOKS=(base udev autodetect modconf kms keyboard keymap consolefont block encrypt filesystems fsck)/' /mnt/etc/mkinitcpio.conf"
  fi
  _plan_add chroot "Regenerar los initramfs" "$chroot mkinitcpio -P"
  _plan_add chroot "Crear el usuario con sudo" "$chroot useradd -m -G wheel -s /bin/bash $user"
  if [[ -n $S_HOME ]] && ((!S_FORMAT_HOME)); then
    # /home conservado: si ya existia la carpeta del usuario (de otra instalacion) pasa a ser suya.
    _plan_add chroot "Dejar /home/$S_USERNAME (conservado) a nombre del usuario" \
      "if [ -d /mnt/home/$S_USERNAME ]; then $chroot chown -R $user: /home/$S_USERNAME; fi"
  fi
  _plan_add chroot "Poner la contraseña (por stdin, nunca en el plan)" "$chroot chpasswd" password "$S_USERNAME:{password}"$'\n'
  _plan_add chroot "Habilitar sudo para el grupo wheel" \
    "echo '%wheel ALL=(ALL:ALL) ALL' > /mnt/etc/sudoers.d/10-wheel && chmod 440 /mnt/etc/sudoers.d/10-wheel"
  _plan_add chroot "Bloquear la cuenta root" "$chroot passwd -l root"
  _plan_add chroot "Habilitar NetworkManager" "$chroot systemctl enable NetworkManager"

  local params cmdline
  params=$(join_by " " "${S_KERNEL_PARAMS[@]}")
  if ((S_LUKS)); then
    cmdline="cryptdevice=UUID=\$(blkid -s UUID -o value $root_part):cryptroot root=/dev/mapper/cryptroot rw"
  else
    cmdline="root=UUID=\$(blkid -s UUID -o value $root_device) rw"
  fi
  [[ -n $params ]] && cmdline+=" $params"

  if [[ $S_BOOTLOADER == systemd-boot ]]; then
    # El microcode solo se carga si su paquete se instala (mismo criterio que required_packages).
    local ucode entry
    local -a final
    ucode=$(ucode_package "$S_CPU_VENDOR")
    mapfile -t final < <(final_packages)
    if [[ -n $ucode ]] && ! contains "$ucode" "${final[@]}"; then ucode=""; fi
    entry="\"title Arch (oarpy)\" \"linux /vmlinuz-$F_KERNEL\""
    [[ -n $ucode ]] && entry+=" \"initrd /$ucode.img\""
    entry+=" \"initrd /initramfs-$F_KERNEL.img\" \"options $cmdline\""
    _plan_add chroot "Instalar systemd-boot" "$chroot bootctl install"
    _plan_add chroot "Crear la entrada de arranque" \
      "mkdir -p /mnt/boot/loader/entries && printf '%s\\n' $entry > /mnt/boot/loader/entries/oarpy.conf && echo 'default oarpy.conf' > /mnt/boot/loader/loader.conf"
  else
    if ((S_LUKS)); then
      _plan_add chroot "Pasar el cryptdevice a GRUB" "sed -i \"s|^GRUB_CMDLINE_LINUX=.*|GRUB_CMDLINE_LINUX=\\\"$cmdline\\\"|\" /mnt/etc/default/grub"
    elif [[ -n $params ]]; then
      _plan_add chroot "Pasar los parametros del kernel a GRUB" "sed -i \"s|^GRUB_CMDLINE_LINUX=.*|GRUB_CMDLINE_LINUX=\\\"$params\\\"|\" /mnt/etc/default/grub"
    fi
    # La NVRAM puede no persistir (VM): la copia en EFI/BOOT/BOOTX64.EFI garantiza el arranque.
    _plan_add chroot "Instalar GRUB (UEFI), con entrada NVRAM y ademas en la ruta de respaldo (--removable)" \
      "$chroot grub-install --target=x86_64-efi --efi-directory=/boot --bootloader-id=GRUB || echo 'aviso: no se pudo escribir la entrada NVRAM, queda la ruta de respaldo' >&2; $chroot grub-install --target=x86_64-efi --efi-directory=/boot --removable"
    _plan_add chroot "Generar grub.cfg" "$chroot grub-mkconfig -o /boot/grub/grub.cfg"
  fi
}
