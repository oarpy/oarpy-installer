#!/usr/bin/env bash
# Verificacion de repos SIN root y SIN efectos en el host (necesita red: solo GET a los mirrors).
# Uso: tools/repo-check.sh [caso ...]   (casos: arch cachyos-v3 cachyos-v4 cachyos-znver4 omarchy endeavouros)
#
# Toma los comandos de repos del plan real (plan_generate), reescribe /etc/... a una raiz temporal bajo
# <proyecto>/tmp/repo-check/<caso>/ y los ejecuta ahi. Luego usa pacman/pacman-conf con --config y
# --dbpath propios. No toca /etc, /var/lib/pacman ni el keyring del host.
# Necesita: pacman, pacman-conf, fakeroot, unshare, bsdtar, curl, jq.
set -uo pipefail

OARPY_ROOT=$(cd "$(dirname "$0")/.." && pwd)
for lib in common flavors detect state packages plan; do
  # shellcheck source=/dev/null
  source "$OARPY_ROOT/lib/$lib.sh"
done
BASE="$OARPY_ROOT/tmp/repo-check"
ARCH_MIRROR='Server = https://geo.mirror.pkgbuild.com/$repo/os/$arch'
ARCH_REPOS=(core extra multilib)
FORBIDDEN='(^|[^[:alnum:]_-])(pacman -U|pacman-key|pacstrap|mount|umount|sgdisk|mkfs[.[:alnum:]]*|arch-chroot|sudo)([^[:alnum:]_-]|$)'
ALL_CASES=(arch cachyos-v3 cachyos-v4 cachyos-znver4 omarchy endeavouros)

abort() { echo "ABORTADO: $*" >&2; exit 2; }

case_def() {
  CASE_NETWORK=1
  case $1 in
    arch) CASE_FLAVOR=arch CASE_LEVEL=v3 CASE_ORDER="${ARCH_REPOS[*]}" ;;
    cachyos-v3) CASE_FLAVOR=cachyos CASE_LEVEL=v3 CASE_ORDER="cachyos-v3 cachyos-core-v3 cachyos-extra-v3 cachyos ${ARCH_REPOS[*]}" ;;
    cachyos-v4) CASE_FLAVOR=cachyos CASE_LEVEL=v4 CASE_NETWORK=0 CASE_ORDER="cachyos-v4 cachyos-core-v4 cachyos-extra-v4 cachyos ${ARCH_REPOS[*]}" ;;
    cachyos-znver4) CASE_FLAVOR=cachyos CASE_LEVEL=znver4 CASE_NETWORK=0 CASE_ORDER="cachyos-znver4 cachyos-core-znver4 cachyos-extra-znver4 cachyos ${ARCH_REPOS[*]}" ;;
    omarchy) CASE_FLAVOR=omarchy CASE_LEVEL=v3 CASE_ORDER="${ARCH_REPOS[*]} omarchy" ;;
    endeavouros) CASE_FLAVOR=endeavouros CASE_LEVEL=v3 CASE_ORDER="${ARCH_REPOS[*]} endeavouros" ;;
    *) return 1 ;;
  esac
}

# Reescribe /etc/... a la raiz temporal y aborta si queda alguna ruta absoluta fuera de ella o si el
# comando es de los que nunca deben correr aca.
rewrite_to_root() {
  local command=$1 root=$2 rewritten path
  [[ $command =~ $FORBIDDEN ]] && abort "comando prohibido: $command"
  rewritten=${command//\/etc\//$root/etc/}
  # Rutas absolutas: un directorio raiz conocido, o dos componentes (no el /i de un sed ni //host de una URL).
  while read -r path; do
    [[ -z $path ]] && continue
    [[ $path == "$root/"* ]] || abort "ruta fuera de la raiz temporal ($path) en: $command"
  done < <(grep -oE "(^|[[:space:]'\"=])/(etc|usr|var|mnt|tmp|home|root|dev|proc|sys|opt|boot|run|bin|sbin|lib[[:alnum:]]*|srv|media)(/[^[:space:]'\"]*)?" <<<"$rewritten" | sed -E "s/^[[:space:]'\"=]//")
  printf '%s' "$rewritten"
}

CHECKS=() NOTES=()
check() { CHECKS+=("$1"$'\x1f'"$2"$'\x1f'"${3:0:220}"); }
tail3() { tail -n 3 <<<"$1" | tr '\n' '|' | cut -c1-220; }

pacman_args() { echo --config "$2" --dbpath "$1/db" --cachedir "$1/cache" --logfile "$1/log" --gpgdir "$1/gnupg"; }

sync_dbs() {
  local root=$1 conf=$2
  rm -rf "$root/db" && mkdir -p "$root/db"
  # shellcheck disable=SC2046
  LC_ALL=C fakeroot pacman -Sy $(pacman_args "$root" "$conf") --noconfirm 2>&1
}

repo_of() {
  # shellcheck disable=SC2046
  LC_ALL=C pacman -Si $(pacman_args "$1" "$2") "$3" 2>/dev/null | awk -F': ' '/^Repository/ {print $2; exit}' | tr -d ' '
}

# Baja y extrae los paquetes *mirrorlist* con la misma logica curl|grep del plan (bootstrap_command).
fetch_mirrorlists() {
  local root=$1 pkg i cmd resolve dir file stage
  for pkg in "${F_BOOTSTRAP_PACKAGES[@]}"; do
    [[ $pkg == *mirrorlist ]] || continue
    cmd=""
    for i in "${!PLAN_CMD[@]}"; do
      [[ ${PLAN_PHASE[$i]} == repos && ${PLAN_CMD[$i]} == "file=\$(curl"* && ${PLAN_CMD[$i]} == *"'$pkg-[0-9]"* ]] && cmd=${PLAN_CMD[$i]}
    done
    if [[ -z $cmd ]]; then check 0 "mirrorlist $pkg" "el plan no trae el comando de resolucion"; continue; fi
    resolve=${cmd%%; pacman -U --noconfirm *}
    dir=${cmd##*; pacman -U --noconfirm }
    dir=${dir%\$file}
    [[ $dir =~ ^https://[^[:space:]]+/$ ]] || abort "mirrorDir inesperado: $dir"
    [[ $resolve =~ $FORBIDDEN ]] && abort "comando prohibido: $resolve"
    if ! file=$(cd "$root" && bash -c "$resolve; printf '%s' \"\$file\"" 2>&1) || [[ -z $file ]]; then
      check 0 "mirrorlist $pkg" "no se pudo resolver el archivo: $file"
      continue
    fi
    if ! curl -fsSL -o "$root/cache/$file" "$dir$file"; then check 0 "mirrorlist $pkg" "descarga fallida"; continue; fi
    stage="$root/cache/extract-$pkg"
    mkdir -p "$stage"
    bsdtar -xf "$root/cache/$file" -C "$stage" --include 'etc/pacman.d/*mirrorlist*' 2>/dev/null
    local -a got=()
    for f in "$stage"/etc/pacman.d/*; do
      [[ -f $f && ${f##*/} != mirrorlist ]] || continue
      cp "$f" "$root/etc/pacman.d/" && got+=("${f##*/}")
    done
    MIRROR_FILES+=("$file")
    if ((${#got[@]})); then check 1 "mirrorlist $pkg" "$file -> ${got[*]}"; else check 0 "mirrorlist $pkg" "bsdtar no extrajo nada"; fi
  done
}

# Keyring temporal rootless: pacman-key corre en un namespace propio (unshare -rm) con un tmpfs en
# /run/user (gpg-agent lo busca). Si dirmngr no puede bajar la key, GET HKP con curl + --add.
setup_temp_keyring() {
  local root=$1 conf=$2 i id ks code
  local script="$root/cache/keys.sh"
  cat >"$script" <<'EOF'
mount -t tmpfs tmpfs /run/user && mkdir -m700 /run/user/0 || exit 90
K="--config $CONF --gpgdir $GPG"
pacman-key $K --init || exit 91
pacman-key $K --populate archlinux || exit 92
if [ -n "$KEYID" ]; then
  pacman-key $K --recv-keys "$KEYID" ${KEYSERVER:+--keyserver "$KEYSERVER"} ||
    { curl -fsSL "https://$KEYSERVER/pks/lookup?op=get&options=mr&search=0x$KEYID" -o "$ASC" && pacman-key $K --add "$ASC"; } || exit 93
  pacman-key $K --lsign-key "$KEYID" || exit 94
fi
gpgconf --homedir "$GPG" --kill all
EOF
  KEY_LOG=() KEYED=1
  local -a ids=("${F_KEY_IDS[@]}") servers=("${F_KEY_SERVERS[@]}")
  ((${#ids[@]})) || { ids=(""); servers=(""); }
  for i in "${!ids[@]}"; do
    id=${ids[$i]} ks=${servers[$i]}
    [[ -z $id || $id =~ ^[0-9A-Fa-f]+$ ]] || abort "key id invalido: $id"
    [[ -z $ks || $ks =~ ^[A-Za-z0-9.-]+$ ]] || abort "keyserver invalido: $ks"
    code=0
    LC_ALL=C CONF=$conf GPG=$root/gnupg KEYID=$id KEYSERVER=$ks ASC=$root/cache/key-$i.asc \
      timeout 300 unshare -rm sh "$script" >"$root/cache/keys-$i.out" 2>&1 || code=$?
    KEY_LOG+=("${id: -8}${id:+: }exit $code")
    ((code == 0)) || KEYED=0
  done
}

run_case() {
  local id=$1 root conf out i order want
  case_def "$id" || abort "caso desconocido: $id"
  root="$BASE/$id"
  [[ $root == "$OARPY_ROOT/tmp/repo-check/"* ]] || abort "raiz temporal invalida: $root"
  rm -rf "$root"
  mkdir -p "$root/etc/pacman.d" "$root/db" "$root/cache" "$root/gnupg"
  : >"$root/log"
  conf="$root/etc/pacman.conf"
  {
    printf '%s\n' "[options]" "Architecture = auto" "SigLevel = Required DatabaseOptional" "LocalFileSigLevel = Optional" ""
    for i in "${ARCH_REPOS[@]}"; do printf '[%s]\nInclude = %s/etc/pacman.d/mirrorlist\n\n' "$i" "$root"; done
  } >"$conf"
  printf '%s\n' "$ARCH_MIRROR" >"$root/etc/pacman.d/mirrorlist"

  CHECKS=() NOTES=() MIRROR_FILES=() SIG="no aplica (solo parseo)"
  state_init "$CASE_LEVEL" AuthenticAMD 1 /dev/vda
  S_FLAVOR=$CASE_FLAVOR S_USERNAME=ana S_PASSWORD=x S_PASSWORD_CONFIRM=x
  S_OPTIONAL=(base-devel linux-headers vim neovim openssh htop man-db reflector)
  flavor_load "$CASE_FLAVOR" || abort "flavor invalido: $CASE_FLAVOR"
  plan_generate

  # Las mirrorlists van antes: el Include se resuelve al parsear, no al escribir.
  ((CASE_NETWORK || F_HAS_BOOTSTRAP)) && fetch_mirrorlists "$root"
  local n=0
  for i in "${!PLAN_CMD[@]}"; do
    [[ ${PLAN_PHASE[$i]} == repos ]] || continue
    [[ ${PLAN_CMD[$i]} == *"/mnt"* || ${PLAN_CMD[$i]} == "pacman "* ]] && continue
    [[ ${PLAN_CMD[$i]} == *"$REPOS_DROPIN"* || ${PLAN_CMD[$i]} =~ /etc/pacman\.conf ]] || continue
    n=$((n + 1))
    if out=$(cd "$root" && PATH="$root/bin:$PATH" bash -c "$(rewrite_to_root "${PLAN_CMD[$i]}" "$root")" 2>&1); then
      check 1 "plan: ${PLAN_DESC[$i]:0:80}" ok
    else
      check 0 "plan: ${PLAN_DESC[$i]:0:80}" "$(tail3 "$out")"
    fi
  done
  local -a eff
  mapfile -t eff < <(flavor_effective_repo_names "$CASE_LEVEL")
  ((${#eff[@]} > 0 && n < 2)) && check 0 "pasos de edicion del plan" "solo $n pasos encontrados"

  # Orden de repos.
  order=$(LC_ALL=C pacman-conf --config "$conf" --repo-list 2>&1 | tr '\n' ' ')
  want="$CASE_ORDER "
  if [[ $order == "$want" ]]; then check 1 "orden de repos (pacman-conf --repo-list)" "$order"
  else check 0 "orden de repos (pacman-conf --repo-list)" "esperado [$want] obtenido [$order]"; fi
  local probe="core" name servers
  for name in $CASE_ORDER; do [[ $name =~ ^(cachyos-v3|cachyos-v4|cachyos-znver4|omarchy|endeavouros)$ ]] && { probe=$name; break; }; done
  local -a probes=("$probe")
  [[ $CASE_FLAVOR == cachyos ]] && probes+=(cachyos)
  for name in "${probes[@]}"; do
    servers=$(LC_ALL=C pacman-conf --config "$conf" --repo "$name" Server 2>&1)
    if [[ -n $servers ]] && ! grep -qv '^https://' <<<"$servers"; then
      check 1 "Server de [$name]" "$(wc -l <<<"$servers") servers, p.ej. $(head -1 <<<"$servers")"
    else
      check 0 "Server de [$name]" "sin servers: $(tail3 "$servers")"
    fi
  done
  ((CASE_NETWORK)) || return 0

  # Bases de datos: SigLevel real con keyring vacio; si falla, keyring temporal con la key del flavor;
  # si falla, SigLevel = Never SOLO en la copia temporal (las firmas quedan sin probar).
  local used=$conf synced=0
  if out=$(sync_dbs "$root" "$conf"); then
    check 1 "pacman -Sy (SigLevel real, keyring vacio)" "$(tail3 "$out")"
    SIG="bases: sin firma o sin keys que verificar; "
    synced=1
  else
    NOTES+=("-Sy con SigLevel real y keyring vacio fallo: $(tail3 "$out")")
  fi
  setup_temp_keyring "$root" "$conf"
  NOTES+=("keyring temporal: ${KEY_LOG[*]}")
  if ((KEYED && !synced)); then
    if out=$(sync_dbs "$root" "$conf"); then
      check 1 "pacman -Sy (SigLevel real + keyring temporal)" "bases verificadas con la key importada"
      SIG="bases: FIRMAS VERIFICADAS con keyring temporal; "
      synced=1
    else
      check 0 "pacman -Sy (SigLevel real + keyring temporal)" "$(tail3 "$out")"
    fi
  fi
  if ((synced)); then
    local pkg=${F_KEYRING_PACKAGES[0]:-}
    if [[ -n $pkg ]] && ((KEYED)); then
      # shellcheck disable=SC2046
      if out=$(LC_ALL=C fakeroot pacman -Sw $(pacman_args "$root" "$conf") --noconfirm "$pkg" 2>&1); then
        check 1 "firma de paquete: -Sw $pkg (SigLevel real)" "$(tail3 "$out")"
        SIG+="paquete $pkg verificado con SigLevel real"
      else
        check 0 "firma de paquete: -Sw $pkg (SigLevel real)" "$(tail3 "$out")"
        SIG+="paquete $pkg FALLO la verificacion"
      fi
    else
      SIG+="paquetes: no verificados"
    fi
  else
    used="$root/etc/pacman.nosig.conf"
    sed -E 's/^(SigLevel|LocalFileSigLevel)[[:space:]]*=.*$/\1 = Never/' "$conf" >"$used"
    SIG="NO PROBADA (se uso SigLevel = Never solo en la copia temporal)"
    if out=$(sync_dbs "$root" "$used"); then check 1 "pacman -Sy (SigLevel = Never, firmas NO verificadas)" "$(tail3 "$out")"; synced=1
    else check 0 "pacman -Sy (SigLevel = Never, firmas NO verificadas)" "$(tail3 "$out")"; fi
  fi
  ((synced)) || return 0

  # Paquetes.
  exists() {
    local pkg=$1 re=${2:-} repo
    repo=$(repo_of "$root" "$used" "$pkg")
    if [[ -n $repo ]] && { [[ -z $re ]] || [[ $repo =~ $re ]]; }; then
      check 1 "$pkg${re:+ desde $re}" "-Si $pkg: Repository = $repo"
    else
      check 0 "$pkg${re:+ desde $re}" "-Si $pkg: Repository = ${repo:-NO ENCONTRADO}"
    fi
  }
  case $id in
    cachyos-v3)
      exists linux-cachyos
      exists linux-cachyos-headers
      local seen="" p
      for p in glibc bash zlib coreutils; do seen+="$p=$(repo_of "$root" "$used" "$p") "; done
      if [[ $seen =~ =cachyos-(core-|extra-)?v3[[:space:]] ]]; then check 1 "prioridad: paquete core viene de cachyos-*-v3" "$seen"
      else check 0 "prioridad: paquete core viene de cachyos-*-v3" "$seen"; fi
      exists cachyos-keyring
      exists cachyos-mirrorlist
      ;;
    omarchy) exists omarchy-keyring '^omarchy$'; exists yay '^omarchy$'; exists expat '^(core|extra)$'; exists hyprland '^(core|extra)$' ;;
    endeavouros) exists endeavouros-keyring '^endeavouros$'; exists endeavouros-mirrorlist '^endeavouros$'; exists pacman '^core$' ;;
    arch) exists linux '^core$'; exists base '^core$' ;;
  esac
  local pacstrap list
  pacstrap=${PLAN_CMD[$(for i in "${!PLAN_PHASE[@]}"; do [[ ${PLAN_PHASE[$i]} == pacstrap ]] && echo "$i"; done)]}
  list=${pacstrap#* /mnt }
  local -a pkgs
  read -r -a pkgs <<<"$list"
  # shellcheck disable=SC2046
  out=$(LC_ALL=C pacman -Sddp --print-format '%r/%n' $(pacman_args "$root" "$used") "${pkgs[@]}" 2>&1)
  local code=$? missing
  missing=$(grep -oE 'target not found: [^[:space:]]+' <<<"$out" | cut -d' ' -f4 | tr '\n' ' ')
  if ((code == 0)) && [[ -z $missing ]]; then
    check 1 "lista de pacstrap (${#pkgs[@]} paquetes) resuelve" "$(head -6 <<<"$out" | tr '\n' ' ')..."
  else
    check 0 "lista de pacstrap (${#pkgs[@]} paquetes) resuelve" "${missing:+FALTAN: $missing}$(tail3 "$out")"
  fi
}

main() {
  local t0=$SECONDS id c failed=0
  local -a ids=("$@")
  ((${#ids[@]})) || ids=("${ALL_CASES[@]}")
  for id in "${ids[@]}"; do case_def "$id" || abort "casos validos: ${ALL_CASES[*]}"; done
  for c in pacman pacman-conf fakeroot unshare bsdtar curl jq; do
    command -v "$c" >/dev/null 2>&1 || abort "falta $c"
  done
  mkdir -p "$BASE"
  local report=""
  for id in "${ids[@]}"; do
    echo "... $id"
    run_case "$id"
    report+=$'\n'"=== $id ==="$'\n'
    for c in "${CHECKS[@]}"; do
      IFS=$'\x1f' read -r ok name evidence <<<"$c"
      ((ok)) || failed=$((failed + 1))
      report+="$( ((ok)) && echo PASS || echo FAIL)  $name"$'\n'"      $evidence"$'\n'
    done
    ((${#MIRROR_FILES[@]})) && report+="  mirrorlists resueltas: ${MIRROR_FILES[*]}"$'\n'
    report+="  firmas: $SIG"$'\n'
    for c in "${NOTES[@]}"; do report+="  nota: $c"$'\n'; done
  done
  printf '%s\n' "$report"
  echo "$( ((failed == 0)) && echo OK || echo "$failed FAIL") en $((SECONDS - t0)) s"
  ((failed == 0))
}

# Solo corre si se ejecuta (los tests cargan este archivo para probar rewrite_to_root).
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
