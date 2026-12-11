import { drawMeter, ScrollArea, text, truncate } from "tui"
import { type StepContext, heading, row } from "../widgets.ts"
import { PHASE_LABELS } from "../plan.ts"
import { advanceSimulation, progressOf } from "../simulate.ts"
import { style, ACCENT, colors } from "../theme.ts"

export function installStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  const sim = state.sim
  heading(frame, row(rect, 0), "Instalación", "(SIMULADA: no se ejecuta nada)", style.warning)
  if (!sim) return
  if (!sim.done) {
    // Reloj por frame: se acota delta para no saltar pasos tras una pausa.
    advanceSimulation(sim, Math.min(frame.delta, 100))
    frame.animate()
  }
  const ratio = progressOf(sim)
  const percent = `${Math.round(ratio * 100)}%`.padStart(4)
  const meterWidth = Math.max(10, rect.columns - 6)
  drawMeter(frame, { x: rect.x, y: rect.y + 2, columns: meterWidth, rows: 1 }, ratio, {
    style: { fg: ACCENT, bg: colors.raised },
    track: { fg: "#30363d", bg: colors.raised },
  })
  text(frame, rect.x + meterWidth + 1, rect.y + 2, percent, style.accent, rect)
  // El contador (n/total) cuenta el paso en curso: su fase es la del ultimo paso registrado.
  const current = sim.plan[Math.max(0, Math.min(sim.completed, sim.plan.length) - 1)]
  const phase = sim.done ? "Terminado" : current ? PHASE_LABELS[current.phase] : ""
  text(
    frame,
    rect.x,
    rect.y + 3,
    truncate(`${sim.done ? "✓" : "…"} ${phase}  (${sim.completed}/${sim.plan.length})`, rect.columns),
    sim.done ? style.success : style.muted,
    rect,
  )
  const body = { x: rect.x, y: rect.y + 5, columns: rect.columns, rows: rect.rows - 5 }
  ScrollArea.Root(
    frame,
    { id: "install-log", label: "Registro", lines: sim.log.map((line) => truncate(line, body.columns - 2)), stickToEnd: true },
    (root) => ScrollArea.Viewport(root, body),
  )
  if (sim.done) {
    text(frame, rect.x, rect.y + 4, "Enter para continuar", style.accent, rect)
  }
}
