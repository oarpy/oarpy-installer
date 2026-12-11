// Entrada: node app.ts [--real] [--headless --answers <archivo.json>]. Sin opciones: TUI en
// DRY-RUN (nunca ejecuta nada). --real ejecuta de verdad, pero SOLO dentro del ISO live de Arch
// (puertas de seguridad en src/real/gates.ts, todas con salida 2 si fallan). Ver ARCHITECTURE.md.
import { createInterface } from "node:readline/promises"
import { runApp } from "tui"
import { theme } from "./src/theme.ts"
import { openChrootShell } from "./src/chroot.ts"
import { environmentGateExit, parseCli, realDeps, runHeadless, runRealInteractive, USAGE } from "./src/real/cli.ts"
import { GATE_EXIT_CODE } from "./src/real/gates.ts"
import { createWizard } from "./src/wizard.ts"

const cli = parseCli(process.argv.slice(2))
if (!cli.ok) {
  console.error(`${cli.error}\n${USAGE}`)
  process.exit(GATE_EXIT_CODE)
}
const { options } = cli
const deps = realDeps()

if (options.headless) process.exit(await runHeadless(options, deps))

if (options.real) {
  // Puertas 1-3 antes de dibujar nada; las del disco (4-5) se chequean al confirmar.
  const code = environmentGateExit(deps)
  if (code !== null) process.exit(code)
}

if (process.stdin.isTTY !== true) {
  console.error("oarpy-installer necesita una terminal interactiva (TTY).")
  process.exit(1)
}

const wizard = createWizard({ real: options.real })
const app = runApp({
  view: wizard.view,
  keys: wizard.keys,
  theme,
  mouse: true,
})
wizard.quit = () => app.exit(0)
wizard.startReal = () => app.exit(0)
let openShell = false
wizard.openShell = () => {
  openShell = true
  app.exit(0)
}
process.on("SIGTERM", () => app.exit(143))
const code = await app.done()
// Terminal ya restaurada (se salio de la pantalla alternativa): recien ahora se informa (dry-run)
// o se ejecuta el plan real, incluida la shell del chroot con stdio heredado.
if (wizard.realRequested) {
  const exit = await runRealInteractive(wizard.state, deps, {
    interactiveShell: () => openChrootShell(wizard.state, { dryRun: false }),
    confirmReboot: async () => {
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        return /^(s|si|sí|y|yes)$/i.test((await rl.question("¿Reiniciar ahora? [s/N] ")).trim())
      } finally {
        rl.close()
      }
    },
  })
  process.exit(exit)
}
if (openShell) openChrootShell(wizard.state, { dryRun: true })
process.exit(code)
