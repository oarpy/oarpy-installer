// Fin de la instalacion: shell interactiva en el sistema nuevo. En dry-run (default) nunca se
// lanza ningun proceso: solo se informa por stderr lo que correria. El modo real solo existe tras
// las puertas de seguridad de src/real/gates.ts.
import { spawnSync } from "node:child_process"
import { CHROOT_SHELL_COMMAND, generatePlan } from "./plan.ts"
import type { InstallState } from "./state.ts"

/** Lineas que se informan: el comando de la shell y los comandos de "Cierre", marcados como simulados. */
export function chrootShellLines(state: InstallState): string[] {
  const close = generatePlan(state).filter((s) => s.phase === "close")
  return [
    "[SIMULADO] No se ejecutó nada. En una instalación real ahora correría:",
    `  $ ${CHROOT_SHELL_COMMAND}`,
    "Al salir de esa shell (exit) vendría el cierre:",
    ...close.map((s) => `  $ ${s.command}`),
  ]
}

export type SpawnShell = (command: string, args: string[], options: { stdio: "inherit" }) => { status: number | null; error?: Error }

/** Argumentos de arch-chroot: shell interactiva, o `sh -c <comando>` (headless). */
export function chrootArgs(command?: string): string[] {
  return command === undefined ? ["/mnt"] : ["/mnt", "sh", "-c", command]
}

/**
 * Lanza la shell REAL del chroot (`arch-chroot /mnt`) heredando la terminal. Solo se llama con la
 * TUI ya cerrada (pantalla alternativa abandonada). Devuelve el codigo de salida de la shell; el
 * codigo de `exit` del usuario no es un error de la instalacion.
 */
export function runChrootShell(spawn: SpawnShell = spawnSync as unknown as SpawnShell): number {
  const result = spawn("arch-chroot", chrootArgs(), { stdio: "inherit" })
  if (result.error) throw new Error(`No se pudo lanzar arch-chroot: ${result.error.message}`)
  return result.status ?? 1
}

/**
 * Abre la shell del chroot. Con dryRun solo imprime a stderr lo que correria (nunca lanza nada).
 * Sin dryRun (solo modo real, ya validado por las puertas de seguridad) abre `arch-chroot /mnt`
 * con stdio "inherit" y espera a que el usuario salga; el "Cierre" lo ejecuta src/real/execute.ts
 * recien despues. Este es el unico lugar que lanza esa shell.
 */
export function openChrootShell(state: InstallState, opts: { dryRun: boolean; spawn?: SpawnShell }): number {
  if (opts.dryRun) {
    process.stderr.write(`${chrootShellLines(state).join("\n")}\n`)
    return 0
  }
  return runChrootShell(opts.spawn)
}
