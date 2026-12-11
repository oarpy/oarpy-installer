import assert from "node:assert/strict"
import { test } from "node:test"
import { answersToState, parseAnswers } from "../src/real/answers.ts"
import { GOOD } from "../testing/answers.ts"
import { generatePlan } from "../src/plan.ts"

const CPU = { level: "v3" as const, vendor: "AuthenticAMD", detected: true }

const errorsOf = (value: unknown) => {
  const result = parseAnswers(value)
  return result.ok ? [] : result.errors
}

test("unas respuestas completas son validas y se aplican los defaults", () => {
  const ok = parseAnswers(GOOD)
  assert.equal(ok.ok, true)
  const minimal = parseAnswers({ language: "es_AR.UTF-8", keymap: "us", timezone: "UTC", disk: "/dev/vda", username: "ana", hostname: "h", password: "p", flavor: "arch" })
  assert.ok(minimal.ok)
  if (minimal.ok) {
    assert.equal(minimal.answers.partitionMode, "wipe")
    assert.equal(minimal.answers.bootloader, "systemd-boot")
    assert.equal(minimal.answers.cpuLevel, "auto")
    assert.deepEqual(minimal.answers.kernelParams, [])
    assert.equal(minimal.answers.chrootCommand, undefined)
  }
})

test("claves desconocidas, faltantes y tipos incorrectos son errores", () => {
  assert.ok(errorsOf({ ...GOOD, foo: 1 }).some((e) => /clave desconocida: "foo"/.test(e)))
  const { disk: _disk, ...noDisk } = GOOD
  assert.ok(errorsOf(noDisk).some((e) => /falta la clave "disk"/.test(e)))
  assert.ok(errorsOf({ ...GOOD, luks: "si" }).some((e) => /luks/.test(e)))
  assert.ok(errorsOf({ ...GOOD, kernelParams: "console=ttyS0" }).some((e) => /kernelParams/.test(e)))
  assert.ok(errorsOf({ ...GOOD, bootloader: "lilo" }).some((e) => /bootloader/.test(e)))
  assert.ok(errorsOf({ ...GOOD, cpuLevel: "v9" }).some((e) => /cpuLevel/.test(e)))
  assert.ok(errorsOf([]).length > 0)
  assert.ok(errorsOf("{no es json").some((e) => /JSON inválido/.test(e)))
})

test("valores que irian al shell se acotan (sin inyeccion)", () => {
  for (const patch of [
    { disk: "/dev/vda; rm -rf /" },
    { timezone: "UTC; reboot" },
    { language: "es_AR.UTF-8$(id)" },
    { keymap: "us && id" },
    { kernelParams: ["quiet\"; id; \""] },
    { extraPackages: ["vim; id"] },
    { extraPackages: ["-Rns"] },
    { password: "a\nb" },
    { partitionMode: "manual" },
  ]) {
    assert.ok(errorsOf({ ...GOOD, ...patch }).length > 0, JSON.stringify(patch))
  }
})

test("answersToState usa los validadores del asistente (usuario, hostname, flavor, CPU)", () => {
  const state = (patch = {}) => {
    const parsed = parseAnswers({ ...GOOD, ...patch })
    assert.ok(parsed.ok)
    return answersToState(parsed.answers, { cpu: CPU })
  }
  const ok = state()
  assert.ok(ok.ok)
  if (ok.ok) {
    assert.equal(ok.state.cpuLevel, "v3") // auto = detectado
    assert.equal(ok.state.flavorId, "cachyos")
    assert.deepEqual(ok.state.kernelParams, ["console=ttyS0,115200"])
    assert.equal(ok.state.password, ok.state.passwordConfirm)
    assert.deepEqual(ok.state.optionalPackages, [])
  }
  const bad = state({ username: "Ana!" })
  assert.equal(bad.ok, false)
  if (!bad.ok) assert.match(bad.errors.join(), /Usuario inválido/)
  const host = state({ hostname: "-malo" })
  assert.equal(host.ok, false)
  const flavor = state({ flavor: "nope" })
  assert.equal(flavor.ok, false)
  if (!flavor.ok) assert.match(flavor.errors.join(), /flavor desconocido/)
  // un nivel explicito mayor al detectado se rechaza como en la TUI
  const v4 = state({ cpuLevel: "v4" })
  assert.equal(v4.ok, false)
  if (!v4.ok) assert.match(v4.errors.join(), /no arrancaría/)
  const explicit = state({ cpuLevel: "v3" })
  assert.ok(explicit.ok)
})

test("cpuLevel auto en una CPU v2 bloquea CachyOS como el asistente", () => {
  const parsed = parseAnswers(GOOD)
  assert.ok(parsed.ok)
  const built = answersToState(parsed.answers, { cpu: { level: "v2", vendor: "GenuineIntel", detected: true } })
  assert.equal(built.ok, false)
})

test("extraPackages llegan a pacstrap y la contraseña no aparece en el plan", () => {
  const parsed = parseAnswers({ ...GOOD, extraPackages: ["vim", "htop"] })
  assert.ok(parsed.ok)
  const built = answersToState(parsed.answers, { cpu: CPU })
  assert.ok(built.ok)
  const plan = generatePlan(built.state)
  assert.match(plan.find((s) => s.phase === "pacstrap")!.command, / vim htop$/)
  assert.equal(JSON.stringify(plan).includes(GOOD.password), false)
})
