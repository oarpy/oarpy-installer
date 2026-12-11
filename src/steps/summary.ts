import { ScrollArea } from "tui"
import { type StepContext, heading, row } from "../widgets.ts"
import { summaryLines, wrapLines } from "../describe.ts"

export function summaryStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  heading(frame, row(rect, 0), "Resumen", state.real ? "(↑↓ desplaza; Enter: confirmar la instalación REAL)" : "(↑↓ desplaza; Enter inicia la simulación)")
  const body = { x: rect.x, y: rect.y + 2, columns: rect.columns, rows: rect.rows - 2 }
  ScrollArea.Root(
    frame,
    { id: "summary", label: "Resumen y plan", lines: wrapLines(summaryLines(state), body.columns - 2) },
    (root) => ScrollArea.Viewport(root, body),
  )
}
