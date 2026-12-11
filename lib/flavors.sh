# shellcheck shell=bash
# Perfiles de flavor (flavors/*.json): validacion y carga con jq (solo lectura).
# Un perfil roto falla con un error que nombra el archivo. Agregar una "Otra" distro = agregar un JSON.

DEFAULT_FLAVOR_ID=arch
PREFERRED_FLAVOR_ORDER=(arch cachyos omarchy)
CPU_UNSUPPORTED_MESSAGE="Tu CPU no soporta x86-64-v3; CachyOS no tiene repos para ella. Elegí otro flavor."

# Programa jq que devuelve la lista de problemas de un perfil (vacia si es valido).
FLAVOR_ERRORS_JQ='
def strarr: type == "array" and all(.[]; type == "string" and . != "");
def text: type == "string" and . != "";
if type != "object" then ["el perfil debe ser un objeto JSON"] else
  . as $f
  | [ (["id", "name", "description"][] | select(($f[.] | text) | not) | "falta el campo de texto \"\(.)\""),
      (if ($f.id | type) == "string" and ($f.id | test("^[a-z0-9-]+$") | not) then "\"id\" solo admite a-z, 0-9 y guion: \($f.id)" else empty end),
      (if ($f.repos | type) != "array" then "\"repos\" debe ser una lista"
       else $f.repos | to_entries[] | .key as $i | .value as $r
         | (if ($r | type) != "object" or (($r.name | text) | not) then "repos[\($i)] sin \"name\"" else empty end),
           (if (($r | type) == "object") and ((($r.include | type) == "string") == (($r.server | type) == "string"))
              then "repos[\($i)] necesita exactamente uno de \"include\" o \"server\""
            elif ($r | type) != "object" then "repos[\($i)] necesita exactamente uno de \"include\" o \"server\""
            else empty end),
           (if ($r | type) == "object" and $r.sigLevel != null and ($r.sigLevel | type) != "string" then "repos[\($i)].sigLevel debe ser texto" else empty end)
       end),
      (if ($f.keyring | type) != "object" then "falta \"keyring\""
       else (if ($f.keyring.packages | strarr) | not then "keyring.packages debe ser lista de textos" else empty end),
            (if ($f.keyring.keys | type) != "array" then "keyring.keys debe ser una lista"
             else $f.keyring.keys | to_entries[] | select((.value | type) != "object" or (.value.id | type) != "string") | "keyring.keys[\(.key)] sin \"id\"" end)
       end),
      (if ["before-core", "end"] | index([$f.placement]) | not then "\"placement\" debe ser \"before-core\" o \"end\"" else empty end),
      (if $f | has("bootstrap") then
         (if ($f.bootstrap | type) != "object" or ($f.bootstrap.mirrorDir | type) != "string" or (($f.bootstrap.packages | strarr) | not)
            then "\"bootstrap\" necesita \"mirrorDir\" (texto) y \"packages\" (lista de textos)"
          elif ($f.bootstrap.mirrorDir | startswith("https://")) | not then "bootstrap.mirrorDir debe ser una URL https"
          else empty end)
       else empty end),
      (if ($f | has("architecture")) and (($f.architecture | text) | not) then "\"architecture\" debe ser un texto (por ejemplo \"auto\")" else empty end),
      (if ($f | has("channels")) and ((($f.channels | type) != "object") or ($f.channels.stable | type) != "string" or ($f.channels.edge | type) != "string")
         then "\"channels\" necesita \"stable\" y \"edge\"" else empty end),
      (if ($f | has("archMirrorOverride")) and ((($f.archMirrorOverride | type) != "object") or ($f.archMirrorOverride.enabled | type) != "boolean"
           or ($f.archMirrorOverride.stable | type) != "string" or ($f.archMirrorOverride.edge | type) != "string")
         then "\"archMirrorOverride\" necesita \"enabled\" (booleano), \"stable\" y \"edge\"" else empty end),
      (if ($f.mirrorlist | type) != "object" then "falta \"mirrorlist\" (puede ser {})" else empty end),
      (if ($f.kernel | type) != "object" or ($f.kernel.package | type) != "string" or ($f.kernel.headers | type) != "string"
         then "\"kernel\" necesita \"package\" y \"headers\"" else empty end),
      (if ($f.extraPackages | strarr) | not then "\"extraPackages\" debe ser lista de textos" else empty end),
      (if ($f.notes | strarr) | not then "\"notes\" debe ser lista de textos" else empty end),
      (if ($f | has("cpuLevels")) then
         ([if ($f.repos | type) == "array" then $f.repos[] | objects | .name else empty end]) as $names
         | if ($f.cpuLevels | type) != "object" then "\"cpuLevels\" debe ser un objeto"
           else $f.cpuLevels | to_entries[]
             | if (.value | strarr) | not then "cpuLevels.\(.key) debe ser lista de textos"
               else .key as $level | .value[] | select(. as $n | $names | index([$n]) | not) | "cpuLevels.\($level) nombra un repo inexistente: \(.)" end
           end
       else empty end),
      # Los valores se interpolan en comandos y se leen linea por linea: sin saltos de linea ni tabs.
      (if [paths(type == "string") as $p | $f | getpath($p) | select(test("[\t\n\r]"))] | length > 0
         then "ningun texto puede tener saltos de línea ni tabs" else empty end)
    ]
end'

# Problemas de un perfil, uno por linea, prefijados con el nombre del archivo. Exit 0 si es valido.
flavor_validate_file() {
  local file=$1 name out
  name=$(basename -- "$file")
  if ! out=$(jq -r "$FLAVOR_ERRORS_JQ | .[]" "$file" 2>&1); then
    printf '%s: JSON invalido (%s)\n' "$name" "${out//$'\n'/ }"
    return 1
  fi
  [[ -z $out ]] && return 0
  local -a lines
  mapfile -t lines <<<"$out"
  printf '%s: %s\n' "$name" "$(join_by "; " "${lines[@]}")"
  return 1
}

# Ids de los perfiles validos en el orden preferido (arch, cachyos, omarchy, luego alfabetico).
# Si algun perfil es invalido imprime los errores en stderr y devuelve 1.
flavors_list() {
  local dir=${1:-$OARPY_FLAVORS_DIR} file id bad=0 problem
  local -a ids=() rest=()
  shopt -s nullglob
  local -a files=("$dir"/*.json)
  shopt -u nullglob
  for file in "${files[@]}"; do
    if ! problem=$(flavor_validate_file "$file"); then
      err "$problem"
      bad=1
      continue
    fi
    id=$(jq -r '.id' "$file")
    ids+=("$id")
  done
  ((bad)) && return 1
  for id in "${PREFERRED_FLAVOR_ORDER[@]}"; do contains "$id" "${ids[@]}" && printf '%s\n' "$id"; done
  for id in "${ids[@]}"; do contains "$id" "${PREFERRED_FLAVOR_ORDER[@]}" || rest+=("$id"); done
  ((${#rest[@]})) && printf '%s\n' "${rest[@]}" | LC_ALL=C sort
  return 0
}

# Archivo del perfil con ese id; si no existe, el de Arch (respaldo).
flavor_file() {
  local id=$1 dir=${2:-$OARPY_FLAVORS_DIR} file
  for file in "$dir"/*.json; do
    [[ -f $file ]] || continue
    if [[ $(jq -r '.id' "$file") == "$id" ]]; then printf '%s' "$file"; return 0; fi
  done
  printf '%s' "$dir/$DEFAULT_FLAVOR_ID.json"
}

# Carga un perfil en variables F_* (una sola lectura con jq). Devuelve 1 si el perfil es invalido.
flavor_load() {
  local id=$1 dir=${2:-$OARPY_FLAVORS_DIR} file key value problem
  file=$(flavor_file "$id" "$dir")
  if ! problem=$(flavor_validate_file "$file"); then
    err "$problem"
    return 1
  fi
  F_ID="" F_NAME="" F_DESCRIPTION="" F_PLACEMENT="" F_ARCHITECTURE="" F_KERNEL="" F_HEADERS=""
  F_BOOTSTRAP_DIR="" F_MIRRORLIST_URL="" F_MIRRORLIST_FILE="" F_HAS_CPU_LEVELS=0 F_HAS_BOOTSTRAP=0
  F_OVERRIDE_ENABLED=0 F_OVERRIDE_STABLE="" F_OVERRIDE_EDGE="" F_CHANNEL_STABLE="" F_CHANNEL_EDGE=""
  F_KEYRING_PACKAGES=() F_KEY_IDS=() F_KEY_SERVERS=() F_BOOTSTRAP_PACKAGES=() F_MIRRORLIST_PACKAGES=()
  F_EXTRA_PACKAGES=() F_NOTES=() F_REPO_NAMES=() F_REPO_INCLUDES=() F_REPO_SERVERS=() F_REPO_SIGLEVELS=()
  declare -gA F_CPU_LEVELS=()
  while IFS=$'\t' read -r key value; do
    case $key in
      id) F_ID=$value ;;
      name) F_NAME=$value ;;
      description) F_DESCRIPTION=$value ;;
      placement) F_PLACEMENT=$value ;;
      architecture) F_ARCHITECTURE=$value ;;
      kernel) F_KERNEL=$value ;;
      headers) F_HEADERS=$value ;;
      keyring_package) F_KEYRING_PACKAGES+=("$value") ;;
      key) F_KEY_IDS+=("${value%%$'\x1f'*}"); F_KEY_SERVERS+=("${value#*$'\x1f'}") ;;
      bootstrap_dir) F_BOOTSTRAP_DIR=$value; F_HAS_BOOTSTRAP=1 ;;
      bootstrap_package) F_BOOTSTRAP_PACKAGES+=("$value") ;;
      mirrorlist_url) F_MIRRORLIST_URL=$value ;;
      mirrorlist_file) F_MIRRORLIST_FILE=$value ;;
      mirrorlist_package) F_MIRRORLIST_PACKAGES+=("$value") ;;
      extra) F_EXTRA_PACKAGES+=("$value") ;;
      note) F_NOTES+=("$value") ;;
      repo)
        local -a parts
        IFS=$'\x1f' read -r -a parts <<<"$value"
        F_REPO_NAMES+=("${parts[0]}")
        F_REPO_INCLUDES+=("${parts[1]:-}")
        F_REPO_SERVERS+=("${parts[2]:-}")
        F_REPO_SIGLEVELS+=("${parts[3]:-}")
        ;;
      cpu_levels) F_HAS_CPU_LEVELS=1 ;;
      cpu_level) F_CPU_LEVELS[${value%%$'\x1f'*}]=${value#*$'\x1f'} ;;
      override) F_OVERRIDE_ENABLED=${value%%$'\x1f'*}; value=${value#*$'\x1f'}; F_OVERRIDE_STABLE=${value%%$'\x1f'*}; F_OVERRIDE_EDGE=${value#*$'\x1f'} ;;
      channels) F_CHANNEL_STABLE=${value%%$'\x1f'*}; F_CHANNEL_EDGE=${value#*$'\x1f'} ;;
    esac
  done < <(jq -r '
    def row(k; v): "\(k)\t\(v)";
    def us: "\u001f";
    row("id"; .id), row("name"; .name), row("description"; .description), row("placement"; .placement),
    (if .architecture then row("architecture"; .architecture) else empty end),
    row("kernel"; .kernel.package), row("headers"; .kernel.headers),
    (.keyring.packages[] | row("keyring_package"; .)),
    (.keyring.keys[] | row("key"; "\(.id)\(us)\(.keyserver // "")")),
    (if .bootstrap then row("bootstrap_dir"; .bootstrap.mirrorDir), (.bootstrap.packages[] | row("bootstrap_package"; .)) else empty end),
    (if .mirrorlist.url then row("mirrorlist_url"; .mirrorlist.url) else empty end),
    (if .mirrorlist.file then row("mirrorlist_file"; .mirrorlist.file) else empty end),
    ((.mirrorlist.packages // [])[] | row("mirrorlist_package"; .)),
    (.extraPackages[] | row("extra"; .)),
    (.notes[] | row("note"; .)),
    (.repos[] | row("repo"; "\(.name)\(us)\(.include // "")\(us)\(.server // "")\(us)\(.sigLevel // "")")),
    (if .cpuLevels then row("cpu_levels"; "1"), (.cpuLevels | to_entries[] | row("cpu_level"; "\(.key)\(us)\(.value | join(" "))")) else empty end),
    (if .archMirrorOverride then row("override"; "\(if .archMirrorOverride.enabled then 1 else 0 end)\(us)\(.archMirrorOverride.stable)\(us)\(.archMirrorOverride.edge)") else empty end),
    (if .channels then row("channels"; "\(.channels.stable)\(us)\(.channels.edge)") else empty end)
  ' "$file")
  [[ -n $F_ID ]]
}

# Sin repos propios: se usan solo los oficiales de Arch.
flavor_uses_official_fallback() { ((${#F_REPO_NAMES[@]} == 0)); }

# Indices (en F_REPO_*) de los repos efectivos para un nivel de CPU. Sin cpuLevels: todos.
# Nivel sin soporte: ninguno. Sin repos: ninguno (respaldo a Arch oficial).
flavor_effective_repo_indexes() {
  local level=$1 i
  if ((!F_HAS_CPU_LEVELS)); then
    for i in "${!F_REPO_NAMES[@]}"; do printf '%s\n' "$i"; done
    return 0
  fi
  local wanted=" ${F_CPU_LEVELS[$level]:-} "
  for i in "${!F_REPO_NAMES[@]}"; do
    [[ $wanted == *" ${F_REPO_NAMES[$i]} "* ]] && printf '%s\n' "$i"
  done
  return 0
}

flavor_effective_repo_names() {
  local i
  while read -r i; do printf '%s\n' "${F_REPO_NAMES[$i]}"; done < <(flavor_effective_repo_indexes "$1")
}

# true si el flavor filtra por nivel de CPU y no tiene repos para el nivel dado.
flavor_level_unsupported() {
  ((F_HAS_CPU_LEVELS)) && [[ -z ${F_CPU_LEVELS[$1]+x} ]]
}
