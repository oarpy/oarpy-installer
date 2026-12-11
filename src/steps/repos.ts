import { ScrollArea, split, text, truncate } from "tui"
import { type StepContext, errorLine, heading, pickList, row } from "../widgets.ts"
import { CPU_LEVEL_LABELS, cpuSummary, repoLines, wrapLines } from "../describe.ts"
import { CPU_LEVELS, type CpuLevel, levelSupported } from "../detect.ts"
import { CPU_UNSUPPORTED_MESSAGE, findFlavor, levelUnsupportedByFlavor } from "../flavors.ts"
import { style } from "../theme.ts"

export function reposStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  const flavor = findFlavor(state.flavors, state.flavorId)
  let body = rect
  heading(frame, row(rect, 0), "Repositorios de " + flavor.name)
  let top = 2
  if (flavor.cpuLevels) {
    text(frame, rect.x, rect.y + 1, truncate(cpuSummary(state), rect.columns), style.muted, rect)
    const items = CPU_LEVELS.filter((level) => flavor.cpuLevels?.[level] !== undefined).map((level) => ({
      value: level,
      label: `${CPU_LEVEL_LABELS[level]}${level === state.detectedCpuLevel ? "  ← detectado" : ""}`,
    }))
    pickList(ctx, "cpu-level", "Nivel de CPU", items, state.cpuLevel, (v) => (state.cpuLevel = v as CpuLevel), row(rect, 2, 5))
    top = 8
    if (levelUnsupportedByFlavor(flavor, state.cpuLevel)) {
      wrapLines([`! ${CPU_UNSUPPORTED_MESSAGE}`], rect.columns)
        .slice(0, 2)
        .forEach((line, i) => text(frame, rect.x, rect.y + 6 + i, truncate(line, rect.columns), style.danger, rect))
    } else if (!levelSupported(state.cpuLevel, state.detectedCpuLevel)) {
      text(frame, rect.x, rect.y + 7, truncate("! Nivel mayor al de tu CPU: no arrancaría", rect.columns), style.danger, rect)
    }
  }
  const [, area] = split(body, "rows", [top, -1])
  if (!area) return
  body = { ...area, rows: Math.max(1, area.rows - 1) }
  ScrollArea.Root(
    frame,
    { id: "repo-info", label: "Detalle de repos", lines: wrapLines(repoLines(state), body.columns - 2) },
    (root) => ScrollArea.Viewport(root, body),
  )
  errorLine(ctx, row(rect, rect.rows - 1))
}
