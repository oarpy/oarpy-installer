#!/usr/bin/env bash
# oarpy-installer: arranque con un solo comando.
#   curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash
#   curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash -s -- --real
# Los argumentos se pasan tal cual a `node app.ts`. Este script solo descarga el codigo, instala
# Node en el ISO live de Arch (si falta) y lanza la app: no particiona ni toca discos. El modo
# real queda gobernado por las puertas de seguridad de la propia app.
#
# Variables: OARPY_REF (rama, tag o commit; por defecto main), OARPY_DIR (destino),
# OARPY_SRC (checkout local, sin descarga), OARPY_KEEP=1 (no borrar el temporal),
# OARPY_SHA256 (verifica el tarball), OARPY_SKIP_NPM=1 (no correr npm ci).
set -euo pipefail

main() {
  local repo="oarpy/oarpy-installer"
  local ref="${OARPY_REF:-main}"
  local min_node=24
  local work="" owned=0 app_dir="" rc=0

  say() { printf '[oarpy] %s\n' "$*" >&2; }
  die() { say "ERROR: $*"; exit 1; }

  cleanup() {
    if [ "$owned" = 1 ] && [ -n "$work" ] && [ "${OARPY_KEEP:-0}" != 1 ]; then
      rm -rf -- "$work"
    fi
  }
  trap cleanup EXIT

  in_live_iso() {
    grep -q 'archisobasedir=' /proc/cmdline 2>/dev/null && [ -d /run/archiso ]
  }

  node_ok() {
    command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 || return 1
    local major
    major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null)" || return 1
    [ "$major" -ge "$min_node" ] 2>/dev/null
  }

  ensure_node() {
    node_ok && return 0
    if in_live_iso && [ "$(id -u)" = 0 ]; then
      say "Node >= ${min_node} (y npm) no encontrado: instalando nodejs y npm con pacman en el ISO live..."
      pacman -Sy --noconfirm --needed nodejs npm >&2 || die "fallo pacman al instalar nodejs y npm."
      node_ok || die "despues de instalar, Node sigue sin cumplir la version >= ${min_node}."
      return 0
    fi
    say "ERROR: hace falta Node.js >= ${min_node} y npm, y no se instalan solos fuera del ISO live de Arch."
    say "En Arch y derivados: sudo pacman -S nodejs npm   (verifica que 'node --version' sea >= ${min_node})."
    say "Alternativas: nvm (nvm install ${min_node}) o el paquete 'nodejs-lts-*' que corresponda."
    exit 1
  }

  fetch_source() {
    if [ -n "${OARPY_SRC:-}" ]; then
      [ -f "${OARPY_SRC}/app.ts" ] || die "OARPY_SRC=${OARPY_SRC} no contiene app.ts."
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
    [ -f "${app_dir}/app.ts" ] || die "el tarball no contiene app.ts."
  }

  install_deps() {
    if [ "${OARPY_SKIP_NPM:-0}" = 1 ]; then
      say "OARPY_SKIP_NPM=1: se omite npm ci."
      return 0
    fi
    say "Instalando dependencias (npm ci --omit=dev)..."
    (cd "$app_dir" && npm ci --omit=dev --no-audit --no-fund >&2) || die "fallo npm ci."
  }

  has_arg() {
    local a
    for a in "${@:2}"; do [ "$a" = "$1" ] && return 0; done
    return 1
  }

  fetch_source
  ensure_node
  install_deps

  say "Lanzando: node app.ts $*"
  # Sin exec: el trap EXIT necesita correr para borrar el temporal.
  if has_arg --headless "$@"; then
    node "${app_dir}/app.ts" "$@" || rc=$?
  elif [ -t 0 ]; then
    node "${app_dir}/app.ts" "$@" || rc=$?
  elif ( : </dev/tty ) 2>/dev/null; then
    node "${app_dir}/app.ts" "$@" </dev/tty || rc=$?
  else
    say "ERROR: la TUI necesita una terminal y no hay /dev/tty disponible."
    say "Ejecutalo asi: bash <(curl -fsSL https://raw.githubusercontent.com/${repo}/main/install.sh)"
    exit 1
  fi
  exit "$rc"
}

main "$@"
