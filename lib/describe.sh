# shellcheck shell=bash
# Textos descriptivos (sin dibujar) de las pantallas Repositorios y Resumen y de --headless.

# Detalle de los repos del flavor cargado, una linea por renglon.
repo_lines() {
  local -a repos
  local i where m_pkgs key note
  mapfile -t repos < <(flavor_effective_repo_indexes "$S_CPU_LEVEL")
  echo "Repos de $F_NAME:"
  flavor_uses_official_fallback && echo "  (sin repos propios: se usan solo core y extra de Arch)"
  for i in "${repos[@]}"; do
    if [[ -n ${F_REPO_INCLUDES[$i]} ]]; then where="-> ${F_REPO_INCLUDES[$i]##*/}"; else where="Server ${F_REPO_SERVERS[$i]}"; fi
    [[ -n ${F_REPO_SIGLEVELS[$i]} ]] && where+=" (SigLevel ${F_REPO_SIGLEVELS[$i]})"
    echo "  [${F_REPO_NAMES[$i]}] $where"
  done
  if ((${#repos[@]})); then
    if [[ $F_PLACEMENT == before-core ]]; then
      echo "  Ubicación: ANTES de [core] (tienen prioridad sobre Arch)"
    else
      echo "  Ubicación: AL FINAL de pacman.conf, después de core/extra/multilib (solo aportan lo que Arch no tiene)"
    fi
    [[ -n $F_ARCHITECTURE ]] && echo "  Architecture = $F_ARCHITECTURE"
  elif ((F_HAS_CPU_LEVELS)); then
    echo "  (sin repos: tu nivel de CPU no está soportado por este flavor)"
  fi
  echo "  [core] y [extra] de Arch siempre quedan en su lugar"
  echo
  echo "Keyring:"
  local keyring
  keyring=$(join_by ", " "${F_KEYRING_PACKAGES[@]}")
  echo "  paquetes: ${keyring:--}"
  for key in "${F_KEY_IDS[@]}"; do echo "  key: $key"; done
  ((${#F_KEY_IDS[@]})) || echo "  keys: ninguna extra"
  echo
  echo "Mirrorlist:"
  m_pkgs=$(join_by ", " "${F_MIRRORLIST_PACKAGES[@]}")
  [[ -n $m_pkgs ]] && echo "  paquetes: $m_pkgs"
  [[ -n $F_MIRRORLIST_URL ]] && echo "  url: $F_MIRRORLIST_URL"
  [[ -z $m_pkgs && -z $F_MIRRORLIST_URL ]] && echo "  la oficial de Arch (reflector)"
  if ((F_HAS_BOOTSTRAP)); then
    echo
    echo "Bootstrap (pacman -U, versión resuelta del listado de $F_BOOTSTRAP_DIR):"
    echo "  $(join_by ", " "${F_BOOTSTRAP_PACKAGES[@]}")"
  fi
  if ((${#F_NOTES[@]})); then
    echo
    echo "Notas:"
    for note in "${F_NOTES[@]}"; do echo "  - $note"; done
  fi
}

cpu_summary() {
  if ((!S_CPU_DETECTED)); then
    echo "CPU: no se pudo leer /proc/cpuinfo (se asume nivel base)"
  else
    echo "CPU detectada: ${CPU_LEVEL_LABELS[$S_DETECTED_CPU_LEVEL]}"
  fi
}

# Resumen de lo elegido y el plan completo (sin secretos). Necesita plan_generate.
summary_lines() {
  local repos packages level="" phase i n=0 luks="" esp home
  local -a list
  state_targets
  ((S_LUKS)) && luks=", cifrada con LUKS2"
  ((F_HAS_CPU_LEVELS)) && level="   Nivel de CPU: $S_CPU_LEVEL"
  mapfile -t list < <(flavor_effective_repo_names "$S_CPU_LEVEL")
  repos=$(join_by ", " "${list[@]}")
  mapfile -t list < <(final_packages)
  packages=$(join_by " " "${list[@]}")
  echo "== Lo que elegiste =="
  echo "Idioma: $S_LOCALE   Teclado: $S_KEYMAP"
  echo "Zona horaria: $S_TIMEZONE"
  if [[ $S_PARTITION_MODE == wipe ]]; then
    echo "Disco: $S_DISK  (se BORRA entero: ESP $T_ESP + raíz $T_ROOT$luks)"
  else
    if ((S_FORMAT_ESP)); then esp="se formatea"; else esp="se reusa sin formatear"; fi
    echo "ESP: $T_ESP  ($esp)   Raíz: $T_ROOT  (se formatea en ext4$luks)"
  fi
  if [[ -z $S_HOME ]]; then
    echo "/home: dentro de la raíz"
  else
    if ((S_FORMAT_HOME)); then home="se formatea en ext4"; else home="se conservan los datos"; fi
    echo "/home: $S_HOME  ($home, sin cifrar)"
  fi
  echo "Bootloader: $S_BOOTLOADER"
  echo "Usuario: $S_USERNAME   Equipo: $S_HOSTNAME   Contraseña: definida"
  echo "Flavor: $F_NAME$level"
  echo "Kernel: $F_KERNEL"
  echo "Repos: ${repos:-solo oficiales de Arch}"
  echo "Paquetes: $packages"
  echo "Final: shell en el chroot (arch-chroot /mnt) para instalar tu repo de UI a mano"
  echo
  echo "== Plan de comandos (${#PLAN_CMD[@]} pasos, solo texto) =="
  for phase in "${PHASES[@]}"; do
    echo
    echo "-- ${PHASE_LABELS[$phase]} --"
    for i in "${!PLAN_CMD[@]}"; do
      [[ ${PLAN_PHASE[$i]} == "$phase" ]] || continue
      n=$((n + 1))
      echo "$n. ${PLAN_DESC[$i]}"
      echo "   \$ $(display_command "$i")"
    done
  done
}
