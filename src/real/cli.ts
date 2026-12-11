// Argumentos y flujos de ejecucion de app.ts, separados para poder probarlos sin TTY:
//   node app.ts                                          TUI, dry-run
//   node app.ts --real                                   TUI, ejecucion real (solo en el ISO live)
//   node app.ts --headless                               imprime el plan (dry-run) y sale
//   node app.ts --real --headless --answers <file.json>  sin TUI, ejecuta de verdad
import { appendFileSync, chmodSync, closeSync, openSync, readFileSync } from "node:fs"
import { detectCpu } from "../detect.ts"
import { displayCommand, generatePlan, type PlanStep } from "../plan.ts"
import type { InstallState } from "../state.ts"
import { answersToState, type BuildEnv, parseAnswers } from "./answers.ts"
import { executePlan, type ExecuteOptions, LIVE_LOG } from "./execute.ts"
import { checkAllGates, checkDiskGates, checkEnvironmentGates, GATE_EXIT_CODE, type GateProbe, gateMessage, realProbe, resolveDisk } from "./gates.ts"
import { type Runner, spawnRunner } from "./runner.ts"

export interface CliOptions {
  real: boolean
  headless: boolean
  answers?: string
}

export const USAGE = [
  "uso: node app.ts [--real] [--headless --answers <archivo.json>]",
  "  (sin opciones)            TUI en dry-run: nunca ejecuta nada",
  "  --real                    TUI con ejecución real (solo dentro del ISO live de Arch, en una VM)",
  "  --headless                imprime el plan (dry-run) y sale; con --real lo ejecuta, sin TUI",
  "  --answers <archivo.json>  respuestas para --headless",
].join("\n")

export function parseCli(argv: string[]): { ok: true; options: CliOptions } | { ok: false; error: string } {
  const options: CliOptions = { real: false, headless: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!
    if (arg === "--real") options.real = true
    else if (arg === "--headless") options.headless = true
    else if (arg === "--answers") {
      const value = argv[++i]
      if (value === undefined || value.startsWith("--")) return { ok: false, error: "--answers necesita un archivo .json" }
      options.answers = value
    } else if (arg.startsWith("--answers=")) options.answers = arg.slice("--answers=".length)
    else return { ok: false, error: `opción desconocida: ${arg}` }
  }
  if (options.headless && options.answers === undefined) return { ok: false, error: "--headless necesita --answers <archivo.json>" }
  if (!options.headless && options.answers !== undefined) return { ok: false, error: "--answers solo se usa con --headless" }
  return { ok: true, options }
}

/** El plan como texto (sin secretos: los marcadores <contraseña> de displayCommand). */
export function planLines(plan: PlanStep[]): string[] {
  return plan.flatMap((step, i) => [`[${i + 1}/${plan.length}] ${step.description}`, `  $ ${displayCommand(step)}`])
}

export interface Deps {
  probe: GateProbe
  runner: Runner
  out: (text: string) => void
  err: (text: string) => void
  log: (text: string) => void
  readFile: (path: string) => string
  /** Como en detect.ts: nivel y vendor de la CPU. */
  cpu: BuildEnv["cpu"]
  flavors?: BuildEnv["flavors"]
}

/** Logger a archivo con permisos 0600 (el log puede contener salida sensible). Sin archivo escribible: no hace nada. */
export function fileLogger(path: string): (text: string) => void {
  let ready = false
  return (text) => {
    try {
      if (!ready) {
        closeSync(openSync(path, "a", 0o600))
        chmodSync(path, 0o600)
        ready = true
      }
      appendFileSync(path, text)
    } catch {
      // sin log persistente (p. ej. fuera del live): igual se ve por stdout
    }
  }
}

export function realDeps(): Deps {
  const detected = detectCpu()
  return {
    probe: realProbe(),
    runner: spawnRunner,
    out: (text) => void process.stdout.write(text),
    err: (text) => void process.stderr.write(text),
    log: fileLogger(LIVE_LOG),
    readFile: (path) => readFileSync(path, "utf8"),
    cpu: { level: detected.level, vendor: detected.info?.vendor ?? "", detected: detected.detected },
  }
}

/** Puertas 1-3 para el modo real con TUI (el disco se conoce despues). Devuelve el codigo de salida o null si pasan. */
export function environmentGateExit(deps: Pick<Deps, "probe" | "err">): number | null {
  const result = checkEnvironmentGates(deps.probe)
  if (result.ok) return null
  deps.err(`${gateMessage(result)}\n`)
  return GATE_EXIT_CODE
}

/** Ejecucion real tras la confirmacion de la TUI: puertas del disco y luego el ejecutor, con shell interactiva. */
export async function runRealInteractive(
  state: InstallState,
  deps: Deps,
  extra: Pick<ExecuteOptions, "interactiveShell" | "confirmReboot">,
): Promise<number> {
  // Desde aca TODO (gates, plan, estado) usa la ruta canonica del disco.
  const disk = resolveDisk(deps.probe, state.disk)
  state = { ...state, disk }
  const gate = checkAllGates(deps.probe, disk)
  if (!gate.ok) {
    deps.err(`${gateMessage(gate)}\n`)
    return GATE_EXIT_CODE
  }
  if (state.partitionMode !== "wipe") {
    deps.err("El particionado manual (cfdisk) todavía no está soportado en modo real: elegí borrar el disco entero.\n")
    return GATE_EXIT_CODE
  }
  const result = await executePlan({
    plan: generatePlan(state),
    password: state.password,
    runner: deps.runner,
    out: deps.out,
    log: deps.log,
    headless: false,
    ...extra,
  })
  return result.ok ? 0 : 1
}

export async function runHeadless(options: CliOptions, deps: Deps): Promise<number> {
  if (options.real) {
    const env = checkEnvironmentGates(deps.probe)
    if (!env.ok) {
      deps.err(`${gateMessage(env)}\n`)
      return GATE_EXIT_CODE
    }
  }
  let text: string
  try {
    text = deps.readFile(options.answers!)
  } catch (error) {
    deps.err(`No se pudo leer ${options.answers}: ${(error as Error).message}\n`)
    return GATE_EXIT_CODE
  }
  const parsed = parseAnswers(text)
  if (!parsed.ok) {
    deps.err(`Respuestas inválidas en ${options.answers}:\n${parsed.errors.map((e) => `  - ${e}`).join("\n")}\n`)
    return GATE_EXIT_CODE
  }
  const built = answersToState(parsed.answers, { cpu: deps.cpu, flavors: deps.flavors })
  if (!built.ok) {
    deps.err(`Respuestas inválidas en ${options.answers}:\n${built.errors.map((e) => `  - ${e}`).join("\n")}\n`)
    return GATE_EXIT_CODE
  }
  let state = built.state
  if (options.real) state = { ...state, disk: resolveDisk(deps.probe, state.disk) }
  const plan = generatePlan(state)
  if (!options.real) {
    deps.out(`DRY-RUN (sin --real): este es el plan; no se ejecuta nada. ${plan.length} pasos.\n${planLines(plan).join("\n")}\n`)
    return 0
  }
  const disk = checkDiskGates(deps.probe, state.disk)
  if (!disk.ok) {
    deps.err(`${gateMessage(disk)}\n`)
    return GATE_EXIT_CODE
  }
  const result = await executePlan({
    plan,
    password: state.password,
    runner: deps.runner,
    out: deps.out,
    log: deps.log,
    headless: true,
    chrootCommand: parsed.answers.chrootCommand,
  })
  return result.ok ? 0 : 1
}
