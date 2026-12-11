import { type Frame, Input, Listbox, type Rect, text, truncate, wrap } from "tui"
import { style } from "./theme.ts"
import type { InstallState } from "./state.ts"

export interface StepContext {
  frame: Frame
  /** Area util del panel principal. */
  rect: Rect
  state: InstallState
  next: () => void
  back: () => void
}

export interface Item {
  value: string
  label: string
}

export const row = (rect: Rect, dy: number, rows = 1): Rect => ({
  x: rect.x,
  y: rect.y + dy,
  columns: rect.columns,
  rows,
})

/** Escribe un parrafo con corte de linea; devuelve las filas usadas. */
export function paragraph(frame: Frame, rect: Rect, value: string, textStyle = style.text, maxRows = rect.rows): number {
  const lines = wrap(value, Math.max(1, rect.columns)).slice(0, maxRows)
  lines.forEach((line, i) => text(frame, rect.x, rect.y + i, line, textStyle, rect))
  return lines.length
}

export function heading(frame: Frame, rect: Rect, value: string, extra = "", extraStyle = style.muted): void {
  const end = text(frame, rect.x, rect.y, truncate(value, rect.columns), style.heading, rect)
  if (extra && end + 1 < rect.x + rect.columns) {
    text(frame, end + 1, rect.y, truncate(extra, rect.x + rect.columns - end - 1), extraStyle, rect)
  }
}

export function errorLine(ctx: StepContext, rect: Rect): void {
  if (ctx.state.error) {
    text(ctx.frame, rect.x, rect.y, truncate(`✗ ${ctx.state.error}`, rect.columns), style.danger, rect)
  }
}

/**
 * Lista de una sola opcion. La seleccion sigue al cursor; Enter sobre la lista avanza al
 * siguiente paso (la lista consume Enter, asi que se detecta desde el callback).
 */
export function pickList(
  ctx: StepContext,
  id: string,
  label: string,
  items: Item[],
  value: string,
  onPick: (value: string) => void,
  rect: Rect,
): void {
  Listbox.Root(
    ctx.frame,
    {
      id,
      label,
      items,
      value: items.some((i) => i.value === value) ? value : undefined,
      defaultHighlighted: value,
      activation: "automatic",
      onValueChange: (picked, details) => {
        onPick(picked)
        ctx.state.error = ""
        if (details.reason === "item-press" && details.key?.name === "enter") {
          ctx.next()
        }
      },
    },
    (root) => Listbox.Content(root, rect),
  )
}

export interface TextFieldOptions {
  id: string
  label: string
  value: string
  placeholder?: string
  secret?: boolean
  onChange: (value: string) => void
  onSubmit?: () => void
}

const MASK = "•"

/**
 * Edicion de una contrasena sobre un Input que solo muestra mascaras. Asume que se edita al
 * final: insertar agrega los caracteres no enmascarados y borrar quita del final.
 */
export function applyMaskedEdit(previous: string, shown: string): string {
  const before = [...previous]
  const after = [...shown]
  if (after.length >= before.length) {
    return previous + after.filter((c) => c !== MASK).join("")
  }
  return before.slice(0, after.length).join("")
}

export function textField(ctx: StepContext, rect: Rect, options: TextFieldOptions): void {
  const shown = options.secret ? MASK.repeat([...options.value].length) : options.value
  Input.Root(
    ctx.frame,
    {
      id: options.id,
      label: options.label,
      agent: options.secret ? "secret" : undefined,
      value: shown,
      placeholder: options.placeholder,
      onValueChange: (value) => {
        ctx.state.error = ""
        options.onChange(options.secret ? applyMaskedEdit(options.value, value) : value)
      },
      onSubmit: () => options.onSubmit?.(),
    },
    (root) => Input.Field(root, rect),
  )
}
