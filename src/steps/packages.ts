import { CheckboxGroup, split } from "tui"
import { type StepContext, heading, paragraph, row } from "../widgets.ts"
import { OPTIONAL_PACKAGES, packageItems, requiredPackages } from "../packages.ts"
import { style } from "../theme.ts"

export function packagesStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  heading(frame, row(rect, 0), "Paquetes base", "(Espacio marca, Enter continúa)")
  paragraph(frame, row(rect, 1, 1), "Los obligatorios no se pueden quitar.", style.muted)
  const required = requiredPackages(state)
  const items = packageItems(state)
  const optionalValues = new Set(OPTIONAL_PACKAGES.map((p) => p.value))
  const value = items
    .filter((i) => i.required || state.optionalPackages.includes(i.value))
    .map((i) => i.value)
  const [, list] = split(rect, "rows", [3, -1])
  if (!list) return
  CheckboxGroup.Root(
    frame,
    {
      id: "packages",
      label: "Paquetes",
      items: items.map(({ value: v, label }) => ({ value: v, label })),
      value,
      onValueChange: (next) => {
        // Se reponen los obligatorios: solo se guarda lo opcional.
        state.optionalPackages = next.filter((v) => optionalValues.has(v) && !required.includes(v))
      },
      onSubmit: ctx.next,
    },
    (root) => CheckboxGroup.Content(root, list),
  )
}
