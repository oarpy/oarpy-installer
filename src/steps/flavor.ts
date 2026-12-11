import { split, text, truncate } from "tui"
import { type StepContext, heading, paragraph, pickList, row } from "../widgets.ts"
import { findFlavor, usesOfficialFallback } from "../flavors.ts"
import { style } from "../theme.ts"

export function flavorStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  const [left, right] = split(rect, "columns", [-2, -3], 2)
  if (!left || !right) return
  heading(frame, row(left, 0), "Arch flavor")
  const items = state.flavors.map((f) => ({ value: f.id, label: f.name }))
  pickList(ctx, "flavor", "Flavor", items, state.flavorId, (v) => (state.flavorId = v), row(left, 2, rect.rows - 2))

  const flavor = findFlavor(state.flavors, state.flavorId)
  heading(frame, row(right, 0), flavor.name)
  let y = 2
  y += paragraph(frame, row(right, y, 5), flavor.description)
  y += 1
  const detail = (label: string, value: string) => {
    if (y >= rect.rows) return
    text(frame, right.x, right.y + y, truncate(`${label}: ${value}`, right.columns), style.muted, right)
    y++
  }
  detail("Kernel", flavor.kernel.package)
  detail("Repos", usesOfficialFallback(flavor) ? "solo oficiales de Arch" : String(flavor.repos.length))
  detail("Keyring", flavor.keyring.packages.join(", ") || "-")
  detail("Notas", `${flavor.notes.length} (ver Repositorios)`)
}
