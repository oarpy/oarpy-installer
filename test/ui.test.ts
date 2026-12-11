import assert from "node:assert/strict"
import { test } from "node:test"
import { createTestApp } from "tui"
import { STEP, STEPS } from "../src/state.ts"
import { theme } from "../src/theme.ts"
import { confirmationMatches, createWizard } from "../src/wizard.ts"
import { makeApp, screenText, TEST_DISKS, walkTo } from "../testing/helpers.ts"

const fits = (lines: string[], columns: number) => lines.every((l) => [...l].length <= columns)

test("recorre el asistente hasta el Resumen eligiendo CachyOS", () => {
  const { app, wizard } = makeApp(80, 24)
  assert.match(screenText(app), /Bienvenida/)
  assert.match(screenText(app), /MODO SIMULACIÓN/)

  app.press("enter")
  assert.match(screenText(app), /Idioma del sistema/)
  app.press("right")
  assert.match(screenText(app), /Zona horaria/)
  app.press("enter") // Enter en el filtro avanza
  assert.match(screenText(app), /Disco de destino/)
  assert.match(screenText(app), /\/dev\/nvme0n1/)
  app.press("right")
  assert.match(screenText(app), /Usuario y equipo/)

  app.type("ana")
  app.press("tab")
  app.press("tab")
  app.type("secreto1")
  app.press("tab")
  app.type("secreto1")
  assert.equal(wizard.state.password, "secreto1")
  assert.doesNotMatch(screenText(app), /secreto1/)
  app.press("enter")
  assert.match(screenText(app), /Arch flavor/)
  assert.match(screenText(app), /Arch \(oficial\)/)

  app.press("down")
  assert.equal(wizard.state.flavorId, "cachyos")
  assert.match(screenText(app), /linux-cachyos/)
  app.press("enter") // Enter sobre la lista tambien avanza
  assert.equal(wizard.state.step, STEP.repos)
  assert.match(screenText(app), /Repositorios de CachyOS/)
  assert.match(screenText(app), /detectado/)
  assert.match(screenText(app), /\[cachyos-v3\]/)

  app.press("right")
  assert.match(screenText(app), /Paquetes base/)
  assert.match(screenText(app), /linux-cachyos {2}\(obligatorio\)/)
  app.press("right")
  assert.match(screenText(app), /Resumen/)
  assert.match(screenText(app), /Flavor: CachyOS/)
  assert.match(screenText(app), /Usuario: ana/)
})

test("contrasenas distintas bloquean el avance y muestran el error", () => {
  const { app, wizard } = makeApp(80, 24)
  walkTo(app, STEP.user)
  app.type("ana")
  app.press("tab")
  app.press("tab")
  app.type("uno")
  app.press("tab")
  app.type("otra")
  app.press("enter")
  assert.equal(wizard.state.step, STEP.user)
  assert.match(screenText(app), /Las contraseñas no coinciden/)
  app.press("right") // en un campo de texto solo mueve el cursor
  assert.equal(wizard.state.step, STEP.user)
})

test("usuario vacio tambien se rechaza", () => {
  const { app, wizard } = makeApp(80, 24)
  walkTo(app, STEP.user)
  app.press("enter")
  assert.equal(wizard.state.step, STEP.user)
  assert.match(screenText(app), /usuario no puede estar vacío/)
})

test("la contrasena se enmascara y se edita con borrar", () => {
  const { app, wizard } = makeApp(80, 24)
  walkTo(app, STEP.user)
  app.press("tab")
  app.press("tab")
  app.type("abc")
  app.press("backspace")
  assert.equal(wizard.state.password, "ab")
  assert.match(screenText(app), /••/)
})

test("Esc vuelve atras y los obligatorios no se pueden quitar", () => {
  const { app, wizard } = makeApp(80, 24)
  walkTo(app, STEP.packages)
  assert.equal(wizard.state.step, STEP.packages)
  app.press("space") // intenta desmarcar "base"
  assert.match(screenText(app), /◼ base {2}\(obligatorio\)/)
  app.press("escape")
  assert.equal(wizard.state.step, STEP.repos)
})

test("un nivel de CPU mayor al detectado bloquea el paso de Repositorios", () => {
  const { app, wizard } = makeApp(80, 24, "v3")
  walkTo(app, STEP.repos)
  app.press("down") // v4
  assert.equal(wizard.state.cpuLevel, "v4")
  app.press("enter")
  assert.equal(wizard.state.step, STEP.repos)
  assert.match(screenText(app), /no arrancaría/)
})

test("CachyOS en una CPU x86-64-v2 bloquea Repositorios con el mensaje en español", () => {
  const { app, wizard } = makeApp(100, 24, "v2")
  walkTo(app, STEP.repos)
  assert.match(screenText(app), /Tu CPU no soporta x86-64-v3; CachyOS no tiene repos para ella/)
  app.press("right")
  assert.equal(wizard.state.step, STEP.repos)
  assert.match(screenText(app), /Elegí otro flavor/)
})

test("la pantalla Repositorios de CachyOS muestra ubicacion y Architecture", () => {
  const { app } = makeApp(100, 30)
  walkTo(app, STEP.repos)
  const text = screenText(app)
  assert.match(text, /Ubicación: ANTES de \[core\]/)
  assert.match(text, /Architecture = auto/)
})

test("la instalacion es simulada, avanza con el reloj y termina en Listo", () => {
  const { app, wizard } = makeApp(80, 24)
  walkTo(app, STEP.summary)
  app.press("enter")
  assert.equal(wizard.state.step, STEP.install)
  assert.match(screenText(app), /SIMULADA/)
  app.press("escape") // no se puede salir a mitad
  assert.equal(wizard.state.step, STEP.install)
  for (let i = 0; i < 200; i++) app.advance(100)
  assert.equal(wizard.state.sim?.done, true)
  assert.match(screenText(app), /100%/)
  app.press("enter")
  assert.equal(wizard.state.step, STEP.done)
})

test("el asistente tiene 11 pasos y no existe el Repo de UI", () => {
  assert.equal(STEPS.length, 11)
  assert.equal(STEPS[STEP.summary], "Resumen")
  assert.equal(STEPS[STEP.done], "Listo")
  assert.ok(!STEPS.includes("Repo de UI" as never))
  const { app } = makeApp(120, 40)
  assert.doesNotMatch(screenText(app), /Repo de UI/)
})

test("Listo explica el siguiente paso con el usuario y Enter sale sin ejecutar nada", () => {
  const { app, wizard } = makeApp(120, 30)
  walkTo(app, STEP.summary)
  app.press("enter")
  for (let i = 0; i < 200; i++) app.advance(100)
  app.press("enter")
  assert.equal(wizard.state.step, STEP.done)
  const screen = screenText(app)
  assert.match(screen, /sistema base está instalado/)
  assert.match(screen, /Enter: abrir una shell en el chroot para instalar tu repo de UI a mano/)
  assert.match(screen, /su - ana/)
  assert.match(screen, /git clone <tu-repo>/)
  assert.match(screen, /cd <repo> && \.\/install\.sh/)
  assert.match(screen, /exit/)
  let opened = 0
  let quit = 0
  wizard.openShell = () => opened++
  wizard.quit = () => quit++
  app.press("enter")
  assert.deepEqual([opened, quit], [1, 0])
})

test("la linea de estado de la instalacion muestra la fase del paso en curso", () => {
  const { app, wizard } = makeApp(120, 36)
  walkTo(app, STEP.summary)
  app.press("enter")
  const sim = wizard.state.sim!
  const pacstrap = sim.plan.findIndex((s) => s.phase === "pacstrap") + 1
  while (sim.completed < pacstrap) app.advance(100)
  assert.equal(sim.completed, pacstrap)
  const line = app.screen().find((l) => l.includes(`(${pacstrap}/${sim.plan.length})`)) ?? ""
  assert.match(line, /Instalar base \(pacstrap\)/)
  assert.doesNotMatch(line, /Configurar el sistema/)
})

test("q pide confirmacion antes de salir", () => {
  const { app, wizard } = makeApp(80, 24)
  let quit = 0
  wizard.quit = () => quit++
  app.press("q")
  assert.match(screenText(app), /¿Salir del instalador\?/)
  app.press("n")
  assert.equal(quit, 0)
  app.press("q")
  app.press("s")
  assert.equal(quit, 1)
})

for (const [columns, rows] of [[80, 24], [120, 40]] as const) {
  test(`nada se desborda en ${columns}x${rows} en ningun paso`, () => {
    const { app } = makeApp(columns, rows)
    for (let step = 0; step <= STEP.summary; step++) {
      const lines = app.screen()
      assert.equal(lines.length, rows)
      assert.ok(fits(lines, columns), `paso ${step} desborda`)
      // el marco del panel principal siempre cierra en la misma columna
      assert.match(lines[rows - 2]!, /╯$/, `paso ${step}: borde inferior`)
      walkTo(app, step + 1)
    }
  })
}

test("modo real: Enter en el Resumen pide escribir el nombre del disco y no avanza a la simulacion", () => {
  const wizard = createWizard({ disks: TEST_DISKS, cpu: { level: "v3", vendor: "AuthenticAMD", detected: true }, real: true })
  const app = createTestApp({ columns: 100, rows: 30, theme, view: wizard.view, keys: wizard.keys })
  walkTo(app, STEP.summary)
  assert.match(screenText(app), /MODO REAL/)
  let started = 0
  wizard.startReal = () => started++
  app.press("enter")
  assert.equal(wizard.state.step, STEP.summary)
  assert.equal(wizard.state.sim, null)
  assert.match(screenText(app), /Esto BORRA \/dev\/nvme0n1\. Escribí el nombre del disco para confirmar/)
  app.type("sda")
  app.press("enter")
  assert.equal(started, 0)
  assert.match(screenText(app), /No coincide con el disco/)
  assert.equal(wizard.realRequested, false)
  app.press("escape")
  assert.equal(wizard.confirm.open, false)
  app.press("enter")
  app.type("/dev/nvme0n1")
  app.press("enter")
  assert.equal(started, 1)
  assert.equal(wizard.realRequested, true)
})

test("la confirmacion acepta el path o el nombre del disco, nunca vacio", () => {
  assert.equal(confirmationMatches("/dev/vda", "/dev/vda"), true)
  assert.equal(confirmationMatches("/dev/vda", " vda "), true)
  assert.equal(confirmationMatches("/dev/vda", ""), false)
  assert.equal(confirmationMatches("/dev/vda", "vdb"), false)
})

test("en dry-run (default) no existe el dialogo de confirmacion real", () => {
  const { app, wizard } = makeApp(100, 30)
  walkTo(app, STEP.summary)
  assert.doesNotMatch(screenText(app), /MODO REAL/)
  app.press("enter")
  assert.equal(wizard.state.step, STEP.install)
  assert.equal(wizard.confirm.open, false)
})
