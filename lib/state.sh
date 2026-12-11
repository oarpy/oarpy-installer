# shellcheck shell=bash
# Estado del asistente (variables S_*), pasos y validacion. La vista (lib/ui.sh) solo lee y escribe
# estas variables; la logica pura (plan, validacion) no depende de la terminal.
#
# Destino de la instalacion:
#   S_PARTITION_MODE=wipe    se borra S_DISK entero: ESP de 1 GiB (particion 1) + raiz (particion 2)
#   S_PARTITION_MODE=manual  particiones existentes: S_ESP (FAT32), S_ROOT (se formatea en ext4)
#   S_HOME (opcional, ambos modos): particion para /home, en cualquier otro disco; S_FORMAT_HOME=1 la
#   formatea en ext4, 0 la conserva (con sus datos). En manual, S_FORMAT_ESP=0 reusa la ESP sin
#   formatearla (arranque dual).

STEPS=(
  "Bienvenida"
  "Idioma y teclado"
  "Zona horaria"
  "Disco y particiones"
  "Usuario"
  "Flavor"
  "Repositorios"
  "Paquetes base"
  "Resumen"
)
STEP_WELCOME=0 STEP_LANGUAGE=1 STEP_TIMEZONE=2 STEP_DISK=3 STEP_USER=4 STEP_FLAVOR=5
STEP_REPOS=6 STEP_PACKAGES=7 STEP_SUMMARY=8

# Paquetes opcionales: valor<TAB>etiqueta. "linux-headers" se traduce a los headers del kernel del flavor.
OPTIONAL_PACKAGES=(
  $'base-devel\tbase-devel (para compilar la UI)'
  $'linux-headers\theaders del kernel (DKMS)'
  $'vim\tvim'
  $'neovim\tneovim'
  $'openssh\topenssh'
  $'htop\thtop'
  $'man-db\tman-db y man-pages'
  $'reflector\treflector'
)

# Valores por defecto. Uso: state_init <nivel_cpu> <vendor> <detectado 0/1> [disco]
state_init() {
  S_LOCALE=es_AR.UTF-8
  S_KEYMAP=la-latin1
  S_TIMEZONE=America/Argentina/Buenos_Aires
  S_DISK=${4:-}
  S_PARTITION_MODE=wipe
  S_ESP=""
  S_ROOT=""
  S_HOME=""
  S_FORMAT_ESP=1
  S_FORMAT_HOME=1
  S_LUKS=0
  S_BOOTLOADER=systemd-boot
  S_USERNAME=""
  S_HOSTNAME=oarpy-arch
  S_PASSWORD=""
  S_PASSWORD_CONFIRM=""
  S_FLAVOR=$DEFAULT_FLAVOR_ID
  S_CPU_LEVEL=$1
  S_DETECTED_CPU_LEVEL=$1
  S_CPU_VENDOR=$2
  S_CPU_DETECTED=$3
  S_OPTIONAL=(base-devel linux-headers)
  S_EXTRA=()
  S_KERNEL_PARAMS=()
}

# Particiones de destino segun el modo: deja T_ESP, T_ROOT (particion de la raiz) y T_ROOT_DEVICE
# (la raiz ya abierta: /dev/mapper/cryptroot con LUKS).
state_targets() {
  if [[ $S_PARTITION_MODE == wipe ]]; then
    T_ESP=$(partition_path "$S_DISK" 1)
    T_ROOT=$(partition_path "$S_DISK" 2)
  else
    T_ESP=$S_ESP
    T_ROOT=$S_ROOT
  fi
  T_ROOT_DEVICE=$T_ROOT
  ((S_LUKS)) && T_ROOT_DEVICE=/dev/mapper/cryptroot
  return 0
}

# Disco entero que contiene una particion, sin procesos: /dev/sda2 -> /dev/sda, /dev/nvme0n1p3 -> /dev/nvme0n1.
partition_disk() {
  local part=$1
  if [[ $part =~ ^(/dev/.*[0-9])p[0-9]+$ ]]; then printf '%s' "${BASH_REMATCH[1]}"
  elif [[ $part =~ ^(/dev/.*[^0-9])[0-9]+$ ]]; then printf '%s' "${BASH_REMATCH[1]}"
  else printf '%s' "$part"; fi
}

# Dispositivos que se BORRAN o formatean (para la confirmacion y la puerta 5), uno por linea.
state_wipe_targets() {
  state_targets
  if [[ $S_PARTITION_MODE == wipe ]]; then
    echo "$S_DISK"
  else
    ((S_FORMAT_ESP)) && echo "$T_ESP"
    echo "$T_ROOT"
  fi
  [[ -n $S_HOME ]] && ((S_FORMAT_HOME)) && echo "$S_HOME"
  return 0
}

# Valida el destino (disco y particiones). Imprime el problema o nada.
_state_validate_targets() {
  local re='^/dev/[A-Za-z0-9_-]+(/[A-Za-z0-9_-]+)*$' p
  if [[ $S_PARTITION_MODE == wipe ]]; then
    if [[ -z $S_DISK ]]; then echo "Elegí un disco para continuar."; return; fi
    [[ $S_DISK =~ $re ]] || { echo "Disco inválido: $S_DISK"; return; }
  elif [[ $S_PARTITION_MODE == manual ]]; then
    if [[ -z $S_ESP ]]; then echo "Elegí la partición EFI (ESP)."; return; fi
    if [[ -z $S_ROOT ]]; then echo "Elegí la partición para la raíz (/)."; return; fi
    for p in "$S_ESP" "$S_ROOT"; do [[ $p =~ $re ]] || { echo "Partición inválida: $p"; return; }; done
    if [[ $S_ESP == "$S_ROOT" ]]; then echo "La ESP y la raíz tienen que ser particiones distintas."; return; fi
  else
    echo "Modo de particionado inválido: $S_PARTITION_MODE"
    return
  fi
  if [[ -n $S_HOME ]]; then
    [[ $S_HOME =~ $re ]] || { echo "Partición inválida para /home: $S_HOME"; return; }
    if [[ $S_PARTITION_MODE == wipe && $(partition_disk "$S_HOME") == "$S_DISK" ]]; then
      echo "La partición de /home ($S_HOME) está en el disco que se borra ($S_DISK): elegí una de otro disco."
      return
    fi
    if [[ $S_PARTITION_MODE == manual ]] && { [[ $S_HOME == "$S_ESP" ]] || [[ $S_HOME == "$S_ROOT" ]]; }; then
      echo "/home tiene que ir en una partición distinta de la ESP y de la raíz."
      return
    fi
  fi
}

# Mensaje de error del paso (vacio si es valido). Necesita el flavor cargado (flavor_load "$S_FLAVOR").
state_validate() {
  local step=$1
  if ((step == STEP_DISK)); then
    _state_validate_targets
    return
  fi
  if ((step == STEP_USER)); then
    local trimmed=${S_USERNAME//[[:space:]]/}
    if [[ -z $trimmed ]]; then echo "El nombre de usuario no puede estar vacío."; return; fi
    if ! [[ $S_USERNAME =~ ^[a-z_][a-z0-9_-]{0,31}$ ]]; then echo "Usuario inválido: minúsculas, números, guion y guion bajo."; return; fi
    trimmed=${S_HOSTNAME//[[:space:]]/}
    if [[ -z $trimmed ]]; then echo "El nombre del equipo no puede estar vacío."; return; fi
    if ! [[ $S_HOSTNAME =~ ^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$ ]]; then echo "Nombre de equipo inválido: letras, números y guion."; return; fi
    if [[ -z $S_PASSWORD ]]; then echo "La contraseña no puede estar vacía."; return; fi
    if [[ $S_PASSWORD != "$S_PASSWORD_CONFIRM" ]]; then echo "Las contraseñas no coinciden."; return; fi
  fi
  if ((step == STEP_REPOS)); then
    if flavor_level_unsupported "$S_CPU_LEVEL"; then echo "$CPU_UNSUPPORTED_MESSAGE"; return; fi
    if ((F_HAS_CPU_LEVELS)) && ! cpu_level_supported "$S_CPU_LEVEL" "$S_DETECTED_CPU_LEVEL"; then
      echo "Tu CPU ($S_DETECTED_CPU_LEVEL) no cumple el nivel $S_CPU_LEVEL: el sistema no arrancaría."
      return
    fi
  fi
}

# Lo que hay que escribir para confirmar el modo real: el path del disco o solo su nombre (vda).
confirmation_matches() {
  local disk=$1 typed=$2
  typed=${typed#"${typed%%[![:space:]]*}"}
  typed=${typed%"${typed##*[![:space:]]}"}
  [[ -n $typed ]] && { [[ $typed == "$disk" ]] || [[ $typed == "${disk#/dev/}" ]]; }
}
