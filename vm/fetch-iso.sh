#!/usr/bin/env bash
# Descarga y verifica (sha256 + firma PGP) la ISO oficial de Arch en vm/cache/.
set -euo pipefail
cd "$(dirname "$0")"
CACHE="$PWD/cache"
BASE="https://geo.mirror.pkgbuild.com/iso/latest"
ISO=archlinux-x86_64.iso
mkdir -p "$CACHE"
cd "$CACHE"

verify() {
  echo "==> sha256"
  local want
  want=$(awk -v f="$ISO" '$2==f || $2=="*"f {print $1}' sha256sums.txt)
  [ -n "$want" ] || { echo "FALLO: $ISO no figura en sha256sums.txt" >&2; return 1; }
  echo "$want  $ISO" | sha256sum -c - || { echo "FALLO: sha256 no coincide" >&2; return 1; }

  echo "==> firma PGP (GNUPGHOME temporal)"
  export GNUPGHOME="$CACHE/gnupg"
  rm -rf "$GNUPGHOME"; mkdir -m 700 "$GNUPGHOME"
  gpg --batch --auto-key-locate clear,wkd -v --locate-external-key pierre@archlinux.org
  gpg --batch --status-fd 1 --verify "$ISO.sig" "$ISO" | tee gpg-verify.txt
  grep -q '^\[GNUPG:\] VALIDSIG ' gpg-verify.txt || { echo "FALLO: firma PGP invalida" >&2; return 1; }
  echo "==> OK: sha256 y firma verificados"
}

# Siempre se re-descargan los hashes/firma (chicos) para detectar ISOs nuevas.
curl -fL --retry 3 -o sha256sums.txt "$BASE/sha256sums.txt"
curl -fL --retry 3 -o "$ISO.sig" "$BASE/$ISO.sig"
if [ -f "$ISO" ] && verify >/dev/null 2>&1; then
  echo "ISO ya presente y verificada"
else
  curl -fL --retry 3 -C - -o "$ISO" "$BASE/$ISO"
fi
verify
