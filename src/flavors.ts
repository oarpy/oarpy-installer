import { readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

export type Placement = "before-core" | "end"
export const PLACEMENTS: Placement[] = ["before-core", "end"]

export interface Repo {
  name: string
  include?: string
  server?: string
  sigLevel?: string
}

export interface Flavor {
  id: string
  name: string
  description: string
  repos: Repo[]
  /** before-core: los repos van antes de [core]; end: al final de pacman.conf. */
  placement: Placement
  keyring: {
    packages: string[]
    keys: { id: string; keyserver?: string }[]
  }
  /** Paquetes versionados que se bajan con pacman -U; el nombre real se resuelve del listado de mirrorDir. */
  bootstrap?: { mirrorDir: string; packages: string[] }
  mirrorlist: { packages?: string[]; url?: string; file?: string }
  kernel: { package: string; headers: string }
  extraPackages: string[]
  cpuLevels?: Record<string, string[]>
  /** Valor de Architecture en pacman.conf (CachyOS: "auto"). */
  architecture?: string
  /** Solo datos: URL del repo por canal (la UI usa stable). */
  channels?: { stable: string; edge: string }
  /** Reemplazo de la mirrorlist de Arch por la del flavor. Desactivado por defecto. */
  archMirrorOverride?: { enabled: boolean; stable: string; edge: string }
  notes: string[]
}

export const DEFAULT_FLAVOR_ID = "arch"
const PREFERRED_ORDER = ["arch", "cachyos", "omarchy"]

export const FLAVORS_DIR = fileURLToPath(new URL("../flavors/", import.meta.url))

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string" && item !== "")
}

/** Devuelve la lista de problemas de un perfil; vacia si es valido. */
export function validateFlavor(input: unknown): string[] {
  const errors: string[] = []
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return ["el perfil debe ser un objeto JSON"]
  }
  const f = input as Record<string, unknown>
  for (const key of ["id", "name", "description"]) {
    if (typeof f[key] !== "string" || f[key] === "") {
      errors.push(`falta el campo de texto "${key}"`)
    }
  }
  if (typeof f.id === "string" && !/^[a-z0-9-]+$/.test(f.id)) {
    errors.push(`"id" solo admite a-z, 0-9 y guion: ${f.id}`)
  }
  if (!Array.isArray(f.repos)) {
    errors.push(`"repos" debe ser una lista`)
  } else {
    f.repos.forEach((repo: unknown, i: number) => {
      const r = repo as Record<string, unknown>
      if (typeof r?.name !== "string" || r.name === "") {
        errors.push(`repos[${i}] sin "name"`)
      }
      if ((typeof r?.include === "string") === (typeof r?.server === "string")) {
        errors.push(`repos[${i}] necesita exactamente uno de "include" o "server"`)
      }
      if (r?.sigLevel !== undefined && typeof r.sigLevel !== "string") {
        errors.push(`repos[${i}].sigLevel debe ser texto`)
      }
    })
  }
  const keyring = f.keyring as Record<string, unknown> | undefined
  if (typeof keyring !== "object" || keyring === null) {
    errors.push(`falta "keyring"`)
  } else {
    if (!isStringArray(keyring.packages)) errors.push(`keyring.packages debe ser lista de textos`)
    if (!Array.isArray(keyring.keys)) {
      errors.push(`keyring.keys debe ser una lista`)
    } else {
      keyring.keys.forEach((k: unknown, i: number) => {
        if (typeof (k as { id?: unknown })?.id !== "string") errors.push(`keyring.keys[${i}] sin "id"`)
      })
    }
  }
  if (!PLACEMENTS.includes(f.placement as Placement)) {
    errors.push(`"placement" debe ser "before-core" o "end"`)
  }
  if (f.bootstrap !== undefined) {
    const b = f.bootstrap as Record<string, unknown> | null
    if (typeof b !== "object" || b === null || typeof b.mirrorDir !== "string" || !isStringArray(b.packages)) {
      errors.push(`"bootstrap" necesita "mirrorDir" (texto) y "packages" (lista de textos)`)
    } else if (!b.mirrorDir.startsWith("https://")) {
      errors.push(`bootstrap.mirrorDir debe ser una URL https`)
    }
  }
  if (f.architecture !== undefined && (typeof f.architecture !== "string" || f.architecture === "")) {
    errors.push(`"architecture" debe ser un texto (por ejemplo "auto")`)
  }
  if (f.channels !== undefined) {
    const c = f.channels as Record<string, unknown> | null
    if (typeof c?.stable !== "string" || typeof c?.edge !== "string") errors.push(`"channels" necesita "stable" y "edge"`)
  }
  if (f.archMirrorOverride !== undefined) {
    const o = f.archMirrorOverride as Record<string, unknown> | null
    if (typeof o?.enabled !== "boolean" || typeof o?.stable !== "string" || typeof o?.edge !== "string") {
      errors.push(`"archMirrorOverride" necesita "enabled" (booleano), "stable" y "edge"`)
    }
  }
  if (typeof f.mirrorlist !== "object" || f.mirrorlist === null) {
    errors.push(`falta "mirrorlist" (puede ser {})`)
  }
  const kernel = f.kernel as Record<string, unknown> | undefined
  if (typeof kernel?.package !== "string" || typeof kernel?.headers !== "string") {
    errors.push(`"kernel" necesita "package" y "headers"`)
  }
  if (!isStringArray(f.extraPackages)) errors.push(`"extraPackages" debe ser lista de textos`)
  if (!isStringArray(f.notes)) errors.push(`"notes" debe ser lista de textos`)
  if (f.cpuLevels !== undefined) {
    const levels = f.cpuLevels as Record<string, unknown>
    const names = new Set(Array.isArray(f.repos) ? f.repos.map((r: { name?: string }) => r?.name) : [])
    for (const [level, repos] of Object.entries(levels)) {
      if (!isStringArray(repos)) {
        errors.push(`cpuLevels.${level} debe ser lista de textos`)
        continue
      }
      for (const name of repos) {
        if (!names.has(name)) errors.push(`cpuLevels.${level} nombra un repo inexistente: ${name}`)
      }
    }
  }
  return errors
}

export function parseFlavor(json: string, source = "perfil"): Flavor {
  let data: unknown
  try {
    data = JSON.parse(json)
  } catch (error) {
    throw new Error(`${source}: JSON invalido (${(error as Error).message})`)
  }
  const errors = validateFlavor(data)
  if (errors.length > 0) {
    throw new Error(`${source}: ${errors.join("; ")}`)
  }
  return data as Flavor
}

export function loadFlavors(dir: string = FLAVORS_DIR): Flavor[] {
  const flavors = readdirSync(dir)
    .filter((file) => file.endsWith(".json"))
    .map((file) => parseFlavor(readFileSync(`${dir}/${file}`, "utf8"), file))
  const rank = (id: string) => {
    const i = PREFERRED_ORDER.indexOf(id)
    return i === -1 ? PREFERRED_ORDER.length : i
  }
  return flavors.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id))
}

export function findFlavor(flavors: Flavor[], id: string): Flavor {
  return (
    flavors.find((f) => f.id === id) ??
    flavors.find((f) => f.id === DEFAULT_FLAVOR_ID) ??
    (flavors[0] as Flavor)
  )
}

/** Repos del flavor para un nivel de CPU. Sin cpuLevels: todos. Nivel sin soporte: []. Sin repos: [] (respaldo a Arch oficial). */
export function effectiveRepos(flavor: Flavor, cpuLevel: string): Repo[] {
  if (!flavor.cpuLevels) return flavor.repos
  const wanted = flavor.cpuLevels[cpuLevel] ?? []
  return flavor.repos.filter((repo) => wanted.includes(repo.name))
}

export function usesOfficialFallback(flavor: Flavor): boolean {
  return flavor.repos.length === 0
}

export const CPU_UNSUPPORTED_MESSAGE =
  "Tu CPU no soporta x86-64-v3; CachyOS no tiene repos para ella. Elegí otro flavor."

/** true si el flavor filtra por nivel de CPU y no tiene repos para el nivel dado. */
export function levelUnsupportedByFlavor(flavor: Flavor, cpuLevel: string): boolean {
  return flavor.cpuLevels !== undefined && flavor.cpuLevels[cpuLevel] === undefined
}
