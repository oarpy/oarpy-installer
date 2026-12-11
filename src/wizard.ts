import { center, Dialog, drawBox, type Frame, inset, Input, type Key, matchesShortcut, paint, split, text, truncate, widthOf } from "tui"
import { generatePlan } from "./plan.ts"
import { createSimulation } from "./simulate.ts"
import { createState, type InitialOverrides, type InstallState, STEP, STEPS, validateStep } from "./state.ts"
import { doneStep } from "./steps/done.ts"
import { diskStep } from "./steps/disk.ts"
import { flavorStep } from "./steps/flavor.ts"
import { installStep } from "./steps/install.ts"
import { languageStep } from "./steps/language.ts"
import { packagesStep } from "./steps/packages.ts"
import { reposStep } from "./steps/repos.ts"
import { summaryStep } from "./steps/summary.ts"
import { timezoneStep } from "./steps/timezone.ts"
import { userStep } from "./steps/user.ts"
import { welcomeStep } from "./steps/welcome.ts"
import { style, surface } from "./theme.ts"
import type { StepContext } from "./widgets.ts"

const VIEWS: Record<number, (ctx: StepContext) => void> = {
  [STEP.welcome]: welcomeStep,
  [STEP.language]: languageStep,
  [STEP.timezone]: timezoneStep,
  [STEP.disk]: diskStep,
  [STEP.user]: userStep,
  [STEP.flavor]: flavorStep,
  [STEP.repos]: reposStep,
  [STEP.packages]: packagesStep,
  [STEP.summary]: summaryStep,
  [STEP.install]: installStep,
  [STEP.done]: doneStep,
}

/** Pasos con campos de texto: ahi "q" escribe una letra, asi que no sale. */
const TEXT_STEPS = new Set<number>([STEP.timezone, STEP.user])

/** Dialogo de confirmacion del modo real: hay que escribir el nombre del disco. */
export interface RealConfirm {
  open: boolean
  input: string
  error: string
}

export interface Wizard {
  state: InstallState
  confirm: RealConfirm
  /** true cuando el usuario confirmo la instalacion real (la TUI se cierra y corre el ejecutor). */
  realRequested: boolean
  /** Lo reemplaza app.ts: sale de la TUI para ejecutar el plan real. */
  startReal: () => void
  view: (frame: Frame) => void
  keys: (key: Key, frame: Frame) => boolean
  /** Lo reemplaza app.ts para cerrar la terminal limpiamente. */
  quit: () => void
  /** Enter en Listo: app.ts lo reemplaza para salir de la TUI y mostrar lo que correria (dry-run). */
  openShell: () => void
  next: () => void
  back: () => void
}

export function createWizard(overrides: InitialOverrides = {}): Wizard {
  const state = createState(overrides)
  const confirm: RealConfirm = { open: false, input: "", error: "" }

  const running = () => state.step === STEP.install && state.sim !== null && !state.sim.done

  const wizard: Wizard = {
    state,
    confirm,
    realRequested: false,
    startReal: () => {},
    quit: () => {},
    openShell: () => {},
    next: () => {
      if (running() || state.step >= STEP.done) return
      const problem = validateStep(state, state.step)
      if (problem) {
        state.error = problem
        return
      }
      state.error = ""
      if (state.step === STEP.summary && state.real) {
        // Modo real: no se avanza a la "instalacion"; se pide escribir el nombre del disco.
        confirm.open = true
        confirm.input = ""
        confirm.error = ""
        return
      }
      if (state.step === STEP.summary) {
        state.sim = createSimulation(generatePlan(state))
      }
      state.step++
    },
    back: () => {
      // Despues del resumen ya no se vuelve: la simulacion representa una instalacion hecha.
      if (state.step === 0 || state.step >= STEP.install) return
      state.error = ""
      state.step--
    },
    view: (frame) => drawWizard(frame, wizard),
    keys: (key) => handleKeys(key, wizard),
  }
  return wizard
}

function handleKeys(key: Key, wizard: Wizard): boolean {
  const { state } = wizard
  if (matchesShortcut(key, "ctrl+c")) {
    wizard.quit()
    return true
  }
  if (wizard.confirm.open) return false // el dialogo (Input) es dueño del teclado
  if (state.confirmQuit) {
    state.confirmQuit = false
    if (key.name === "char" && key.alone && key.text.toLowerCase() === "s") wizard.quit()
    return true
  }
  if (state.step === STEP.install && state.sim && !state.sim.done) return true
  if (key.name === "enter") {
    if (state.step === STEP.done) wizard.openShell()
    else wizard.next()
    return true
  }
  if (key.name === "right") {
    wizard.next()
    return true
  }
  if (key.name === "escape" || key.name === "left") {
    wizard.back()
    return true
  }
  if (key.name === "char" && key.alone && key.text === "q" && !TEXT_STEPS.has(state.step)) {
    if (state.step === STEP.done) wizard.quit()
    else state.confirmQuit = true
    return true
  }
  return false
}

function hintsFor(state: InstallState): [string, string][] {
  if (state.step === STEP.install && state.sim && !state.sim.done) return [["Ctrl+C", "salir"]]
  if (state.step === STEP.done) return [["Enter", "abrir shell en el chroot"], ["q", "salir"]]
  const quit: [string, string] = TEXT_STEPS.has(state.step) ? ["Ctrl+C", "salir"] : ["q", "salir"]
  const back: [string, string][] = state.step >= STEP.install ? [] : [["Esc/←", "atrás"]]
  return [["Enter/→", "siguiente"], ...back, ["Tab", "cambiar foco"], quit]
}

function drawWizard(frame: Frame, wizard: Wizard): void {
  const { state } = wizard
  paint(frame, frame.rect, surface.background)
  const [head, body, bar] = split(frame.rect, "rows", [1, -1, 1])
  if (!head || !body || !bar) return

  text(frame, head.x + 1, head.y, "oarpy-installer", style.title, head)
  const tag = state.real ? "MODO REAL: BORRA EL DISCO" : "prototipo · dry-run: no instala nada"
  text(frame, Math.max(head.x + 18, head.x + head.columns - widthOf(tag) - 1), head.y, truncate(tag, head.columns - 18), style.barText, head)

  const wide = frame.rect.columns >= 100
  const sideWidth = wide ? 28 : 22
  const page = inset(body, [0, 1])
  const [side, main] = split(page, "columns", [sideWidth, -1], 1)
  if (!side || !main) return

  drawSidebar(frame, side, state)

  paint(frame, main, surface.raised)
  const inner = drawBox(frame.cells, main, {
    style: frame.styles.style(frame.theme.border),
    title: `${state.step + 1}/${STEPS.length} ${STEPS[state.step]}`,
    titleStyle: frame.styles.style({ ...style.accent }),
  })
  const content = inset(inner, [wide ? 1 : 0, 1])

  VIEWS[state.step]?.({
    frame,
    rect: content,
    state,
    next: wizard.next,
    back: wizard.back,
  })

  // Barra de atajos
  let x = bar.x + 1
  for (const [key, label] of hintsFor(state)) {
    if (x >= bar.x + bar.columns - 2) break
    x = text(frame, x, bar.y, key, style.barKey, bar)
    x = text(frame, x + 1, bar.y, label, style.barText, bar) + 3
  }

  if (state.real) drawRealConfirm(frame, wizard)
  if (state.confirmQuit) drawQuitDialog(frame)
}

/** Lo que hay que escribir para confirmar: el path del disco o solo su nombre (vda). */
export function confirmationMatches(disk: string, input: string): boolean {
  const typed = input.trim()
  return typed !== "" && (typed === disk || typed === disk.replace(/^\/dev\//, ""))
}

function drawRealConfirm(frame: Frame, wizard: Wizard): void {
  const { state, confirm } = wizard
  const box = center(frame.rect, Math.min(72, frame.rect.columns - 2), 8)
  Dialog.Root(
    frame,
    {
      id: "real-confirm",
      label: "Confirmar instalación real",
      open: confirm.open,
      title: "Confirmar instalación REAL",
      onOpenChange: (open) => {
        confirm.open = open
      },
    },
    (root) =>
      Dialog.Content(root, box, (content) => {
        const rect = content.rect
        paint(frame, rect, style.overlay)
        text(frame, rect.x + 1, rect.y, truncate(`Esto BORRA ${state.disk}. Escribí el nombre del disco para confirmar`, rect.columns - 2), style.overlay, rect)
        text(frame, rect.x + 1, rect.y + 1, truncate(`(${state.disk}) · Enter confirma · Esc cancela`, rect.columns - 2), style.overlay, rect)
        Input.Root(
          frame,
          {
            id: "real-confirm-disk",
            label: "Nombre del disco",
            value: confirm.input,
            placeholder: state.disk,
            onValueChange: (value) => {
              confirm.input = value
              confirm.error = ""
            },
            onSubmit: (value) => {
              if (confirmationMatches(state.disk, value)) {
                confirm.open = false
                wizard.realRequested = true
                wizard.startReal()
              } else {
                confirm.error = "No coincide con el disco: no se hace nada."
              }
            },
          },
          (field) => Input.Field(field, { x: rect.x + 1, y: rect.y + 3, columns: Math.max(1, rect.columns - 2), rows: 1 }),
        )
        if (confirm.error) text(frame, rect.x + 1, rect.y + 5, truncate(`✗ ${confirm.error}`, rect.columns - 2), style.overlay, rect)
      }),
  )
}

function drawSidebar(frame: Frame, side: { x: number; y: number; columns: number; rows: number }, state: InstallState): void {
  paint(frame, side, surface.raised)
  const inner = drawBox(frame.cells, side, {
    style: frame.styles.style(frame.theme.border),
    title: "Pasos",
    titleStyle: frame.styles.style({ ...style.muted }),
  })
  STEPS.forEach((name, i) => {
    if (i >= inner.rows) return
    const y = inner.y + i
    const row = { x: inner.x, y, columns: inner.columns, rows: 1 }
    if (i === state.step) {
      paint(frame, row, style.sideCurrent)
      text(frame, row.x, y, truncate(` › ${name}`, row.columns), style.sideCurrent, row)
    } else if (i < state.step) {
      text(frame, row.x, y, " ✓ ", style.sideDone, row)
      text(frame, row.x + 3, y, truncate(name, row.columns - 3), style.sideText, row)
    } else {
      text(frame, row.x, y, truncate(`   ${name}`, row.columns), style.sideText, row)
    }
  })
}

function drawQuitDialog(frame: Frame): void {
  const box = center(frame.rect, Math.min(44, frame.rect.columns - 2), 5)
  paint(frame, box, style.overlay)
  const inner = drawBox(frame.cells, box, {
    style: frame.styles.style({ ...style.overlay, fg: "#8b949e" }),
    title: "Salir",
    titleStyle: frame.styles.style({ ...style.overlay, bold: true }),
  })
  text(frame, inner.x + 1, inner.y + 1, truncate("¿Salir del instalador? (s = sí, otra tecla = no)", inner.columns - 2), style.overlay, inner)
}
