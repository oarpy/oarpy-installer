import { text } from "tui"
import { type StepContext, errorLine, heading, paragraph, row, textField } from "../widgets.ts"
import { style } from "../theme.ts"

export function userStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  heading(frame, row(rect, 0), "Usuario y equipo")
  const labelWidth = Math.min(24, Math.floor(rect.columns / 2))
  const fieldWidth = Math.max(8, rect.columns - labelWidth)
  const fields = [
    { id: "username", label: "Nombre de usuario", placeholder: "ej: ana", get: () => state.username, set: (v: string) => (state.username = v), secret: false },
    { id: "hostname", label: "Nombre del equipo", placeholder: "ej: mi-arch", get: () => state.hostname, set: (v: string) => (state.hostname = v), secret: false },
    { id: "password", label: "Contraseña", placeholder: "", get: () => state.password, set: (v: string) => (state.password = v), secret: true },
    { id: "password2", label: "Repetir contraseña", placeholder: "", get: () => state.passwordConfirm, set: (v: string) => (state.passwordConfirm = v), secret: true },
  ]
  fields.forEach((field, i) => {
    const y = rect.y + 2 + i * 2
    text(frame, rect.x, y, field.label, style.text, rect)
    textField(ctx, { x: rect.x + labelWidth, y, columns: fieldWidth, rows: 1 }, {
      id: field.id,
      label: field.label,
      value: field.get(),
      placeholder: field.placeholder,
      secret: field.secret,
      onChange: field.set,
      onSubmit: ctx.next,
    })
  })
  paragraph(frame, row(rect, 11, 2), "El usuario queda en el grupo wheel (sudo); la cuenta root se bloquea.", style.muted)
  errorLine(ctx, row(rect, 13))
}
