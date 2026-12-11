// Runner real: ejecuta cada comando con `bash -euo pipefail -c`. El stdin (secretos) se escribe
// por la tuberia del proceso hijo; nunca va en argv ni en el entorno.
import { spawn } from "node:child_process"

export interface RunRequest {
  command: string
  /** Texto que se escribe por stdin (y se cierra). Sin stdin, el hijo lee /dev/null. */
  stdin?: string
  /** stdout y stderr, mezclados en orden de llegada. */
  onData: (chunk: string) => void
}

/** Devuelve el codigo de salida (128+senal si murio por una senal; 127 si no se pudo lanzar). */
export type Runner = (request: RunRequest) => Promise<number>

export const BASH_ARGS = ["-euo", "pipefail", "-c"] as const

export const spawnRunner: Runner = (request) =>
  new Promise((resolve) => {
    const child = spawn("bash", [...BASH_ARGS, request.command], {
      stdio: [request.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    })
    child.stdout.setEncoding("utf8").on("data", request.onData)
    child.stderr.setEncoding("utf8").on("data", request.onData)
    child.on("error", (error) => {
      request.onData(`No se pudo lanzar bash: ${error.message}\n`)
      resolve(127)
    })
    child.on("close", (code, signal) => resolve(code ?? (signal ? 128 : 1)))
    if (request.stdin !== undefined) {
      child.stdin?.on("error", () => {}) // EPIPE si el comando no lee su stdin
      child.stdin?.end(request.stdin)
    }
  })
