# shellcheck shell=bash
# TUI con gum, al estilo del configurador de Omarchy: una pantalla por paso, con el logo (el avatar de
# GitHub del autor) arriba. El estado vive en las variables S_* (lib/state.sh); estas funciones solo
# preguntan, validan con state_validate y actualizan el estado.
#
# Teclas (las maneja gum): Enter elige, Esc vuelve un paso, Ctrl+C pregunta si salir.
# Codigos de gum: 0 = elegido, 1 = Esc (o "No" en confirm), 130 = Ctrl+C.
#
# Resultado de ui_run en UI_RESULT: install (el usuario confirmo escribiendo el destino) | quit.
# No hay simulacion: lo que se confirma en el Resumen se ejecuta (lib/cli.sh: cli_run_interactive).

# Colores tomados del avatar (fondo, hueso, gris violeta, verde de los ojos) y de estado.
UI_ACCENT="#6DFFA4"
UI_BONE="#E3D3AE"
UI_MUTED="#8A7D96"
UI_DANGER="#F85149"
UI_WARNING="#D29922"
UI_DARK="#120E1A"

ui_setup_theme() {
  export GUM_CHOOSE_CURSOR_FOREGROUND=$UI_ACCENT GUM_CHOOSE_HEADER_FOREGROUND=$UI_BONE
  export GUM_CHOOSE_SELECTED_FOREGROUND=$UI_ACCENT GUM_CHOOSE_ITEM_FOREGROUND=""
  export GUM_CHOOSE_CURSOR="› " GUM_CHOOSE_SHOW_HELP=false
  export GUM_INPUT_CURSOR_FOREGROUND=$UI_ACCENT GUM_INPUT_PROMPT_FOREGROUND=$UI_ACCENT
  export GUM_INPUT_HEADER_FOREGROUND=$UI_BONE GUM_INPUT_PLACEHOLDER_FOREGROUND=$UI_MUTED
  export GUM_INPUT_PROMPT="› " GUM_INPUT_SHOW_HELP=false
  export GUM_CONFIRM_PROMPT_FOREGROUND=$UI_BONE GUM_CONFIRM_SELECTED_BACKGROUND=$UI_ACCENT
  export GUM_CONFIRM_SELECTED_FOREGROUND=$UI_DARK GUM_CONFIRM_SHOW_HELP=false
  export GUM_FILTER_INDICATOR_FOREGROUND=$UI_ACCENT GUM_FILTER_MATCH_FOREGROUND=$UI_ACCENT
  export GUM_FILTER_HEADER_FOREGROUND=$UI_BONE GUM_FILTER_PROMPT_FOREGROUND=$UI_ACCENT
  export GUM_FILTER_PROMPT="› " GUM_FILTER_SHOW_HELP=false
  export GUM_PAGER_MATCH_FOREGROUND=$UI_ACCENT GUM_PAGER_HELP_FOREGROUND=$UI_MUTED
  # Mismo margen izquierdo que el resto del texto.
  export GUM_CHOOSE_PADDING="0 2" GUM_INPUT_PADDING="0 2" GUM_FILTER_PADDING="0 2" GUM_CONFIRM_PADDING="0 2"
}

# ---- texto con color ---------------------------------------------------------------------------

# Imprime el texto con un color de frente (#RRGGBB) y estilo opcional (bold), respetando el modo de color.
ui_paint() {
  local hex=${1#\#} text=$2 bold=${3:-} mode REPLY
  mode=$(logo_color_mode)
  if [[ $mode == none ]]; then printf '%s' "$text"; return; fi
  _logo_sgr fg "$hex" "$mode"
  [[ -n $bold ]] && REPLY="1;$REPLY"
  printf '\e[%sm%s\e[0m' "$REPLY" "$text"
}

ui_columns() {
  local cols=${COLUMNS:-}
  [[ $cols =~ ^[0-9]+$ ]] || cols=$(tput cols 2>/dev/null || echo 80)
  ((cols < 40)) && cols=40
  printf '%s' "$cols"
}

# Caja con borde redondeado (gum style), del ancho de la terminal menos un margen.
ui_box() {
  local width
  width=$(($(ui_columns) - 4))
  ((width > 100)) && width=100
  gum style --border rounded --border-foreground "$UI_MUTED" --padding "0 1" --margin "0 1" --width "$width" "$@"
}

ui_error() { printf '  %s\n' "$(ui_paint "$UI_DANGER" "✗ $1" bold)"; }

# ---- encabezado ----------------------------------------------------------------------------------

ui_mode_tag() { ui_paint "$UI_DANGER" "instala de verdad: lo que confirmes se borra" bold; }

# Limpia la pantalla y dibuja el avatar chico con el titulo, el paso y la barra de progreso al lado.
ui_header() {
  local step=$1 i bar="" line
  local -a right=()
  for ((i = 0; i < ${#STEPS[@]}; i++)); do
    if ((i < step)); then bar+=$(ui_paint "$UI_ACCENT" "■")
    elif ((i == step)); then bar+=$(ui_paint "$UI_BONE" "■")
    else bar+=$(ui_paint "$UI_MUTED" "·"); fi
    bar+=" "
  done
  right+=("$(ui_paint "$UI_ACCENT" "oarpy-installer" bold)")
  right+=("$(ui_mode_tag)")
  right+=("")
  right+=("$(ui_paint "$UI_BONE" "Paso $((step + 1))/${#STEPS[@]} · ${STEPS[$step]}" bold)")
  right+=("$bar")
  right+=("")
  right+=("$(ui_paint "$UI_MUTED" "Enter elige · Esc vuelve · Ctrl+C sale")")
  printf '\e[H\e[2J\e[3J'
  logo_render 16
  echo
  for i in "${!LOGO_LINES[@]}"; do
    line="  ${LOGO_LINES[$i]}"
    printf '%b   %s\n' "$line" "${right[$i]:-}"
  done
  echo
}

# ---- envoltorios de gum ---------------------------------------------------------------------------
# Todos dejan el valor elegido en UI_VALUE y devuelven el codigo de gum.

ui_choose() {
  local out code=0
  out=$(gum choose --label-delimiter=$'\t' "$@") || code=$?
  UI_VALUE=$out
  return "$code"
}

ui_input() {
  local out code=0
  out=$(gum input --width "$(($(ui_columns) - 6))" "$@") || code=$?
  UI_VALUE=$out
  return "$code"
}

ui_confirm() { gum confirm "$@"; }

# Ctrl+C: pregunta si salir. Devuelve 0 si hay que salir.
ui_ask_quit() {
  echo
  ui_confirm --default=false --affirmative "Salir" --negative "Seguir" "¿Salir del instalador?"
  local code=$?
  ((code == 0 || code == 130))
}

# Traduce el codigo de gum a una accion para el bucle de pasos: next | back | quit | stay.
ui_action() {
  case $1 in
    0) echo next ;;
    1) echo back ;;
    130) if ui_ask_quit >/dev/tty; then echo quit; else echo stay; fi ;;
    *) echo quit ;;
  esac
}

# ---- pasos -----------------------------------------------------------------------------------------
# Cada paso devuelve 0 (siguiente), 1 (atras), 2 (quedarse/repetir) o 3 (salir).

_ui_result() {
  case $(ui_action "$1") in next) return 0 ;; back) return 1 ;; stay) return 2 ;; *) return 3 ;; esac
}

LOCALES=(
  $'Español (Argentina)\tes_AR.UTF-8'
  $'Español (España)\tes_ES.UTF-8'
  $'Español (México)\tes_MX.UTF-8'
  $'English (US)\ten_US.UTF-8'
  $'Português (Brasil)\tpt_BR.UTF-8'
)
KEYMAPS=(
  $'Latinoamericano (la-latin1)\tla-latin1'
  $'Español (es)\tes'
  $'Inglés EE.UU. (us)\tus'
  $'Portugués Brasil (br-abnt2)\tbr-abnt2'
  $'Inglés Reino Unido (uk)\tuk'
)
TIMEZONES_FALLBACK=(
  America/Argentina/Buenos_Aires America/Argentina/Cordoba America/Argentina/Mendoza America/Montevideo
  America/Santiago America/Asuncion America/La_Paz America/Lima America/Bogota America/Caracas
  America/Mexico_City America/New_York America/Los_Angeles America/Sao_Paulo Europe/Madrid Europe/London
  Europe/Berlin UTC
)

# Etiqueta de la opcion cuyo valor es $1 (para --selected), en una lista etiqueta<TAB>valor.
_ui_label_of() {
  local value=$1 item
  shift
  for item in "$@"; do [[ ${item#*$'\t'} == "$value" ]] && { printf '%s' "${item%%$'\t'*}"; return; }; done
}

ui_step_welcome() {
  printf '\e[H\e[2J\e[3J'
  echo
  logo_print 32 4
  echo
  printf '  %s   %s\n\n' "$(ui_paint "$UI_ACCENT" "oarpy-installer" bold)" "$(ui_mode_tag)"
  ui_box "Instala Arch Linux (o un derivado: CachyOS, Omarchy, EndeavourOS) con una base mínima que arranca en un TTY, y al terminar te deja en una shell dentro del sistema nuevo (arch-chroot) para que instales tu repo de UI a mano." \
    "" "Vas a elegir idioma, teclado, zona horaria, disco o particiones (la raíz y /home pueden ir en discos distintos), usuario, flavor y paquetes. No se toca ningún disco hasta que confirmes en el Resumen."
  printf '\n'
  ui_confirm --affirmative "Empezar" --negative "Salir" "¿Empezamos?"
  case $? in 0) return 0 ;; 130) ui_ask_quit && return 3; return 2 ;; *) return 3 ;; esac
}

ui_step_language() {
  local code
  while :; do
    ui_header "$STEP_LANGUAGE"
    ui_choose --header "Idioma del sistema" --selected "$(_ui_label_of "$S_LOCALE" "${LOCALES[@]}")" "${LOCALES[@]}"
    code=$?
    ((code == 0)) || { _ui_result "$code"; return; }
    S_LOCALE=$UI_VALUE
    ui_header "$STEP_LANGUAGE"
    ui_choose --header "Distribución de teclado" --selected "$(_ui_label_of "$S_KEYMAP" "${KEYMAPS[@]}")" "${KEYMAPS[@]}"
    code=$?
    ((code == 1)) && continue # Esc: vuelve al idioma
    ((code == 0)) || { _ui_result "$code"; return; }
    S_KEYMAP=$UI_VALUE
    return 0
  done
}

# Zonas horarias: las de zone1970.tab del sistema (lectura con builtins) o una lista corta.
ui_timezones() {
  local file=/usr/share/zoneinfo/zone1970.tab line
  local -a zones=()
  if [[ -r $file ]]; then
    local code coords zone
    while IFS=$'\t' read -r code coords zone _; do
      [[ $code == \#* || -z $zone ]] && continue
      zones+=("$zone")
    done <"$file"
  fi
  if ((${#zones[@]} == 0)); then
    printf '%s\n' "${TIMEZONES_FALLBACK[@]}"
    return
  fi
  printf '%s\n' "${zones[@]}" UTC | LC_ALL=C sort -u
}

ui_step_timezone() {
  local code out
  ui_header "$STEP_TIMEZONE"
  echo "  $(ui_paint "$UI_MUTED" "Actual: $S_TIMEZONE · escribí para filtrar")"
  echo
  code=0
  out=$(ui_timezones | gum filter --header "Zona horaria" --placeholder "escribí para filtrar" --height 12 --no-fuzzy) || code=$?
  if ((code == 0)) && [[ -n $out ]]; then S_TIMEZONE=$out; fi
  _ui_result "$code"
}

# Etiqueta de una particion de PARTITIONS para las listas: ruta, tamaño, fs, etiqueta y disco.
_ui_partition_label() {
  local path size fstype label ptype disk model mounted text
  IFS=$'\x1f' read -r path size fstype label ptype disk model mounted <<<"$1"
  text="$path  $size  ${fstype:-sin formato}"
  [[ -n $label ]] && text+="  «$label»"
  [[ -n $ptype ]] && text+="  [$ptype]"
  text+="  en $disk${model:+ ($model)}"
  ((mounted)) && text+="  (MONTADA)"
  printf '%s' "$text"
}

# Opciones etiqueta<TAB>ruta de las particiones, salteando las rutas dadas.
_ui_partition_items() {
  local entry path
  for entry in "${PARTITIONS[@]}"; do
    path=${entry%%$'\x1f'*}
    contains "$path" "$@" && continue
    printf '%s\t%s\n' "$(_ui_partition_label "$entry")" "$path"
  done
}

# Campo n (0 = ruta, 2 = fstype, 5 = disco...) de la particion dada en PARTITIONS.
_ui_partition_field() {
  local want=$1 field=$2 entry
  local -a f
  for entry in "${PARTITIONS[@]}"; do
    [[ ${entry%%$'\x1f'*} == "$want" ]] || continue
    IFS=$'\x1f' read -r -a f <<<"$entry"
    printf '%s' "${f[$field]:-}"
    return
  done
}

# Tabla de discos y particiones (lsblk, solo lectura).
_ui_show_layout() {
  local entry path size model p
  local -a lines=() f
  for entry in "${DISKS[@]}"; do
    IFS=$'\t' read -r path size model <<<"$entry"
    lines+=("$(ui_paint "$UI_BONE" "$path  $size  $model" bold)")
    for p in "${PARTITIONS[@]}"; do
      IFS=$'\x1f' read -r -a f <<<"$p"
      [[ ${f[5]:-} == "$path" ]] && lines+=("  $(_ui_partition_label "$p")")
    done
  done
  ((${#lines[@]})) && ui_box "${lines[@]}"
  return 0
}

# Abre cfdisk (interactivo) en un disco para crear o editar particiones, tras la puerta 4 del disco.
_ui_cfdisk() {
  local entry path size model code
  local -a items=()
  for entry in "${DISKS[@]}"; do
    IFS=$'\t' read -r path size model <<<"$entry"
    items+=("$path  $size  $model"$'\t'"$path")
  done
  ui_choose --header "¿En qué disco abrir cfdisk? (Esc vuelve)" "${items[@]}"
  code=$?
  ((code == 0)) || return 0
  path=$UI_VALUE
  if ! gates_check_disk "$path"; then
    echo
    ui_choose --header "✗ $(gate_message)" $'Volver\tback'
    return 0
  fi
  printf '\e[H\e[2J\e[3J'
  cfdisk "$path" </dev/tty >/dev/tty 2>&1 || true
  partprobe "$path" 2>/dev/null || true
  udevadm settle 2>/dev/null || true
  disks_detect
  partitions_detect
}

# Elige una particion para un rol. Uso: _ui_pick_partition <titulo> <variable destino> [excluir...]
# Devuelve el codigo de gum (0 elegido, 1 Esc, 130 Ctrl+C) o 4 si no hay particiones.
_ui_pick_partition() {
  local header=$1 var=$2 code
  shift 2
  local -a items
  mapfile -t items < <(_ui_partition_items "$@")
  if ((${#items[@]} == 0)); then
    ui_choose --header "✗ No hay particiones disponibles: creá las que necesites con cfdisk." $'Volver\tback'
    return 4
  fi
  ui_choose --header "$header" --height 12 --selected "$(_ui_label_of "${!var}" "${items[@]}")" "${items[@]}"
  code=$?
  ((code == 0)) && printf -v "$var" '%s' "$UI_VALUE"
  return "$code"
}

# Paso Disco y particiones. Sub-pasos: 0 modo, 1 disco (wipe) o menu de particiones (manual),
# 2 ESP, 3 raiz (solo manual), 4 /home, 5 cifrado, 6 bootloader.
ui_step_disk() {
  local code entry path size model sub=0 note
  local -a items=() home_items keep
  local -a modes=($'Borrar un disco entero (GPT: ESP 1 GiB + raíz ext4)\twipe' $'Elegir particiones existentes (manual: ESP, raíz y /home donde quieras)\tmanual')
  local -a crypt=($'Sin cifrado\t0' $'Cifrar la raíz con LUKS2 (la frase de paso es tu contraseña)\t1')
  local -a loaders=($'systemd-boot (simple, solo UEFI)\tsystemd-boot' $'GRUB (UEFI)\tgrub')
  partitions_detect
  while :; do
    items=()
    for entry in "${DISKS[@]}"; do
      IFS=$'\t' read -r path size model <<<"$entry"
      items+=("$path  $size  $model"$'\t'"$path")
    done
    ui_header "$STEP_DISK"
    code=0
    case $sub in
      0)
        _ui_show_layout
        echo
        ui_choose --header "¿Dónde instalar?" --selected "$(_ui_label_of "$S_PARTITION_MODE" "${modes[@]}")" "${modes[@]}" || code=$?
        ((code == 0)) && S_PARTITION_MODE=$UI_VALUE
        ;;
      1)
        if [[ $S_PARTITION_MODE == wipe ]]; then
          echo "  $(ui_paint "$UI_DANGER" "Se BORRA todo el disco elegido (tabla de particiones incluida)." bold)"
          echo
          ui_choose --header "Disco que se borra para la raíz" --selected "$(_ui_label_of "$S_DISK" "${items[@]}")" "${items[@]}" || code=$?
          ((code == 0)) && S_DISK=$UI_VALUE
        else
          _ui_show_layout
          echo
          ui_choose --header "Particiones" $'Elegir las particiones ahora\tpick' $'Abrir cfdisk para crear o editar particiones\tcfdisk' || code=$?
          if ((code == 0)) && [[ $UI_VALUE == cfdisk ]]; then _ui_cfdisk; continue; fi
        fi
        ;;
      2)
        if [[ $S_PARTITION_MODE == wipe ]]; then sub=4; continue; fi
        echo "  $(ui_paint "$UI_MUTED" "La ESP lleva el kernel con systemd-boot: conviene que tenga 512 MiB o más.")"
        echo
        _ui_pick_partition "Partición EFI (ESP), se monta en /boot" S_ESP || code=$?
        if ((code == 4)); then sub=1; continue; fi
        if ((code == 0)); then
          if [[ $(_ui_partition_field "$S_ESP" 2) == vfat ]]; then
            ui_choose --header "La ESP ($S_ESP) ya es FAT32. ¿Formatearla?" \
              $'No: reusarla tal cual (arranque dual con otro sistema)\t0' $'Sí: formatearla (borra lo que tenga)\t1' || code=$?
            ((code == 0)) && S_FORMAT_ESP=$UI_VALUE
          else
            S_FORMAT_ESP=1
          fi
        fi
        ;;
      3)
        echo "  $(ui_paint "$UI_DANGER" "La raíz se formatea en ext4: se borra lo que tenga." bold)"
        echo
        _ui_pick_partition "Partición para la raíz (/)" S_ROOT "$S_ESP" || code=$?
        if ((code == 4)); then sub=1; continue; fi
        ;;
      4)
        keep=()
        if [[ $S_PARTITION_MODE == wipe ]]; then
          mapfile -t home_items < <(_ui_partition_items)
          for entry in "${home_items[@]}"; do
            [[ $(partition_disk "${entry#*$'\t'}") == "$S_DISK" ]] || keep+=("$entry")
          done
        else
          mapfile -t keep < <(_ui_partition_items "$S_ESP" "$S_ROOT")
        fi
        home_items=($'Dentro de la raíz\tnone' "${keep[@]}")
        echo "  $(ui_paint "$UI_MUTED" "Podés poner /home en otra partición (por ejemplo en un HDD) o dejarlo dentro de la raíz.")"
        echo
        ui_choose --header "¿Dónde va /home?" --height 12 --selected "$(_ui_label_of "${S_HOME:-none}" "${home_items[@]}")" "${home_items[@]}" || code=$?
        if ((code == 0)); then
          if [[ $UI_VALUE == none ]]; then
            S_HOME=""
          else
            S_HOME=$UI_VALUE
            if [[ -n $(_ui_partition_field "$S_HOME" 2) ]]; then
              ui_choose --header "/home en $S_HOME (tiene $(_ui_partition_field "$S_HOME" 2)). ¿Formatearla?" \
                $'No: conservar los datos (se monta tal cual)\t0' $'Sí: formatearla en ext4 (borra todo)\t1' || code=$?
              ((code == 0)) && S_FORMAT_HOME=$UI_VALUE
            else
              S_FORMAT_HOME=1
            fi
          fi
        fi
        ;;
      5)
        note=""
        [[ -n $S_HOME ]] && note=" (/home en $S_HOME no se cifra)"
        ui_choose --header "Cifrado de la raíz$note" --selected "$(_ui_label_of "$S_LUKS" "${crypt[@]}")" "${crypt[@]}" || code=$?
        ((code == 0)) && S_LUKS=$UI_VALUE
        ;;
      6)
        ui_choose --header "Gestor de arranque" --selected "$(_ui_label_of "$S_BOOTLOADER" "${loaders[@]}")" "${loaders[@]}" || code=$?
        ((code == 0)) && S_BOOTLOADER=$UI_VALUE
        ;;
    esac
    if ((code == 1)); then
      ((sub == 0)) && return 1
      sub=$((sub - 1))
      if [[ $S_PARTITION_MODE == wipe ]] && ((sub == 3 || sub == 2)); then sub=1; fi
      continue
    fi
    ((code == 0)) || { _ui_result "$code"; return; }
    ((sub == 6)) && break
    sub=$((sub + 1))
  done
  local problem
  problem=$(state_validate "$STEP_DISK")
  [[ -z $problem ]] && return 0
  ui_header "$STEP_DISK"
  ui_choose --header "✗ $problem" $'Volver a elegir\tback'
  return 2
}

ui_step_user() {
  local code problem="" field=0
  while :; do
    ui_header "$STEP_USER"
    echo "  $(ui_paint "$UI_MUTED" "El usuario queda en el grupo wheel (sudo); la cuenta root se bloquea.")"
    [[ -n $problem ]] && { echo; ui_error "$problem"; }
    echo
    case $field in
      0) ui_input --header "Nombre de usuario" --placeholder "ej: ana" --value "$S_USERNAME" ;;
      1) ui_input --header "Nombre del equipo" --placeholder "ej: mi-arch" --value "$S_HOSTNAME" ;;
      2) ui_input --header "Contraseña" --password --placeholder "" ;;
      3) ui_input --header "Repetir contraseña" --password --placeholder "" ;;
    esac
    code=$?
    if ((code == 1)); then
      ((field == 0)) && return 1
      field=$((field - 1))
      continue
    fi
    ((code == 0)) || { _ui_result "$code"; return; }
    case $field in
      0) S_USERNAME=$UI_VALUE ;;
      1) S_HOSTNAME=$UI_VALUE ;;
      2) S_PASSWORD=$UI_VALUE ;;
      3) S_PASSWORD_CONFIRM=$UI_VALUE ;;
    esac
    if ((field < 3)); then field=$((field + 1)); continue; fi
    problem=$(state_validate "$STEP_USER")
    [[ -z $problem ]] && return 0
    case $problem in
      *usuario* | *Usuario*) field=0 ;;
      *equipo*) field=1 ;;
      *) field=2 S_PASSWORD="" S_PASSWORD_CONFIRM="" ;;
    esac
  done
}

ui_step_flavor() {
  local code id file name desc
  local -a items=()
  for id in "${FLAVOR_IDS[@]}"; do
    file=$(flavor_file "$id")
    name=$(jq -r '.name' "$file")
    desc=$(jq -r '.description' "$file")
    ((${#desc} > 70)) && desc="${desc:0:69}…"
    items+=("$name — $desc"$'\t'"$id")
  done
  ui_header "$STEP_FLAVOR"
  echo "  $(ui_paint "$UI_MUTED" "Cada flavor trae sus repos de pacman; sin repos propios se usan los oficiales de Arch.")"
  echo
  ui_choose --header "Arch flavor" --selected "$(_ui_label_of "$S_FLAVOR" "${items[@]}")" "${items[@]}"
  code=$?
  if ((code == 0)); then
    S_FLAVOR=$UI_VALUE
    flavor_load "$S_FLAVOR" || return 3
  fi
  _ui_result "$code"
}

ui_step_repos() {
  local code level problem="" label
  local -a items lines
  while :; do
    ui_header "$STEP_REPOS"
    if ((F_HAS_CPU_LEVELS)); then
      echo "  $(ui_paint "$UI_MUTED" "$(cpu_summary)")"
      [[ -n $problem ]] && { echo; ui_error "$problem"; }
      echo
      items=()
      for level in "${CPU_LEVELS[@]}"; do
        [[ -n ${F_CPU_LEVELS[$level]+x} ]] || continue
        label=${CPU_LEVEL_LABELS[$level]}
        [[ $level == "$S_DETECTED_CPU_LEVEL" ]] && label+="  ← detectado"
        items+=("$label"$'\t'"$level")
      done
      if flavor_level_unsupported "$S_DETECTED_CPU_LEVEL" && ! ((${#items[@]} == 0)); then
        ui_error "$CPU_UNSUPPORTED_MESSAGE"
        echo
      fi
      ui_choose --header "Nivel de CPU para los repos de $F_NAME" --selected "$(_ui_label_of "$S_CPU_LEVEL" "${items[@]}")" "${items[@]}"
      code=$?
      ((code == 0)) || { _ui_result "$code"; return; }
      S_CPU_LEVEL=$UI_VALUE
      problem=$(state_validate "$STEP_REPOS")
      [[ -n $problem ]] && continue
      ui_header "$STEP_REPOS"
    fi
    lines=()
    while IFS= read -r label; do
      [[ $label == "Notas:" ]] && break
      lines+=("$label")
    done < <(repo_lines)
    ui_box "${lines[@]}"
    echo
    ui_choose --header "Repositorios de $F_NAME" $'Continuar\tnext' $'Ver las notas y fuentes del perfil\tnotes' $'Volver a elegir el flavor\tback'
    code=$?
    if ((code == 0)) && [[ $UI_VALUE == notes ]]; then
      repo_lines | gum pager --soft-wrap
      continue
    fi
    if ((code == 0)) && [[ $UI_VALUE == back ]]; then return 1; fi
    if ((code == 1)) && ((F_HAS_CPU_LEVELS)); then continue; fi
    ((code == 0)) || { _ui_result "$code"; return; }
    problem=$(state_validate "$STEP_REPOS")
    [[ -z $problem ]] && return 0
  done
}

ui_step_packages() {
  local code entry value label pkg
  local -a required optional=() selected=()
  mapfile -t required < <(required_packages)
  for entry in "${OPTIONAL_PACKAGES[@]}"; do
    value=${entry%%$'\t'*} label=${entry#*$'\t'}
    contains "$value" "${required[@]}" && continue
    optional+=("$label"$'\t'"$value")
    contains "$value" "${S_OPTIONAL[@]}" && selected+=("$label")
  done
  ui_header "$STEP_PACKAGES"
  ui_box "$(ui_paint "$UI_BONE" "Obligatorios (no se pueden quitar):" bold)" "${required[*]}"
  echo
  echo "  $(ui_paint "$UI_MUTED" "Espacio marca o desmarca · Enter continúa")"
  echo
  local sel
  sel=$(join_by "," "${selected[@]}")
  code=0
  UI_VALUE=$(gum choose --no-limit --label-delimiter=$'\t' --header "Paquetes opcionales" \
    --selected "$sel" --selected-prefix "◉ " --unselected-prefix "○ " --cursor-prefix "○ " "${optional[@]}") || code=$?
  if ((code == 0)); then
    S_OPTIONAL=()
    while IFS= read -r pkg; do [[ -n $pkg ]] && S_OPTIONAL+=("$pkg"); done <<<"$UI_VALUE"
  fi
  _ui_result "$code"
}

# Resumen: lo elegido y el plan (en un pager). Para instalar hay que escribir el nombre del destino.
# Devuelve 0 (instalar), 1 (atras), 2 (repetir), 3 (salir) o 10+paso para editar un paso.
ui_step_summary() {
  local code target line
  local -a choices lines=() wipes
  plan_generate
  ui_header "$STEP_SUMMARY"
  while IFS= read -r line; do
    [[ -z $line ]] && break
    lines+=("$line")
  done < <(summary_lines)
  ui_box "${lines[@]}"
  echo
  mapfile -t wipes < <(state_wipe_targets)
  choices=(
    "Instalar: se BORRA $(join_by ", " "${wipes[@]}")"$'\t'install
    $'Ver el plan completo de comandos\tplan'
    $'Cambiar idioma o teclado\tedit-1'
    $'Cambiar zona horaria\tedit-2'
    $'Cambiar disco y particiones\tedit-3'
    $'Cambiar usuario\tedit-4'
    $'Cambiar flavor\tedit-5'
    $'Cambiar paquetes\tedit-7'
  )
  ui_choose --header "Resumen · ${#PLAN_CMD[@]} pasos en el plan" --height 12 "${choices[@]}"
  code=$?
  ((code == 0)) || { _ui_result "$code"; return; }
  case $UI_VALUE in
    plan) summary_lines | gum pager --soft-wrap; return 2 ;;
    edit-*) return $((10 + ${UI_VALUE#edit-})) ;;
  esac
  # Antes de instalar se revalida todo (un paso editado desde aca pudo quedar a medias).
  local step problem
  for step in "$STEP_DISK" "$STEP_USER" "$STEP_REPOS"; do
    problem=$(state_validate "$step")
    [[ -z $problem ]] && continue
    echo
    ui_choose --header "✗ $problem" "Corregir: ${STEPS[$step]}"$'\t'fix $'Salir\tquit'
    [[ $? == 0 && $UI_VALUE == fix ]] && return $((10 + step))
    return 3
  done
  # Puertas del destino antes de pedir la confirmacion: mejor avisar ahora que despues de escribir.
  if ! gates_check_targets 1; then
    echo
    ui_choose --header "✗ $(gate_message)" $'Corregir el disco y las particiones\tfix' $'Salir\tquit'
    [[ $? == 0 && $UI_VALUE == fix ]] && return $((10 + STEP_DISK))
    return 3
  fi
  state_targets
  mapfile -t wipes < <(state_wipe_targets)
  if [[ $S_PARTITION_MODE == wipe ]]; then target=$S_DISK; else target=$T_ROOT; fi
  echo
  ui_input --header "Esto BORRA: $(join_by ", " "${wipes[@]}"). Escribí $target (o ${target#/dev/}) para confirmar · Esc cancela" --placeholder "$target"
  code=$?
  ((code == 0)) || return 2
  confirmation_matches "$target" "$UI_VALUE" && return 0
  echo
  ui_choose --header "✗ No coincide con $target: no se hace nada." $'Volver al resumen\tback' $'Salir\tquit'
  [[ $? == 0 && $UI_VALUE == back ]] && return 2
  return 3
}

ui_confirm_reboot() {
  echo
  gum confirm --default=false --affirmative "Reiniciar" --negative "No" "¿Reiniciar ahora?" </dev/tty
}

# Bucle del asistente. Deja el resultado en UI_RESULT (install | quit).
ui_run() {
  local step=$STEP_WELCOME rc return_to=-1
  UI_RESULT=quit
  ui_setup_theme
  flavor_load "$S_FLAVOR" || return 1
  while :; do
    case $step in
      "$STEP_WELCOME") ui_step_welcome ;;
      "$STEP_LANGUAGE") ui_step_language ;;
      "$STEP_TIMEZONE") ui_step_timezone ;;
      "$STEP_DISK") ui_step_disk ;;
      "$STEP_USER") ui_step_user ;;
      "$STEP_FLAVOR") ui_step_flavor ;;
      "$STEP_REPOS") ui_step_repos ;;
      "$STEP_PACKAGES") ui_step_packages ;;
      "$STEP_SUMMARY") ui_step_summary ;;
    esac
    rc=$?
    if ((rc >= 10)); then
      # Editar un paso desde el Resumen: al terminarlo se vuelve al Resumen (el flavor pasa por Repositorios).
      step=$((rc - 10))
      return_to=$STEP_SUMMARY
      continue
    fi
    case $rc in
      0)
        if ((step == STEP_SUMMARY)); then UI_RESULT=install; return 0; fi
        if ((return_to >= 0)) && ((step != STEP_FLAVOR)); then
          step=$return_to
          return_to=-1
        else
          step=$((step + 1))
        fi
        ;;
      1)
        if ((return_to >= 0)); then
          # Esc mientras se edita un paso desde el Resumen: se vuelve al Resumen.
          step=$return_to
          return_to=-1
        elif ((step > STEP_WELCOME)); then
          step=$((step - 1))
        fi
        ;;
      2) ;;
      *) UI_RESULT=quit; return 0 ;;
    esac
  done
}
