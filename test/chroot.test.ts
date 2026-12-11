import assert from "node:assert/strict"
import { test } from "node:test"
import { chrootArgs, chrootShellLines, openChrootShell, runChrootShell, type SpawnShell } from "../src/chroot.ts"
import { createState } from "../src/state.ts"
import { TEST_DISKS } from "../testing/helpers.ts"

const state = (luks: boolean) => {
  const s = createState({ disks: TEST_DISKS, cpu: { level: "v3", vendor: "AuthenticAMD", detected: true } })
  s.username = "ana"
  s.luks = luks
  return s
}

test("chrootShellLines marca lo simulado e incluye la shell y el cierre", () => {
  const text = chrootShellLines(state(true)).join("\n")
  assert.match(text, /SIMULADO/)
  assert.match(text, /\$ arch-chroot \/mnt/)
  assert.match(text, /\$ umount -R \/mnt/)
  assert.match(text, /\$ cryptsetup close cryptroot/)
  assert.doesNotMatch(chrootShellLines(state(false)).join("\n"), /cryptsetup/)
})

test("openChrootShell en dry-run escribe a stderr y no lanza procesos", () => {
  const original = process.stderr.write
  let out = ""
  process.stderr.write = ((chunk: string) => ((out += chunk), true)) as typeof process.stderr.write
  try {
    openChrootShell(state(false), { dryRun: true })
  } finally {
    process.stderr.write = original
  }
  assert.match(out, /arch-chroot \/mnt/)
})

test("modo real: la shell es `arch-chroot /mnt` con stdio inherit y devuelve el codigo de salida", () => {
  const calls: { command: string; args: string[]; stdio: unknown }[] = []
  const spawn: SpawnShell = (command, args, options) => {
    calls.push({ command, args, stdio: options.stdio })
    return { status: 7 }
  }
  assert.equal(openChrootShell(state(false), { dryRun: false, spawn }), 7)
  assert.deepEqual(calls, [{ command: "arch-chroot", args: ["/mnt"], stdio: "inherit" }])
  assert.equal(runChrootShell(() => ({ status: null })), 1)
  assert.throws(() => runChrootShell(() => ({ status: null, error: new Error("ENOENT") })), /No se pudo lanzar arch-chroot/)
})

test("chrootArgs: shell interactiva o sh -c <comando>", () => {
  assert.deepEqual(chrootArgs(), ["/mnt"])
  assert.deepEqual(chrootArgs("touch /root/x"), ["/mnt", "sh", "-c", "touch /root/x"])
})

test("dry-run no lanza nada aunque haya un spawn inyectado", () => {
  let launched = 0
  const original = process.stderr.write
  process.stderr.write = (() => true) as typeof process.stderr.write
  try {
    assert.equal(openChrootShell(state(false), { dryRun: true, spawn: () => (launched++, { status: 0 }) }), 0)
  } finally {
    process.stderr.write = original
  }
  assert.equal(launched, 0)
})
