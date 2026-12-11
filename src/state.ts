import { type CpuLevel, detectCpu, type Disk, levelSupported, listDisks } from "./detect.ts"
import { CPU_UNSUPPORTED_MESSAGE, DEFAULT_FLAVOR_ID, findFlavor, type Flavor, levelUnsupportedByFlavor, loadFlavors } from "./flavors.ts"
import type { Simulation } from "./simulate.ts"

export type PartitionMode = "wipe" | "manual"
export type Bootloader = "systemd-boot" | "grub"

export interface InstallState {
  step: number
  error: string
  confirmQuit: boolean
  // Idioma y teclado
  locale: string
  keymap: string
  // Zona horaria
  timezone: string
  timezoneFilter: string
  // Disco
  disk: string
  partitionMode: PartitionMode
  luks: boolean
  bootloader: Bootloader
  // Usuario
  username: string
  hostname: string
  password: string
  passwordConfirm: string
  // Flavor y repos
  flavorId: string
  cpuLevel: CpuLevel
  // Paquetes: solo lo opcional elegido; lo obligatorio se calcula
  optionalPackages: string[]
  /** Paquetes extra arbitrarios (solo headless: la TUI no tiene campo). */
  extraPackages: string[]
  /** Parametros extra para la linea de comandos del kernel (solo headless; default vacio). */
  kernelParams: string[]
  // Entorno detectado (solo lectura)
  disks: Disk[]
  disksAreFake: boolean
  cpuVendor: string
  cpuDetected: boolean
  detectedCpuLevel: CpuLevel
  flavors: Flavor[]
  /** Modo real (--real): la TUI pide confirmacion y luego el ejecutor corre el plan de verdad. */
  real: boolean
  // Instalacion simulada
  sim: Simulation | null
}

export const STEPS = [
  "Bienvenida",
  "Idioma y teclado",
  "Zona horaria",
  "Disco",
  "Usuario",
  "Flavor",
  "Repositorios",
  "Paquetes base",
  "Resumen",
  "Instalación",
  "Listo",
] as const

export const STEP = {
  welcome: 0,
  language: 1,
  timezone: 2,
  disk: 3,
  user: 4,
  flavor: 5,
  repos: 6,
  packages: 7,
  summary: 8,
  install: 9,
  done: 10,
} as const

export interface InitialOverrides {
  flavors?: Flavor[]
  disks?: Disk[]
  cpu?: { level: CpuLevel; vendor: string; detected: boolean }
  real?: boolean
}

export function createState(overrides: InitialOverrides = {}): InstallState {
  const flavors = overrides.flavors ?? loadFlavors()
  const listed = overrides.disks ? { disks: overrides.disks, fake: false } : listDisks()
  const cpu = overrides.cpu ?? (() => {
    const found = detectCpu()
    return { level: found.level, vendor: found.info?.vendor ?? "", detected: found.detected }
  })()
  return {
    step: 0,
    error: "",
    confirmQuit: false,
    locale: "es_AR.UTF-8",
    keymap: "la-latin1",
    timezone: "America/Argentina/Buenos_Aires",
    timezoneFilter: "",
    disk: listed.disks[0]?.path ?? "",
    partitionMode: "wipe",
    luks: false,
    bootloader: "systemd-boot",
    username: "",
    hostname: "oarpy-arch",
    password: "",
    passwordConfirm: "",
    flavorId: DEFAULT_FLAVOR_ID,
    cpuLevel: cpu.level,
    optionalPackages: ["base-devel", "linux-headers"],
    extraPackages: [],
    kernelParams: [],
    disks: listed.disks,
    disksAreFake: listed.fake,
    cpuVendor: cpu.vendor,
    cpuDetected: cpu.detected,
    detectedCpuLevel: cpu.level,
    flavors,
    real: overrides.real ?? false,
    sim: null,
  }
}

export function validateStep(state: InstallState, step: number): string {
  if (step === STEP.disk && !state.disk) return "Elegí un disco para continuar."
  if (step === STEP.user) {
    if (!state.username.trim()) return "El nombre de usuario no puede estar vacío."
    if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(state.username)) {
      return "Usuario inválido: minúsculas, números, guion y guion bajo."
    }
    if (!state.hostname.trim()) return "El nombre del equipo no puede estar vacío."
    if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,62}$/.test(state.hostname)) {
      return "Nombre de equipo inválido: letras, números y guion."
    }
    if (!state.password) return "La contraseña no puede estar vacía."
    if (state.password !== state.passwordConfirm) return "Las contraseñas no coinciden."
  }
  if (step === STEP.repos) {
    const flavor = findFlavor(state.flavors, state.flavorId)
    if (levelUnsupportedByFlavor(flavor, state.cpuLevel)) return CPU_UNSUPPORTED_MESSAGE
    if (flavor.cpuLevels && !levelSupported(state.cpuLevel, state.detectedCpuLevel)) {
      return `Tu CPU (${state.detectedCpuLevel}) no cumple el nivel ${state.cpuLevel}: el sistema no arrancaría.`
    }
  }
  return ""
}
