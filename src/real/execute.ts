// Ejecutor del plan (modo real). Corre los pasos EN ORDEN con un Runner inyectado (los tests usan
// uno falso), transmite la salida a stdout y al log, y emite lineas OARPY-* que el harness sigue
// por la consola serie:
//   OARPY-STEP <n>/<total> <descripcion>      antes de cada paso
//   OARPY-SKIP <n>/<total> <descripcion> (...) paso que no corresponde en este modo
//   OARPY-RESULT: OK | FAIL <n>/<total> <descripcion>
// SECRETOS: la contraseña solo viaja por stdin (PlanStep.stdinSecret); ademas toda salida se
// filtra para que nunca aparezca en stdout ni en el log.
import { type PlanStep, sh, stdinFor } from "../plan.ts"
import type { Runner } from "./runner.ts"

export const LIVE_LOG = "/var/log/oarpy-installer.log"
export const TARGET_LOG = "/mnt/var/log/oarpy-installer.log"
export const REBOOT_COMMAND = "reboot"

export interface ExecuteOptions {
  plan: PlanStep[]
  password: string
  runner: Runner
  /** Salida visible (stdout). */
  out: (text: string) => void
  /** Log persistente (en vivo: /var/log/oarpy-installer.log). */
  log: (text: string) => void
  /** Headless: nunca reinicia ni abre una shell interactiva. */
  headless: boolean
  /** Headless: comando para el paso de shell (`arch-chroot /mnt sh -c <comando>`). Sin el, el paso se omite. */
  chrootCommand?: string
  /** Interactivo: abre `arch-chroot /mnt` con stdio heredado; devuelve su codigo (no se considera error). */
  interactiveShell?: () => number | Promise<number>
  /** Interactivo: pregunta si reiniciar al final. Sin esto (o false) no se reinicia. */
  confirmReboot?: () => boolean | Promise<boolean>
  liveLogPath?: string
  targetLogPath?: string
}

export interface ExecuteResult {
  ok: boolean
  /** Numero (base 1) del paso que fallo. */
  failedStep?: number
  total: number
}

/**
 * Filtro de secretos para salida en streaming: reemplaza `secret` por `***` aunque llegue partido
 * entre dos chunks (guarda una cola de len-1 caracteres entre llamadas). `flush` vacia la cola.
 */
export function createRedactor(secret: string, emit: (text: string) => void): { push(chunk: string): void; flush(): void } {
  if (secret.length === 0) return { push: (chunk) => (chunk ? emit(chunk) : undefined), flush: () => {} }
  const keep = secret.length - 1
  let tail = ""
  return {
    push(chunk) {
      const raw = tail + chunk
      const safeEnd = raw.length - keep
      let out = ""
      let i = 0
      while (i < safeEnd) {
        if (raw.startsWith(secret, i)) {
          out += "***"
          i += secret.length
        } else out += raw[i++]
      }
      tail = raw.slice(i)
      if (out) emit(out)
    },
    flush() {
      const rest = tail
      tail = ""
      if (rest) emit(rest)
    },
  }
}

export const CLEANUP_COMMANDS = ["umount -R /mnt 2>/dev/null || true", "cryptsetup close cryptroot 2>/dev/null || true"]

export async function executePlan(options: ExecuteOptions): Promise<ExecuteResult> {
  const { plan, password, runner } = options
  const total = plan.length
  const live = options.liveLogPath ?? LIVE_LOG
  const target = options.targetLogPath ?? TARGET_LOG

  const emit = (text: string) => {
    options.out(text)
    options.log(text)
  }
  const redactor = createRedactor(password, emit)
  const write = (text: string) => redactor.push(text)
  const line = (text: string) => {
    redactor.flush()
    redactor.push(`${text}\n`)
    redactor.flush()
  }

  let logCopied = false
  const copyLog = async () => {
    if (logCopied) return
    logCopied = true
    const command = `mkdir -p ${sh(target.replace(/\/[^/]*$/, ""))} && cp ${sh(live)} ${sh(target)}`
    const code = await runner({ command, onData: write })
    redactor.flush()
    if (code !== 0) line("aviso: no se pudo copiar el log al sistema instalado")
  }

  /** Mejor esfuerzo tras un fallo: copiar el log si /mnt/var/log existe, desmontar y cerrar LUKS. Nunca lanza. */
  const cleanup = async () => {
    const targetDir = target.replace(/\/[^/]*$/, "")
    const commands = [`[ -d ${sh(targetDir)} ] && cp ${sh(live)} ${sh(target)} || true`, ...CLEANUP_COMMANDS]
    for (const command of commands) {
      try {
        await runner({ command, onData: write })
      } catch {
        // mejor esfuerzo
      }
      redactor.flush()
    }
  }

  let current = 0
  const fail = async (n: number, step: PlanStep): Promise<ExecuteResult> => {
    line(`OARPY-RESULT: FAIL ${n}/${total} ${step.description}`)
    await cleanup()
    return { ok: false, failedStep: n, total }
  }

  /** Corre un comando del plan; true si termino bien. */
  const run = async (n: number, step: PlanStep, command: string): Promise<boolean> => {
    current = n
    line(`OARPY-STEP ${n}/${total} ${step.description}`)
    line(`$ ${command}`)
    let code: number
    try {
      code = await runner({ command, stdin: stdinFor(step, password), onData: write })
    } finally {
      redactor.flush()
    }
    if (code !== 0) line(`El paso ${n}/${total} terminó con código ${code}`)
    return code === 0
  }

  try {
    return await execute()
  } catch (error) {
    const n = current || 1
    const step = plan[n - 1] ?? { phase: "storage" as const, description: "(sin pasos)", command: "" }
    line(`Excepción en el paso ${n}/${total}: ${error instanceof Error ? error.message : String(error)}`)
    return await fail(n, step)
  }

  async function execute(): Promise<ExecuteResult> {
    // El reinicio es siempre el ultimo paso de "Cierre": va despues de OARPY-RESULT: OK.
    const last = plan[total - 1]
    const rebootStep = last && last.phase === "close" && last.command === REBOOT_COMMAND ? last : undefined
    const body = rebootStep ? plan.slice(0, -1) : plan

    for (const [i, step] of body.entries()) {
      const n = i + 1
      if (step.phase === "close") {
        current = n
        await copyLog()
      }
      if (step.phase === "shell") {
        if (options.headless) {
          if (options.chrootCommand === undefined) {
            line(`OARPY-SKIP ${n}/${total} ${step.description} (headless sin chrootCommand)`)
            continue
          }
          if (!(await run(n, step, `arch-chroot /mnt sh -c ${sh(options.chrootCommand)}`))) return fail(n, step)
          continue
        }
        current = n
        line(`OARPY-STEP ${n}/${total} ${step.description}`)
        line(`$ ${step.command}`)
        if (options.interactiveShell) {
          const code = await options.interactiveShell()
          line(`La shell del chroot terminó con código ${code}`)
          continue
        }
        line(`OARPY-SKIP ${n}/${total} ${step.description} (sin shell interactiva)`)
        continue
      }
      if (!(await run(n, step, step.command))) return fail(n, step)
    }

    if (rebootStep) {
      const n = total
      current = n
      const reboot = !options.headless && options.confirmReboot ? await options.confirmReboot() : false
      if (!reboot) {
        line(`OARPY-SKIP ${n}/${total} ${rebootStep.description} (no se reinicia)`)
        line("OARPY-RESULT: OK")
        return { ok: true, total }
      }
      line("OARPY-RESULT: OK")
      if (!(await run(n, rebootStep, rebootStep.command))) return fail(n, rebootStep)
      return { ok: true, total }
    }
    line("OARPY-RESULT: OK")
    return { ok: true, total }
  }
}
