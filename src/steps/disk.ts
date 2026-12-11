import { CheckboxGroup, text, truncate } from "tui"
import { type Item, type StepContext, errorLine, heading, pickList, row } from "../widgets.ts"
import { style } from "../theme.ts"
import type { Bootloader, PartitionMode } from "../state.ts"

const MODES: Item[] = [
  { value: "wipe", label: "Borrar disco entero (GPT: ESP 1 GiB + raíz ext4)" },
  { value: "manual", label: "Manual (vos particionás con cfdisk)" },
]

const BOOTLOADERS: Item[] = [
  { value: "systemd-boot", label: "systemd-boot (simple, solo UEFI)" },
  { value: "grub", label: "GRUB (UEFI)" },
]

export function diskStep(ctx: StepContext): void {
  const { frame, rect, state } = ctx
  const diskRows = Math.max(1, Math.min(state.disks.length, 4))
  heading(frame, row(rect, 0), "Disco de destino", state.disksAreFake ? "(lista de ejemplo: lsblk no disponible)" : "(lsblk, solo lectura)", state.disksAreFake ? style.warning : style.muted)
  const diskItems: Item[] = state.disks.map((d) => ({
    value: d.path,
    label: truncate(`${d.path}  ${d.size}  ${d.model}`, Math.max(10, rect.columns - 4)),
  }))
  let y = 1
  pickList(ctx, "disk", "Disco", diskItems, state.disk, (v) => (state.disk = v), row(rect, y, diskRows))
  y += diskRows + 1
  heading(frame, row(rect, y), "Modo de particionado")
  y += 1
  pickList(ctx, "mode", "Modo", MODES, state.partitionMode, (v) => (state.partitionMode = v as PartitionMode), row(rect, y, 2))
  y += 3
  CheckboxGroup.Root(
    frame,
    {
      id: "luks",
      label: "Cifrado",
      items: [{ value: "luks", label: "Cifrar la raíz con LUKS2" }],
      value: state.luks ? ["luks"] : [],
      onValueChange: (v) => {
        state.luks = v.includes("luks")
      },
      onSubmit: ctx.next,
    },
    (root) => CheckboxGroup.Content(root, row(rect, y)),
  )
  y += 2
  heading(frame, row(rect, y), "Gestor de arranque")
  y += 1
  pickList(ctx, "bootloader", "Bootloader", BOOTLOADERS, state.bootloader, (v) => (state.bootloader = v as Bootloader), row(rect, y, 2))
  y += 3
  text(frame, rect.x, rect.y + Math.min(y, rect.rows - 2), "Tab cambia de lista; Espacio marca LUKS.", style.muted, rect)
  errorLine(ctx, row(rect, rect.rows - 1))
}
