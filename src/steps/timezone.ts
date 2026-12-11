import { type StepContext, type Item, heading, pickList, row, textField } from "../widgets.ts"
import { style } from "../theme.ts"
import { text, truncate } from "tui"

export const TIMEZONES = [
  "America/Argentina/Buenos_Aires",
  "America/Argentina/Cordoba",
  "America/Argentina/Mendoza",
  "America/Montevideo",
  "America/Santiago",
  "America/Asuncion",
  "America/La_Paz",
  "America/Lima",
  "America/Bogota",
  "America/Caracas",
  "America/Mexico_City",
  "America/New_York",
  "America/Los_Angeles",
  "America/Sao_Paulo",
  "Europe/Madrid",
  "Europe/London",
  "Europe/Berlin",
  "UTC",
]

export function filterTimezones(filter: string): Item[] {
  const needle = filter.trim().toLowerCase().replaceAll(" ", "_")
  return TIMEZONES.filter((tz) => tz.toLowerCase().includes(needle)).map((tz) => ({ value: tz, label: tz }))
}

export function timezoneStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  heading(frame, row(rect, 0), "Zona horaria")
  const labelWidth = 9
  text(frame, rect.x, rect.y + 2, "Filtrar:", style.muted, rect)
  textField(ctx, { x: rect.x + labelWidth, y: rect.y + 2, columns: rect.columns - labelWidth, rows: 1 }, {
    id: "tz-filter",
    label: "Filtrar zona horaria",
    value: state.timezoneFilter,
    placeholder: "escribí para filtrar",
    onChange: (v) => (state.timezoneFilter = v),
    onSubmit: ctx.next,
  })
  const items = filterTimezones(state.timezoneFilter)
  pickList(ctx, "timezone", "Zona horaria", items, state.timezone, (v) => (state.timezone = v), row(rect, 4, rect.rows - 6))
  if (items.length === 0) {
    text(frame, rect.x, rect.y + 4, "Sin coincidencias.", style.warning, rect)
  }
  text(frame, rect.x, rect.y + rect.rows - 1, truncate(`Elegida: ${state.timezone}`, rect.columns), style.accent, rect)
}
