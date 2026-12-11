import { split } from "tui"
import { type Item, type StepContext, heading, pickList, row } from "../widgets.ts"

const LOCALES: Item[] = [
  { value: "es_AR.UTF-8", label: "Español (Argentina)" },
  { value: "es_ES.UTF-8", label: "Español (España)" },
  { value: "es_MX.UTF-8", label: "Español (México)" },
  { value: "en_US.UTF-8", label: "English (US)" },
  { value: "pt_BR.UTF-8", label: "Português (Brasil)" },
]

const KEYMAPS: Item[] = [
  { value: "la-latin1", label: "Latinoamericano (la-latin1)" },
  { value: "es", label: "Español (es)" },
  { value: "us", label: "Inglés EE.UU. (us)" },
  { value: "br-abnt2", label: "Portugués Brasil (br-abnt2)" },
  { value: "uk", label: "Inglés Reino Unido (uk)" },
]

export function languageStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  const [left, right] = split(rect, "columns", [-1, -1], 2)
  if (!left || !right) return
  heading(frame, row(left, 0), "Idioma del sistema")
  heading(frame, row(right, 0), "Distribución de teclado")
  pickList(ctx, "locale", "Idioma", LOCALES, state.locale, (v) => (state.locale = v), row(left, 2, rect.rows - 2))
  pickList(ctx, "keymap", "Teclado", KEYMAPS, state.keymap, (v) => (state.keymap = v), row(right, 2, rect.rows - 2))
}
