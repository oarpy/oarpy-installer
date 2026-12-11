import { type StepContext, heading, paragraph, row } from "../widgets.ts"
import { style } from "../theme.ts"

export function welcomeStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  heading(frame, row(rect, 0), "Bienvenido a oarpy-installer")
  let y = 2
  y += paragraph(
    frame,
    row(rect, y, rect.rows - y),
    "Este asistente instala Arch Linux (o un derivado) con una base mínima que arranca en un TTY, y al terminar te deja en una shell dentro del sistema nuevo (arch-chroot) para que instales tu repo de UI a mano.",
  )
  y += 1
  y += paragraph(
    frame,
    row(rect, y, rect.rows - y),
    "Vas a elegir idioma, teclado, zona horaria, disco, usuario, flavor (CachyOS, Omarchy, Arch u otro), y paquetes.",
    style.muted,
  )
  y += 1
  paragraph(
    frame,
    row(rect, y, rect.rows - y),
    state.real
      ? "MODO REAL: al confirmar en el Resumen se BORRA el disco elegido y se instala de verdad. Solo corre dentro de la VM de pruebas (ISO live de Arch)."
      : "PROTOTIPO EN MODO SIMULACIÓN: no se particiona, no se instala nada y no se escribe fuera de la carpeta del proyecto. Solo se leen lsblk y /proc/cpuinfo.",
    style.warning,
  )
}
