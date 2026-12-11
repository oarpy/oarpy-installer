import { type StepContext, heading, paragraph, row } from "../widgets.ts"
import { style } from "../theme.ts"
import { text, truncate } from "tui"

/** Comandos de ejemplo para correr dentro del chroot (genericos, con el usuario real). */
export function chrootHintLines(username: string): string[] {
  const user = username || "<usuario>"
  return [`su - ${user}`, "git clone <tu-repo>", "cd <repo> && ./install.sh", "exit   # vuelve al instalador"]
}

export function doneStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  heading(frame, row(rect, 0), "Listo")
  let y = 2
  y += paragraph(frame, row(rect, y, 2), "✓ El sistema base está instalado (simulado).", style.success)
  y += 1
  y += paragraph(
    frame,
    row(rect, y, 3),
    "Enter: abrir una shell en el chroot para instalar tu repo de UI a mano",
    style.accent,
  )
  y += 1
  text(frame, rect.x, rect.y + y, truncate("Dentro del chroot podrías correr:", rect.columns), style.muted, rect)
  y += 1
  for (const line of chrootHintLines(state.username)) {
    if (y >= rect.rows - 4) break
    text(frame, rect.x + 2, rect.y + y, truncate(`$ ${line}`, rect.columns - 2), style.text, rect)
    y++
  }
  y += 1
  paragraph(
    frame,
    row(rect, y, Math.max(1, rect.rows - y)),
    "Al salir de esa shell el instalador desmonta /mnt y ofrece reiniciar. Prototipo dry-run: Enter no abre nada, solo muestra los comandos y sale. q sale sin más.",
    style.muted,
  )
}
