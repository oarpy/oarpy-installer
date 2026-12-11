// Respuestas para el modo headless (--answers <archivo.json>): esquema estricto (claves
// desconocidas = error) y construccion del InstallState. Los valores se interpolan en comandos de
// shell, asi que ademas de los validadores del asistente (validateStep) se acotan los formatos.
import { CPU_LEVELS, type CpuLevel, type Disk } from "../detect.ts"
import { findFlavor, type Flavor } from "../flavors.ts"
import { createState, type InstallState, STEP, validateStep } from "../state.ts"

export type CpuChoice = "auto" | CpuLevel

export interface Answers {
  language: string
  keymap: string
  timezone: string
  disk: string
  partitionMode: "wipe" | "manual"
  luks: boolean
  bootloader: "systemd-boot" | "grub"
  username: string
  hostname: string
  password: string
  flavor: string
  cpuLevel: CpuChoice
  extraPackages: string[]
  kernelParams: string[]
  chrootCommand?: string
}

export type ParseResult = { ok: true; answers: Answers } | { ok: false; errors: string[] }

const REQUIRED = ["language", "keymap", "timezone", "disk", "username", "hostname", "password", "flavor"] as const
const OPTIONAL = ["partitionMode", "luks", "bootloader", "cpuLevel", "extraPackages", "kernelParams", "chrootCommand"] as const
const KNOWN: ReadonlySet<string> = new Set<string>([...REQUIRED, ...OPTIONAL])

const FORMATS: Record<string, [RegExp, string]> = {
  language: [/^[a-z]{2,3}_[A-Z]{2}\.[A-Za-z0-9-]+$/, "con formato es_AR.UTF-8"],
  keymap: [/^[A-Za-z0-9._-]+$/, "solo letras, números, punto, guion y guion bajo"],
  timezone: [/^[A-Za-z0-9_+-]+(\/[A-Za-z0-9_+-]+)*$/, "con formato Region/Ciudad"],
  disk: [/^\/dev\/[A-Za-z0-9_-]+$/, "con formato /dev/vda"],
}
const PACKAGE_NAME = /^[a-z0-9@._+][a-z0-9@._+-]*$/
const KERNEL_PARAM = /^[A-Za-z0-9._,=:/@+-]+$/

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string")
}

/** Valida el JSON de respuestas. Acepta el texto crudo o el valor ya parseado. */
export function parseAnswers(input: unknown): ParseResult {
  let data = input
  if (typeof input === "string") {
    try {
      data = JSON.parse(input)
    } catch (error) {
      return { ok: false, errors: [`JSON inválido: ${(error as Error).message}`] }
    }
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return { ok: false, errors: ["las respuestas deben ser un objeto JSON"] }
  }
  const raw = data as Record<string, unknown>
  const errors: string[] = []
  for (const key of Object.keys(raw)) {
    if (!KNOWN.has(key)) errors.push(`clave desconocida: "${key}"`)
  }
  for (const key of REQUIRED) {
    if (raw[key] === undefined) errors.push(`falta la clave "${key}"`)
    else if (typeof raw[key] !== "string" || raw[key] === "") errors.push(`"${key}" debe ser un texto no vacío`)
  }
  for (const [key, [re, hint]] of Object.entries(FORMATS)) {
    if (typeof raw[key] === "string" && raw[key] !== "" && !re.test(raw[key] as string)) {
      errors.push(`"${key}" inválido (${hint}): ${JSON.stringify(raw[key])}`)
    }
  }
  if (typeof raw.password === "string" && /[\r\n\0]/.test(raw.password)) {
    errors.push(`"password" no puede tener saltos de línea ni NUL`)
  }
  const oneOf = (key: string, values: readonly string[], fallback: string) => {
    if (raw[key] === undefined) return fallback
    if (typeof raw[key] !== "string" || !values.includes(raw[key] as string)) {
      errors.push(`"${key}" debe ser uno de: ${values.join(", ")}`)
      return fallback
    }
    return raw[key] as string
  }
  const partitionMode = oneOf("partitionMode", ["wipe", "manual"], "wipe") as Answers["partitionMode"]
  if (partitionMode === "manual") errors.push(`"partitionMode": "manual" necesita cfdisk interactivo; headless solo admite "wipe"`)
  const bootloader = oneOf("bootloader", ["systemd-boot", "grub"], "systemd-boot") as Answers["bootloader"]
  const cpuLevel = oneOf("cpuLevel", ["auto", ...CPU_LEVELS], "auto") as CpuChoice
  let luks = false
  if (raw.luks !== undefined) {
    if (typeof raw.luks !== "boolean") errors.push(`"luks" debe ser true o false`)
    else luks = raw.luks
  }
  const list = (key: string, re: RegExp, what: string): string[] => {
    if (raw[key] === undefined) return []
    if (!isStringArray(raw[key])) {
      errors.push(`"${key}" debe ser una lista de textos`)
      return []
    }
    for (const item of raw[key] as string[]) {
      if (!re.test(item)) errors.push(`"${key}" tiene un ${what} inválido: ${JSON.stringify(item)}`)
    }
    return raw[key] as string[]
  }
  const extraPackages = list("extraPackages", PACKAGE_NAME, "nombre de paquete")
  const kernelParams = list("kernelParams", KERNEL_PARAM, "parámetro")
  let chrootCommand: string | undefined
  if (raw.chrootCommand !== undefined) {
    if (typeof raw.chrootCommand !== "string" || raw.chrootCommand === "" || raw.chrootCommand.includes("\0")) {
      errors.push(`"chrootCommand" debe ser un texto no vacío`)
    } else chrootCommand = raw.chrootCommand
  }
  if (errors.length > 0) return { ok: false, errors }
  return {
    ok: true,
    answers: {
      language: raw.language as string,
      keymap: raw.keymap as string,
      timezone: raw.timezone as string,
      disk: raw.disk as string,
      partitionMode,
      luks,
      bootloader,
      username: raw.username as string,
      hostname: raw.hostname as string,
      password: raw.password as string,
      flavor: raw.flavor as string,
      cpuLevel,
      extraPackages,
      kernelParams,
      ...(chrootCommand !== undefined ? { chrootCommand } : {}),
    },
  }
}

export interface CpuInfoForState {
  level: CpuLevel
  vendor: string
  detected: boolean
}

export interface BuildEnv {
  flavors?: Flavor[]
  /** Resultado de detectCpu (src/detect.ts): da el nivel para "auto" y el vendor del microcode. */
  cpu: CpuInfoForState
}

export type BuildResult = { ok: true; state: InstallState } | { ok: false; errors: string[] }

/** Construye el estado y lo valida con los mismos validadores que el asistente (validateStep). */
export function answersToState(answers: Answers, env: BuildEnv): BuildResult {
  const disk: Disk = { name: answers.disk.replace(/^\/dev\//, ""), path: answers.disk, size: "?", model: "" }
  const state = createState({ flavors: env.flavors, disks: [disk], cpu: env.cpu })
  const known = state.flavors.some((f) => f.id === answers.flavor)
  if (!known) {
    return { ok: false, errors: [`flavor desconocido: "${answers.flavor}" (disponibles: ${state.flavors.map((f) => f.id).join(", ")})`] }
  }
  Object.assign(state, {
    locale: answers.language,
    keymap: answers.keymap,
    timezone: answers.timezone,
    disk: answers.disk,
    partitionMode: answers.partitionMode,
    luks: answers.luks,
    bootloader: answers.bootloader,
    username: answers.username,
    hostname: answers.hostname,
    password: answers.password,
    passwordConfirm: answers.password,
    flavorId: findFlavor(state.flavors, answers.flavor).id,
    cpuLevel: answers.cpuLevel === "auto" ? env.cpu.level : answers.cpuLevel,
    // Headless: solo lo obligatorio mas lo que pida extraPackages (la TUI preselecciona base-devel y headers).
    optionalPackages: [],
    extraPackages: answers.extraPackages,
    kernelParams: answers.kernelParams,
  })
  const errors = [STEP.disk, STEP.user, STEP.repos]
    .map((step) => validateStep(state, step))
    .filter((message) => message !== "")
  return errors.length > 0 ? { ok: false, errors } : { ok: true, state }
}
