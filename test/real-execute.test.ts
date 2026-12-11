import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileLogger } from "../src/real/cli.ts"
import { test } from "node:test"
import { generatePlan, type PlanStep } from "../src/plan.ts"
import { createState, type InstallState } from "../src/state.ts"
import { CLEANUP_COMMANDS, createRedactor, executePlan, type ExecuteOptions, LIVE_LOG, TARGET_LOG } from "../src/real/execute.ts"
import type { RunRequest, Runner } from "../src/real/runner.ts"
import { TEST_DISKS } from "../testing/helpers.ts"

const PASSWORD = "claveSuperSecreta99"

function stateFor(patch: Partial<InstallState> = {}): InstallState {
  const state = createState({ disks: TEST_DISKS, cpu: { level: "v3", vendor: "AuthenticAMD", detected: true } })
  Object.assign(state, { username: "ana", password: PASSWORD, passwordConfirm: PASSWORD, disk: "/dev/vda", flavorId: "cachyos" }, patch)
  return state
}

interface Harness {
  calls: RunRequest[]
  out: string[]
  log: string[]
  options: ExecuteOptions
  stdout: () => string
}

/** Runner falso: registra cada comando; `failOn` devuelve el codigo de salida para un comando. */
function harness(patch: Partial<ExecuteOptions> = {}, plan = generatePlan(stateFor()), failOn: (req: RunRequest) => number = () => 0): Harness {
  const calls: RunRequest[] = []
  const out: string[] = []
  const log: string[] = []
  const runner: Runner = async (req) => {
    calls.push(req)
    return failOn(req)
  }
  return {
    calls,
    out,
    log,
    stdout: () => out.join(""),
    options: { plan, password: PASSWORD, runner, out: (t) => out.push(t), log: (t) => log.push(t), headless: true, ...patch },
  }
}

test("ejecuta todos los pasos en orden con OARPY-STEP y termina con OARPY-RESULT: OK", async () => {
  const plan = generatePlan(stateFor())
  const h = harness({ chrootCommand: "touch /root/oarpy-chroot-ok" }, plan)
  const result = await executePlan(h.options)
  assert.deepEqual(result, { ok: true, total: plan.length })
  const stepLines = h.stdout().split("\n").filter((l) => l.startsWith("OARPY-STEP "))
  // headless nunca corre "reboot": ese paso se informa como omitido
  assert.equal(stepLines.length, plan.length - 1)
  assert.equal(stepLines[0], `OARPY-STEP 1/${plan.length} ${plan[0]!.description}`)
  const numbers = stepLines.map((l) => Number(l.match(/^OARPY-STEP (\d+)\//)![1]))
  assert.deepEqual(numbers, numbers.map((_, i) => i + 1))
  assert.match(h.stdout(), new RegExp(`OARPY-SKIP ${plan.length}/${plan.length} .*no se reinicia`))
  assert.ok(h.stdout().trimEnd().endsWith("OARPY-RESULT: OK"))
  assert.ok(!h.calls.some((c) => c.command === "reboot"))
  // los comandos van en el orden del plan (el del chroot reemplaza a la shell interactiva)
  const commands = h.calls.map((c) => c.command).filter((c) => !c.startsWith("mkdir -p '/mnt/var/log'"))
  const expected = plan.filter((s) => s.command !== "reboot").map((s) => (s.phase === "shell" ? "arch-chroot /mnt sh -c 'touch /root/oarpy-chroot-ok'" : s.command))
  assert.deepEqual(commands, expected)
  // y el mismo texto va al log
  assert.equal(h.log.join(""), h.stdout())
})

test("el paso de shell headless corre arch-chroot /mnt sh -c <chrootCommand>; sin comando se omite", async () => {
  const withCmd = harness({ chrootCommand: "echo 'hola'; id" })
  await executePlan(withCmd.options)
  assert.ok(withCmd.calls.some((c) => c.command === `arch-chroot /mnt sh -c 'echo '\\''hola'\\''; id'`))
  const without = harness({})
  const result = await executePlan(without.options)
  assert.equal(result.ok, true)
  assert.ok(!without.calls.some((c) => /^arch-chroot \/mnt( |$)/.test(c.command) && /sh -c/.test(c.command)))
  assert.match(without.stdout(), /OARPY-SKIP \d+\/\d+ .*headless sin chrootCommand/)
})

test("un paso que falla corta: OARPY-RESULT: FAIL n/total, nada del cierre corre", async () => {
  const plan = generatePlan(stateFor())
  const failing = plan.findIndex((s) => /^pacstrap /.test(s.command))
  const h = harness({}, plan, (req) => (req.command.startsWith("pacstrap ") ? 1 : 0))
  const result = await executePlan(h.options)
  assert.deepEqual(result, { ok: false, failedStep: failing + 1, total: plan.length })
  const lines = h.stdout().trimEnd().split("\n")
  assert.equal(lines.at(-1), `OARPY-RESULT: FAIL ${failing + 1}/${plan.length} ${plan[failing]!.description}`)
  assert.ok(!h.stdout().includes("OARPY-RESULT: OK"))
  // despues del fallo solo corre la limpieza (log si /mnt/var/log existe, umount, cryptsetup close)
  const after = h.calls.slice(failing + 1).map((c) => c.command)
  assert.deepEqual(after, [`[ -d '/mnt/var/log' ] && cp '${LIVE_LOG}' '${TARGET_LOG}' || true`, ...CLEANUP_COMMANDS])
  assert.ok(!h.calls.slice(0, failing + 1).some((c) => /reboot|chpasswd|oarpy-installer\.log/.test(c.command)))
})

test("el log se copia a /mnt justo antes de la fase de cierre", async () => {
  const plan = generatePlan(stateFor())
  const h = harness({ chrootCommand: "true" }, plan)
  await executePlan(h.options)
  const copy = h.calls.findIndex((c) => c.command.includes(TARGET_LOG) && c.command.includes(LIVE_LOG))
  const umount = h.calls.findLastIndex((c) => c.command === "umount -R /mnt")
  const shell = h.calls.findIndex((c) => c.command.startsWith("arch-chroot /mnt sh -c"))
  assert.ok(copy > shell && copy === umount - 1, `copia=${copy} shell=${shell} umount=${umount}`)
  assert.equal(h.calls.filter((c) => c.command.includes(TARGET_LOG)).length, 1)
  assert.match(h.calls[copy]!.command, /^mkdir -p '\/mnt\/var\/log' && cp '\/var\/log\/oarpy-installer\.log' '\/mnt\/var\/log\/oarpy-installer\.log'$/)
})

test("la contraseña solo viaja por stdin: no esta en comandos, stdout ni log (aunque el comando la repita)", async () => {
  const plan = generatePlan(stateFor({ luks: true }))
  const h = harness({ chrootCommand: "true" }, plan)
  const echoing: Runner = async (req) => {
    h.calls.push(req)
    if (req.stdin !== undefined) req.onData(`leyo: ${req.stdin}`) // un comando que delata su stdin
    return 0
  }
  h.options.runner = echoing
  await executePlan(h.options)
  for (const call of h.calls) assert.equal(call.command.includes(PASSWORD), false, call.command)
  const withStdin = h.calls.filter((c) => c.stdin !== undefined)
  assert.deepEqual(
    withStdin.map((c) => [c.command, c.stdin]),
    [
      ["cryptsetup luksFormat --type luks2 --batch-mode --key-file=- /dev/vda2", PASSWORD],
      ["cryptsetup open --key-file=- /dev/vda2 cryptroot", PASSWORD],
      ["arch-chroot /mnt chpasswd", `ana:${PASSWORD}\n`],
    ],
  )
  assert.equal(h.stdout().includes(PASSWORD), false)
  assert.equal(h.log.join("").includes(PASSWORD), false)
  assert.match(h.stdout(), /leyo: \*\*\*/)
})

test("modo interactivo: abre la shell del chroot (no un runner) y pregunta antes de reiniciar", async () => {
  const plan = generatePlan(stateFor())
  let shells = 0
  const yes = harness({ headless: false, interactiveShell: () => (shells++, 3), confirmReboot: () => true }, plan)
  const result = await executePlan(yes.options)
  assert.equal(result.ok, true) // el codigo de la shell no es un error
  assert.equal(shells, 1)
  assert.ok(!yes.calls.some((c) => c.command === "arch-chroot /mnt"))
  assert.equal(yes.calls.at(-1)!.command, "reboot")
  // OARPY-RESULT: OK se imprime antes de reiniciar
  assert.ok(yes.stdout().indexOf("OARPY-RESULT: OK") < yes.stdout().indexOf(`OARPY-STEP ${plan.length}/${plan.length}`))
  const no = harness({ headless: false, interactiveShell: () => 0, confirmReboot: () => false }, plan)
  await executePlan(no.options)
  assert.ok(!no.calls.some((c) => c.command === "reboot"))
})

test("OARPY-SKIP/STEP cubren el plan entero (n/total consistente)", async () => {
  const plan: PlanStep[] = [
    { phase: "storage", description: "uno", command: "true" },
    { phase: "close", description: "cerrar", command: "umount -R /mnt" },
  ]
  const h = harness({}, plan)
  await executePlan(h.options)
  assert.match(h.stdout(), /OARPY-STEP 1\/2 uno\n\$ true\n/)
  assert.match(h.stdout(), /OARPY-STEP 2\/2 cerrar/)
})

// ---- limpieza y fallos (hallazgo 5) -------------------------------------------------------------

const cleanupCommands = [`[ -d '/mnt/var/log' ] && cp '${LIVE_LOG}' '${TARGET_LOG}' || true`, ...CLEANUP_COMMANDS]

test("el primer paso de storage limpia /mnt y cryptroot (rerun idempotente)", () => {
  const first = generatePlan(stateFor())[0]!
  assert.equal(first.phase, "storage")
  assert.equal(first.command, "umount -R /mnt 2>/dev/null || true; cryptsetup close cryptroot 2>/dev/null || true")
  assert.doesNotMatch(first.command, /swapoff/)
})

test("un runner que LANZA: FAIL n/total, limpieza de mejor esfuerzo, sin rechazo sin manejar", async () => {
  const plan = generatePlan(stateFor())
  const failing = plan.findIndex((s) => /^pacstrap /.test(s.command))
  const h = harness({}, plan)
  let cleanupSeen = 0
  h.options.runner = async (req) => {
    h.calls.push(req)
    if (req.command.startsWith("pacstrap ")) throw new Error("boom del runner")
    if (cleanupCommands.includes(req.command)) {
      cleanupSeen++
      throw new Error("la limpieza tambien lanza") // se ignora
    }
    return 0
  }
  const result = await executePlan(h.options)
  assert.deepEqual(result, { ok: false, failedStep: failing + 1, total: plan.length })
  assert.match(h.stdout(), /boom del runner/)
  assert.match(h.stdout(), new RegExp(`OARPY-RESULT: FAIL ${failing + 1}/${plan.length} `))
  assert.equal(cleanupSeen, 3)
  assert.deepEqual(h.calls.slice(failing + 1).map((c) => c.command), cleanupCommands)
})

test("interactiveShell que lanza: FAIL, limpieza, exit limpio (sin throw)", async () => {
  const plan = generatePlan(stateFor())
  const shell = plan.findIndex((s) => s.phase === "shell")
  const h = harness({ headless: false, interactiveShell: () => { throw new Error("sin tty") }, confirmReboot: () => true }, plan)
  const result = await executePlan(h.options)
  assert.deepEqual(result, { ok: false, failedStep: shell + 1, total: plan.length })
  assert.match(h.stdout(), /sin tty/)
  assert.match(h.stdout(), new RegExp(`OARPY-RESULT: FAIL ${shell + 1}/${plan.length} `))
  assert.ok(!h.stdout().includes("OARPY-RESULT: OK"))
  assert.deepEqual(h.calls.slice(-3).map((c) => c.command), cleanupCommands)
  assert.ok(!h.calls.some((c) => c.command === "reboot"))
  // tambien si interactiveShell devuelve una promesa rechazada
  const rejected = harness({ headless: false, interactiveShell: () => Promise.reject(new Error("rechazo")) }, plan)
  assert.equal((await executePlan(rejected.options)).ok, false)
})

test("el FAIL se imprime antes de la limpieza", async () => {
  const h = harness({}, generatePlan(stateFor()), (req) => (req.command.startsWith("pacstrap ") ? 1 : 0))
  const order: string[] = []
  const inner = h.options.runner
  h.options.runner = async (req) => {
    if (cleanupCommands.includes(req.command)) order.push(`${h.stdout().includes("OARPY-RESULT: FAIL") ? "fail-visible" : "fail-missing"}`)
    return inner(req)
  }
  await executePlan(h.options)
  assert.deepEqual(order, ["fail-visible", "fail-visible", "fail-visible"])
})

// ---- secretos (hallazgo 6) --------------------------------------------------------------------

test("createRedactor: contraseña partida entre chunks, de cualquier largo", () => {
  const run = (secret: string, chunks: string[]) => {
    const out: string[] = []
    const r = createRedactor(secret, (t) => out.push(t))
    for (const c of chunks) r.push(c)
    r.flush()
    return out.join("")
  }
  assert.equal(run("claveSuperSecreta99", ["leyo: claveSup", "erSecreta99 fin"]), "leyo: *** fin")
  assert.equal(run("claveSuperSecreta99", [..."ac claveSuperSecreta99!".split("")]), "ac ***!") // un caracter por chunk
  assert.equal(run("abc", ["xxab", "cyy", "ab"]), "xx***yyab") // el prefijo parcial final se emite en flush
  assert.equal(run("x", ["axb", "x"]), "a***b***") // largo 1
  assert.equal(run("ab", ["a", "b", "ab", "a"]), "******a")
  assert.equal(run("", ["tal cual"]), "tal cual") // sin contraseña no filtra nada
  assert.equal(run("secreto", ["sin nada que ocultar"]), "sin nada que ocultar") // solo si aparece
})

test("el ejecutor oculta la contraseña partida entre onData y de largo 1 o 2", async () => {
  for (const password of ["z", "zq", PASSWORD]) {
    const plan = generatePlan(stateFor({ password, passwordConfirm: password }))
    const h = harness({ password, chrootCommand: "true" }, plan)
    h.options.runner = async (req) => {
      h.calls.push(req)
      if (req.command.startsWith("pacstrap ")) {
        const half = Math.ceil(password.length / 2)
        req.onData(`clave=${password.slice(0, half)}`)
        req.onData(`${password.slice(half)}\n`)
      }
      return 0
    }
    await executePlan(h.options)
    assert.equal(h.stdout().includes(password), false, password)
    assert.equal(h.log.join("").includes(password), false, password)
    assert.match(h.stdout(), /clave=\*\*\*\n/)
  }
})

test("fileLogger crea el log con modo 0600", () => {
  const dir = mkdtempSync(join(tmpdir(), "oarpy-log-"))
  try {
    const path = join(dir, "x.log")
    const log = fileLogger(path)
    log("hola\n")
    log("mundo\n")
    assert.equal(readFileSync(path, "utf8"), "hola\nmundo\n")
    assert.equal(statSync(path).mode & 0o777, 0o600)
    // si el archivo ya existia con otro modo, se corrige
    const old = join(dir, "old.log")
    writeFileSync(old, "", { mode: 0o644 })
    fileLogger(old)("x")
    assert.equal(statSync(old).mode & 0o777, 0o600)
    // un path inescribible no lanza
    assert.doesNotThrow(() => fileLogger(join(dir, "no", "existe", "x.log"))("x"))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
