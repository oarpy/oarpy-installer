#!/usr/bin/env bash
# oarpy-installer: arranque con un solo comando desde el ISO live de Arch.
#   curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash -s -- --headless --answers <archivo.json>
# Los argumentos se pasan tal cual a `oarpy`. Este script solo descarga el codigo, instala gum en el ISO
# live (la TUI lo necesita; jq y bash ya vienen en el ISO) y lanza el instalador: no particiona ni toca
# discos. Lo que se borra lo decide el usuario en la TUI y lo controlan las puertas de seguridad.
#
# Variables: OARPY_REF (rama, tag o commit; por defecto main), OARPY_DIR (destino),
# OARPY_SRC (checkout local, sin descarga), OARPY_KEEP=1 (no borrar el temporal),
# OARPY_SHA256 (verifica el tarball).
set -euo pipefail

main() {
  local repo="oarpy/oarpy-installer"
  local ref="${OARPY_REF:-main}"
  local work="" owned=0 app_dir="" rc=0

  say() { printf '[oarpy] %s\n' "$*" >&2; }
  die() { say "ERROR: $*"; exit 1; }

  # shellcheck disable=SC2317  # se llama desde el trap EXIT
  cleanup() {
    if [ "$owned" = 1 ] && [ -n "$work" ] && [ "${OARPY_KEEP:-0}" != 1 ]; then
      rm -rf -- "$work"
    fi
  }
  trap cleanup EXIT

  in_live_iso() {
    grep -q 'archisobasedir=' /proc/cmdline 2>/dev/null && [ -d /run/archiso ]
  }

  has_arg() {
    local a
    for a in "${@:2}"; do [ "$a" = "$1" ] && return 0; done
    return 1
  }

  # jq siempre (viene en el ISO); gum solo para la TUI. En el ISO live se instalan con pacman.
  ensure_tools() {
    local -a missing=()
    command -v jq >/dev/null 2>&1 || missing+=(jq)
    if ! has_arg --headless "$@"; then command -v gum >/dev/null 2>&1 || missing+=(gum); fi
    [ "${#missing[@]}" = 0 ] && return 0
    if in_live_iso && [ "$(id -u)" = 0 ]; then
      say "Instalando ${missing[*]} con pacman en el ISO live..."
      pacman -Sy --noconfirm --needed "${missing[@]}" >&2 || die "falló pacman al instalar ${missing[*]}."
      return 0
    fi
    say "ERROR: faltan ${missing[*]}, y solo se instalan solos dentro del ISO live de Arch."
    say "En Arch y derivados: sudo pacman -S ${missing[*]}"
    exit 1
  }

  fetch_source() {
    if [ -n "${OARPY_SRC:-}" ]; then
      [ -x "${OARPY_SRC}/oarpy" ] || die "OARPY_SRC=${OARPY_SRC} no contiene el ejecutable oarpy."
      app_dir="$(cd "${OARPY_SRC}" && pwd)"
      say "Usando checkout local: ${app_dir}"
      return 0
    fi
    command -v curl >/dev/null 2>&1 || die "falta curl."
    command -v tar >/dev/null 2>&1 || die "falta tar."
    if [ -n "${OARPY_DIR:-}" ]; then
      work="${OARPY_DIR}"
      mkdir -p -- "$work"
    else
      work="$(mktemp -d "${TMPDIR:-/tmp}/oarpy.XXXXXX")"
      owned=1
    fi
    local url="https://codeload.github.com/${repo}/tar.gz/${ref}"
    local tarball="${work}/oarpy-installer.tar.gz"
    say "Descargando ${repo} (ref: ${ref})..."
    curl -fsSL --retry 3 -o "$tarball" "$url" || die "no se pudo descargar ${url}"
    if [ -n "${OARPY_SHA256:-}" ]; then
      local got
      got="$(sha256sum "$tarball" | cut -d' ' -f1)"
      if [ "$got" != "${OARPY_SHA256}" ]; then
        die "sha256 del tarball no coincide (esperado ${OARPY_SHA256}, obtenido ${got})."
      fi
      say "sha256 verificado."
    fi
    # Un tarball de git archive trae el commit en el encabezado pax (comment=<sha>).
    local sha
    sha="$( { gzip -dc "$tarball" 2>/dev/null | head -c 4096 | tr -d '\0' | grep -ao 'comment=[0-9a-f]\{40\}' | head -n1 | cut -d= -f2; } || true )"
    say "Ref: ${ref}  commit: ${sha:-desconocido}"
    app_dir="${work}/src"
    mkdir -p -- "$app_dir"
    tar -xzf "$tarball" -C "$app_dir" --strip-components=1 || die "no se pudo extraer el tarball."
    [ -x "${app_dir}/oarpy" ] || die "el tarball no contiene el ejecutable oarpy."
  }

  fetch_source
  ensure_tools "$@"

  say "Lanzando: oarpy $*"
  # Sin exec: el trap EXIT necesita correr para borrar el temporal.
  if has_arg --headless "$@"; then
    "${app_dir}/oarpy" "$@" || rc=$?
  elif [ -t 0 ]; then
    "${app_dir}/oarpy" "$@" || rc=$?
  elif ( : </dev/tty ) 2>/dev/null; then
    "${app_dir}/oarpy" "$@" </dev/tty || rc=$?
  else
    say "ERROR: la TUI necesita una terminal y no hay /dev/tty disponible."
    say "Ejecutalo así: bash <(curl -fsSL https://raw.githubusercontent.com/${repo}/main/install.sh)"
    exit 1
  fi
  exit "$rc"
}

main "$@"
