// Textos descriptivos (sin dibujar) usados por las pantallas de Repositorios y Resumen.
import { wrap } from "tui"
import { effectiveRepos, usesOfficialFallback } from "./flavors.ts"
import { currentFlavor, finalPackages } from "./packages.ts"
import { displayCommand, generatePlan, PHASE_LABELS, PHASES } from "./plan.ts"
import type { InstallState } from "./state.ts"

export const CPU_LEVEL_LABELS: Record<string, string> = {
  v1: "x86-64 base",
  v2: "x86-64-v2",
  v3: "x86-64-v3 (AVX2, BMI2, FMA)",
  v4: "x86-64-v4 (AVX-512)",
  znver4: "znver4 (AMD Zen 4/5)",
}

export function repoLines(state: InstallState): string[] {
  const flavor = currentFlavor(state)
  const lines: string[] = []
  const repos = effectiveRepos(flavor, state.cpuLevel)
  lines.push(`Repos de ${flavor.name}:`)
  if (usesOfficialFallback(flavor)) {
    lines.push("  (sin repos propios: se usan solo core y extra de Arch)")
  }
  for (const repo of repos) {
    const where = repo.include ? `-> ${repo.include.split("/").pop()}` : `Server ${repo.server}`
    lines.push(`  [${repo.name}] ${where}${repo.sigLevel ? ` (SigLevel ${repo.sigLevel})` : ""}`)
  }
  if (repos.length > 0) {
    lines.push(
      flavor.placement === "before-core"
        ? "  Ubicación: ANTES de [core] (tienen prioridad sobre Arch)"
        : "  Ubicación: AL FINAL de pacman.conf, después de core/extra/multilib (solo aportan lo que Arch no tiene)",
    )
    if (flavor.architecture) lines.push(`  Architecture = ${flavor.architecture}`)
  } else if (flavor.cpuLevels) {
    lines.push("  (sin repos: tu nivel de CPU no está soportado por este flavor)")
  }
  lines.push("  [core] y [extra] de Arch siempre quedan en su lugar")
  lines.push("")
  lines.push("Keyring:")
  lines.push(`  paquetes: ${flavor.keyring.packages.join(", ") || "-"}`)
  for (const key of flavor.keyring.keys) lines.push(`  key: ${key.id}`)
  if (flavor.keyring.keys.length === 0) lines.push("  keys: ninguna extra")
  lines.push("")
  lines.push("Mirrorlist:")
  const m = flavor.mirrorlist
  if (m.packages?.length) lines.push(`  paquetes: ${m.packages.join(", ")}`)
  if (m.url) lines.push(`  url: ${m.url}`)
  if (!m.packages?.length && !m.url) lines.push("  la oficial de Arch (reflector)")
  if (flavor.bootstrap) {
    lines.push("")
    lines.push(`Bootstrap (pacman -U, versión resuelta del listado de ${flavor.bootstrap.mirrorDir}):`)
    lines.push(`  ${flavor.bootstrap.packages.join(", ")}`)
  }
  if (flavor.notes.length > 0) {
    lines.push("")
    lines.push("Notas:")
    for (const note of flavor.notes) lines.push(`  - ${note}`)
  }
  return lines
}

export function cpuSummary(state: InstallState): string {
  if (!state.cpuDetected) return "CPU: no se pudo leer /proc/cpuinfo (se asume nivel base)"
  return `CPU detectada: ${CPU_LEVEL_LABELS[state.detectedCpuLevel]}`
}

export function summaryLines(state: InstallState): string[] {
  const flavor = currentFlavor(state)
  const plan = generatePlan(state)
  const lines = [
    "== Lo que elegiste ==",
    `Idioma: ${state.locale}   Teclado: ${state.keymap}`,
    `Zona horaria: ${state.timezone}`,
    `Disco: ${state.disk}  (${state.partitionMode === "wipe" ? "borrar disco entero" : "manual"}${state.luks ? ", LUKS" : ""})`,
    `Bootloader: ${state.bootloader}`,
    `Usuario: ${state.username}   Equipo: ${state.hostname}   Contraseña: definida`,
    `Flavor: ${flavor.name}${flavor.cpuLevels ? `   Nivel de CPU: ${state.cpuLevel}` : ""}`,
    `Kernel: ${flavor.kernel.package}`,
    `Repos: ${effectiveRepos(flavor, state.cpuLevel).map((r) => r.name).join(", ") || "solo oficiales de Arch"}`,
    `Paquetes: ${finalPackages(state).join(" ")}`,
    "Final: shell en el chroot (arch-chroot /mnt) para instalar tu repo de UI a mano",
    "",
    `== Plan de comandos (${plan.length} pasos, solo texto) ==`,
  ]
  let n = 0
  for (const phase of PHASES) {
    const steps = plan.filter((s) => s.phase === phase)
    lines.push("", `-- ${PHASE_LABELS[phase]} --`)
    for (const step of steps) {
      n++
      lines.push(`${n}. ${step.description}`, `   $ ${displayCommand(step)}`)
    }
  }
  return lines
}

/** Corta cada linea al ancho dado (con sangria de continuacion) para un ScrollArea. */
export function wrapLines(lines: string[], columns: number): string[] {
  const width = Math.max(10, columns)
  return lines.flatMap((line) => {
    if (line === "") return [""]
    const indent = line.match(/^\s*/)?.[0] ?? ""
    const parts = wrap(line.trimStart(), Math.max(1, width - indent.length))
    return parts.map((part, i) => `${i === 0 ? indent : `${indent}  `}${part}`)
  })
}
