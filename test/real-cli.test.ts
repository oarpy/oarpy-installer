import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { type Deps, parseCli, planLines, runHeadless, runRealInteractive } from "../src/real/cli.ts"
import type { GateProbe } from "../src/real/gates.ts"
import type { Runner } from "../src/real/runner.ts"
import { generatePlan } from "../src/plan.ts"
import { answersToState, parseAnswers } from "../src/real/answers.ts"
import { fakeProbe } from "../testing/gate-probe.ts"
import { GOOD } from "../testing/answers.ts"

const APP = fileURLToPath(new URL("../app.ts", import.meta.url))

const liveProbe: GateProbe = fakeProbe({ types: { "/dev/vda": "disk" } })

function deps(patch: Partial<Deps> & { answers?: unknown } = {}) {
  const out: string[] = []
  const err: string[] = []
  const log: string[] = []
  const commands: { command: string; stdin?: string }[] = []
  const runner: Runner = async (req) => {
    commands.push({ command: req.command, stdin: req.stdin })
    return 0
  }
  const d: Deps = {
    probe: liveProbe,
    runner,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    log: (t) => log.push(t),
    readFile: () => JSON.stringify(patch.answers ?? GOOD),
    cpu: { level: "v3", vendor: "AuthenticAMD", detected: true },
    ...patch,
  }
  return { d, out, err, log, commands }
}

test("parseCli: combinaciones validas e invalidas", () => {
  assert.deepEqual(parseCli([]), { ok: true, options: { real: false, headless: false } })
  assert.deepEqual(parseCli(["--real"]), { ok: true, options: { real: true, headless: false } })
  assert.deepEqual(parseCli(["--real", "--headless", "--answers", "a.json"]), { ok: true, options: { real: true, headless: true, answers: "a.json" } })
  assert.deepEqual(parseCli(["--headless", "--answers=a.json"]), { ok: true, options: { real: false, headless: true, answers: "a.json" } })
  for (const bad of [["--headless"], ["--answers", "a.json"], ["--real", "--wat"], ["--headless", "--answers"], ["--headless", "--answers", "--real"]]) {
    assert.equal(parseCli(bad).ok, false, bad.join(" "))
  }
})

test("--headless sin --real imprime el plan (dry-run) y sale 0 sin ejecutar nada ni pedir gates", async () => {
  const h = deps({ probe: { ...liveProbe, exists: () => false, uid: () => 1000 } })
  const code = await runHeadless({ real: false, headless: true, answers: "x.json" }, h.d)
  assert.equal(code, 0)
  const text = h.out.join("")
  assert.match(text, /^DRY-RUN/)
  assert.match(text, /\[2\/\d+\] Borrar la tabla de particiones de \/dev\/vda/)
  assert.match(text, /\$ printf %s 'ana:<contraseña>' \| arch-chroot \/mnt chpasswd/)
  assert.match(text, /console=ttyS0,115200/)
  assert.equal(text.includes(GOOD.password), false)
  assert.equal(h.commands.length, 0)
  assert.equal(h.err.length, 0)
})

test("planLines numera los pasos n/total", () => {
  const parsed = parseAnswers(GOOD)
  assert.ok(parsed.ok)
  const built = answersToState(parsed.answers, { cpu: { level: "v3", vendor: "AuthenticAMD", detected: true } })
  assert.ok(built.ok)
  const plan = generatePlan(built.state)
  const lines = planLines(plan)
  assert.equal(lines.length, plan.length * 2)
  assert.match(lines.at(-2)!, new RegExp(`^\\[${plan.length}/${plan.length}\\] `))
})

test("--real --headless con gates OK ejecuta el plan, con la contraseña solo por stdin", async () => {
  const h = deps()
  const code = await runHeadless({ real: true, headless: true, answers: "x.json" }, h.d)
  assert.equal(code, 0)
  assert.match(h.out.join(""), /OARPY-RESULT: OK\n$/)
  assert.ok(h.commands.some((c) => c.command === "arch-chroot /mnt sh -c 'touch /root/oarpy-chroot-ok'"))
  assert.ok(h.commands.some((c) => c.command === "arch-chroot /mnt chpasswd" && c.stdin === `ana:${GOOD.password}\n`))
  for (const c of h.commands) assert.equal(c.command.includes(GOOD.password), false)
  assert.equal(h.out.join("").includes(GOOD.password), false)
  assert.equal(h.log.join("").includes(GOOD.password), false)
  assert.ok(!h.commands.some((c) => c.command === "reboot"))
})

test("--real --headless: cada puerta que falla sale con 2 y nada se ejecuta", async () => {
  const cases: [string, Partial<GateProbe>, RegExp][] = [
    ["sin ISO", { exists: (p) => p === "/sys/firmware/efi", isMountpoint: () => false }, /1\/5.*ISO live/],
    ["sin root", { uid: () => 1000 }, /2\/5.*root/],
    ["sin UEFI", { exists: (p) => p === "/run/archiso" }, /3\/5.*UEFI/],
    ["disco inexistente", { blockType: () => null }, /4\/5.*no existe/],
    ["disco del ISO", { bootDisk: () => "/dev/vda" }, /4\/5.*arrancó el ISO/],
  ]
  for (const [name, patch, re] of cases) {
    const h = deps({ probe: { ...liveProbe, ...patch } })
    const code = await runHeadless({ real: true, headless: true, answers: "x.json" }, h.d)
    assert.equal(code, 2, name)
    assert.match(h.err.join(""), re, name)
    assert.equal(h.commands.length, 0, name)
  }
  // disco no virtio sin OARPY_I_KNOW_THIS_WIPES
  const sda = deps({ answers: { ...GOOD, disk: "/dev/sda" }, probe: { ...liveProbe, blockType: () => "disk" } })
  assert.equal(await runHeadless({ real: true, headless: true, answers: "x.json" }, sda.d), 2)
  assert.match(sda.err.join(""), /5\/5.*OARPY_I_KNOW_THIS_WIPES=\/dev\/sda/)
  assert.equal(sda.commands.length, 0)
  const ok = deps({ answers: { ...GOOD, disk: "/dev/sda" }, probe: { ...liveProbe, blockType: () => "disk", env: (n) => (n === "OARPY_I_KNOW_THIS_WIPES" ? "/dev/sda" : undefined) } })
  assert.equal(await runHeadless({ real: true, headless: true, answers: "x.json" }, ok.d), 0)
})

test("respuestas invalidas o ilegibles salen con 2 sin ejecutar", async () => {
  const bad = deps({ answers: { ...GOOD, surprise: true } })
  assert.equal(await runHeadless({ real: true, headless: true, answers: "x.json" }, bad.d), 2)
  assert.match(bad.err.join(""), /clave desconocida: "surprise"/)
  const missing = deps({ readFile: () => { throw new Error("ENOENT") } })
  assert.equal(await runHeadless({ real: false, headless: true, answers: "nada.json" }, missing.d), 2)
  assert.equal(bad.commands.length + missing.commands.length, 0)
})

test("un paso que falla da exit 1 y OARPY-RESULT: FAIL", async () => {
  const h = deps({ runner: async (req) => (req.command.startsWith("pacstrap") ? 1 : 0) })
  const code = await runHeadless({ real: true, headless: true, answers: "x.json" }, h.d)
  assert.equal(code, 1)
  assert.match(h.out.join(""), /OARPY-RESULT: FAIL \d+\/\d+ Instalar la base minima con el kernel linux-cachyos\n$/)
})

test("runRealInteractive aplica las puertas del disco y rechaza el modo manual", async () => {
  const parsed = parseAnswers(GOOD)
  assert.ok(parsed.ok)
  const built = answersToState(parsed.answers, { cpu: { level: "v3", vendor: "AuthenticAMD", detected: true } })
  assert.ok(built.ok)
  const blocked = deps({ probe: { ...liveProbe, uid: () => 1000 } })
  assert.equal(await runRealInteractive(built.state, blocked.d, {}), 2)
  const manual = deps()
  assert.equal(await runRealInteractive({ ...built.state, partitionMode: "manual" }, manual.d, {}), 2)
  assert.equal(blocked.commands.length + manual.commands.length, 0)
  const ok = deps()
  let shells = 0
  assert.equal(await runRealInteractive(built.state, ok.d, { interactiveShell: () => (shells++, 0), confirmReboot: () => false }), 0)
  assert.equal(shells, 1)
})

test("node app.ts --real y --real --headless fallan en ESTE host (no es el ISO live) con exit 2", () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [APP, ...args], { encoding: "utf8", timeout: 20000 })
  const tui = run("--real")
  assert.equal(tui.status, 2)
  assert.match(tui.stderr, /PUERTA DE SEGURIDAD 1\/5/)
  const headless = run("--real", "--headless", "--answers", "/nonexistent.json")
  assert.equal(headless.status, 2)
  assert.match(headless.stderr, /PUERTA DE SEGURIDAD 1\/5.*\/run\/archiso/)
  const usage = run("--headless")
  assert.equal(usage.status, 2)
  assert.match(usage.stderr, /--answers/)
})

test("el disco se canoniza: /dev/live -> /dev/vdb se usa en todo el plan y en las puertas", async () => {
  const realpath = (p: string) => (p === "/dev/live" ? "/dev/vdb" : p)
  const probe = fakeProbe({ realpath, types: { "/dev/vdb": "disk" } })
  const h = deps({ answers: { ...GOOD, disk: "/dev/live" }, probe })
  const code = await runHeadless({ real: true, headless: true, answers: "x.json" }, h.d)
  assert.equal(code, 0)
  const wipe = h.commands.find((c) => c.command.startsWith("wipefs"))!
  assert.equal(wipe.command, "wipefs -af /dev/vdb && sgdisk --zap-all /dev/vdb")
  assert.ok(!h.commands.some((c) => c.command.includes("/dev/live")))
  // si /dev/vdb es el ISO (iso9660), el alias tampoco lo esquiva y no se ejecuta nada
  const iso = deps({ answers: { ...GOOD, disk: "/dev/live" }, probe: fakeProbe({ realpath, types: { "/dev/vdb": "disk" }, fstypes: () => ["iso9660"], bootDisk: () => null }) })
  assert.equal(await runHeadless({ real: true, headless: true, answers: "x.json" }, iso.d), 2)
  assert.equal(iso.commands.length, 0)
  // idem en el flujo interactivo
  const parsed = parseAnswers({ ...GOOD, disk: "/dev/live" })
  assert.ok(parsed.ok)
  const built = answersToState(parsed.answers, { cpu: { level: "v3", vendor: "AuthenticAMD", detected: true } })
  assert.ok(built.ok)
  const inter = deps({ probe })
  assert.equal(await runRealInteractive(built.state, inter.d, { interactiveShell: () => 0, confirmReboot: () => false }), 0)
  assert.ok(inter.commands.some((c) => c.command.startsWith("wipefs -af /dev/vdb ")))
})
