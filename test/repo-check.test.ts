import assert from "node:assert/strict"
import { test } from "node:test"
import { rewriteToRoot } from "../testing/repo-check.ts"

const ROOT = "/proj/tmp/repo-check/x"

test("repo-check: reescribe /etc/... a la raiz temporal, incluido el contenido del sed", () => {
  const out = rewriteToRoot("sed -i '/^\\[core\\]/i Include = /etc/pacman.d/oarpy-repos.conf' /etc/pacman.conf", ROOT)
  assert.equal(out, `sed -i '/^\\[core\\]/i Include = ${ROOT}/etc/pacman.d/oarpy-repos.conf' ${ROOT}/etc/pacman.conf`)
})

test("repo-check: no confunde URLs ni el /i de sed con rutas", () => {
  assert.doesNotThrow(() => rewriteToRoot("printf '%s\\n' 'Server = https://pkgs.omarchy.org/stable/$arch' > /etc/pacman.d/x", ROOT))
})

test("repo-check: aborta ante comandos prohibidos o rutas fuera de la raiz", () => {
  for (const cmd of ["pacman -U x", "pacman-key --init", "pacstrap /mnt", "mount /dev/x /mnt", "sgdisk -Z /dev/x", "mkfs.ext4 /dev/x", "arch-chroot /mnt", "sudo ls"]) {
    assert.throws(() => rewriteToRoot(cmd, ROOT), /prohibido/, cmd)
  }
  assert.throws(() => rewriteToRoot("cp a /var/lib/pacman/x", ROOT), /fuera de la raiz/)
  assert.throws(() => rewriteToRoot("cat /home/user/file", ROOT), /fuera de la raiz/)
})
