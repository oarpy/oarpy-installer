import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"

export type CpuLevel = "v1" | "v2" | "v3" | "v4" | "znver4"
export const CPU_LEVELS: CpuLevel[] = ["v1", "v2", "v3", "v4", "znver4"]

const V2 = ["cx16", "lahf_lm", "popcnt", "sse4_1", "sse4_2", "ssse3"]
const V3 = ["avx", "avx2", "bmi1", "bmi2", "f16c", "fma", "abm", "movbe", "xsave"]
const V4 = ["avx512f", "avx512bw", "avx512cd", "avx512dq", "avx512vl"]

export interface CpuInfo {
  vendor: string
  family: number
  model: number
  modelName: string
  flags: string[]
}

export function parseCpuinfo(text: string): CpuInfo {
  const field = (name: string) => {
    const match = text.match(new RegExp(`^${name}\\s*:\\s*(.*)$`, "m"))
    return match?.[1]?.trim() ?? ""
  }
  return {
    vendor: field("vendor_id"),
    family: Number(field("cpu family")) || 0,
    model: Number(field("model")) || 0,
    modelName: field("model name"),
    flags: field("flags").split(/\s+/).filter(Boolean),
  }
}

/**
 * Nivel de CPU a partir de los flags de /proc/cpuinfo. Los niveles son acumulativos:
 * v3 exige todo v2 y v4 exige todo v3. znver4 solo se devuelve para AMD (Zen 4/5) con
 * AVX-512 y avx512_bf16, para no confundirlo con un Intel que tambien tiene bf16.
 */
export function cpuLevelFromFlags(
  flags: string[] | string,
  info: { vendor?: string; family?: number } = {},
): CpuLevel {
  const set = new Set(typeof flags === "string" ? flags.split(/\s+/).filter(Boolean) : flags)
  const has = (list: string[]) => list.every((flag) => set.has(flag))
  if (!has(V2)) return "v1"
  if (!has(V3)) return "v2"
  if (!has(V4)) return "v3"
  const amd = info.vendor === "AuthenticAMD" && (info.family === 25 || info.family === 26)
  if (amd && set.has("avx512_bf16")) return "znver4"
  return "v4"
}

const LEVEL_RANK: Record<CpuLevel, number> = { v1: 0, v2: 1, v3: 2, v4: 3, znver4: 4 }

/** Un nivel elegido es seguro si la CPU detectada es igual o superior. */
export function levelSupported(chosen: CpuLevel, detected: CpuLevel): boolean {
  return LEVEL_RANK[chosen] <= LEVEL_RANK[detected]
}

export function cpuLevelFromCpuinfo(text: string): { level: CpuLevel; info: CpuInfo } {
  const info = parseCpuinfo(text)
  return { level: cpuLevelFromFlags(info.flags, info), info }
}

export interface CpuDetection {
  level: CpuLevel
  info: CpuInfo | null
  /** false si /proc/cpuinfo no se pudo leer: se asume el nivel mas seguro (v1). */
  detected: boolean
}

export function detectCpu(path = "/proc/cpuinfo"): CpuDetection {
  try {
    const { level, info } = cpuLevelFromCpuinfo(readFileSync(path, "utf8"))
    return { level, info, detected: true }
  } catch {
    return { level: "v1", info: null, detected: false }
  }
}

export function ucodePackage(vendor: string | undefined): string | null {
  if (vendor === "GenuineIntel") return "intel-ucode"
  if (vendor === "AuthenticAMD") return "amd-ucode"
  return null
}

export interface Disk {
  name: string
  path: string
  size: string
  model: string
}

export const FAKE_DISKS: Disk[] = [
  { name: "nvme0n1", path: "/dev/nvme0n1", size: "476.9G", model: "Disco de ejemplo NVMe" },
  { name: "sda", path: "/dev/sda", size: "931.5G", model: "Disco de ejemplo SATA" },
]

export function parseLsblk(json: string): Disk[] {
  const data = JSON.parse(json) as { blockdevices?: Record<string, string | null>[] }
  return (data.blockdevices ?? [])
    .filter((d) => d.type === "disk" && typeof d.name === "string")
    .map((d) => ({
      name: d.name as string,
      path: `/dev/${d.name}`,
      size: d.size ?? "?",
      model: (d.model ?? "").trim() || "(sin modelo)",
    }))
}

/** Solo lectura: lsblk -J -d. Si falla o no hay discos, devuelve una lista de ejemplo. */
export function listDisks(): { disks: Disk[]; fake: boolean } {
  try {
    const out = execFileSync("lsblk", ["-J", "-d", "-o", "NAME,SIZE,MODEL,TYPE"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
    })
    const disks = parseLsblk(out)
    if (disks.length > 0) return { disks, fake: false }
  } catch {
    // cae a la lista de ejemplo
  }
  return { disks: FAKE_DISKS, fake: true }
}
