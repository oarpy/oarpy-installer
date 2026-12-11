// Puertas de seguridad del modo real. El modo real SOLO puede correr dentro del ISO live de Arch
// (en una VM descartable). Son funciones puras sobre un "probe" inyectable: los tests usan
// probes falsos y el probe real (realProbe) solo lee el sistema (existsSync, lsblk, findmnt).
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, realpathSync } from "node:fs"

/** Codigo de salida cuando falla una puerta (o los argumentos/respuestas son invalidos). */
export const GATE_EXIT_CODE = 2

export const ISO_MARKER = "/run/archiso"
export const EFI_MARKER = "/sys/firmware/efi"
export const WIPE_ENV = "OARPY_I_KNOW_THIS_WIPES"

export interface GateProbe {
  exists(path: string): boolean
  /** uid efectivo del proceso (-1 si no se sabe). */
  uid(): number
  /** TYPE de lsblk para el dispositivo ("disk", "part", "rom", ...) o null si no existe. */
  blockType(path: string): string | null
  /** Disco entero desde el que arranco el ISO live segun findmnt, o null si no se sabe (p. ej. con copytoram). */
  bootDisk(): string | null
  env(name: string): string | undefined
  /** Contenido de /proc/cmdline ("" si no se puede leer). */
  cmdline(): string
  /** true si el path es un punto de montaje. */
  isMountpoint(path: string): boolean
  /** Ruta canonica (symlinks resueltos), o null si no existe. */
  realpath(path: string): string | null
  /** Disco del ISO segun /proc/cmdline (archisosearchuuid=/archisolabel= -> blkid -> disco padre), o null si no se sabe. */
  isoDisk(): string | null
  /** Puntos de montaje del disco y de todos sus hijos; null si no se pudo consultar. */
  mountpoints(disk: string): string[] | null
  /** Sistemas de archivos (FSTYPE) del disco y de todos sus hijos; null si no se pudo consultar. */
  fstypes(disk: string): string[] | null
  /** Nombres de dispositivo del disco y de todos sus hijos; null si no se pudo consultar. */
  names(disk: string): string[] | null
  /** Dispositivos de swap activos (/proc/swaps); null si no se pudo leer. */
  swaps(): string[] | null
}

export type GateResult = { ok: true } | { ok: false; gate: number; reason: string }

const pass: GateResult = { ok: true }
const fail = (gate: number, reason: string): GateResult => ({ ok: false, gate, reason })

/** Discos virtio: la unica clase de disco que se acepta sin confirmacion extra por entorno. */
export const VIRTIO_DISK = /^\/dev\/vd[a-z]+$/

export const AIROOTFS = "/run/archiso/airootfs"
export const BOOTMNT = "/run/archiso/bootmnt"
export const COPYTORAM_MARKER = "/run/archiso/copytoram"

const hasParam = (cmdline: string, name: string): boolean => cmdline.split(/\s+/).some((t) => t === name || t.startsWith(`${name}=`))

/**
 * Evidencia de que corremos en un ISO live de archiso: no alcanza con que exista /run/archiso
 * (un `mkdir` lo falsifica). Hace falta archisobasedir= en /proc/cmdline Y (airootfs o bootmnt
 * montados, o copytoram: el ISO se copio a RAM y se desmonto, pero queda el marcador/parametro).
 */
export function isArchisoLive(probe: GateProbe): boolean {
  const cmdline = probe.cmdline()
  if (!/(^|\s)archisobasedir=/.test(cmdline)) return false
  if (probe.isMountpoint(AIROOTFS) || probe.isMountpoint(BOOTMNT)) return true
  return probe.exists(ISO_MARKER) && (probe.exists(COPYTORAM_MARKER) || hasParam(cmdline, "copytoram"))
}

/** Puertas 1 a 3: dependen solo del entorno, se pueden chequear antes de conocer el disco. */
export function checkEnvironmentGates(probe: GateProbe): GateResult {
  if (!isArchisoLive(probe)) {
    return fail(
      1,
      `No se detectó el ISO live de Arch (se exige archisobasedir= en /proc/cmdline y ${AIROOTFS} o ${BOOTMNT} montados, o copytoram). El modo real solo corre dentro de la VM de pruebas arrancada desde el ISO oficial.`,
    )
  }
  if (probe.uid() !== 0) {
    return fail(2, "El modo real necesita correr como root (uid 0).")
  }
  if (!probe.exists(EFI_MARKER)) {
    return fail(3, `El sistema no arrancó en UEFI (falta ${EFI_MARKER}). El plan es solo UEFI.`)
  }
  return pass
}

/** Ruta canonica del disco (symlinks resueltos); si no se puede resolver devuelve la original. */
export function resolveDisk(probe: GateProbe, disk: string): string {
  return (disk && probe.realpath(disk)) || disk
}

/** Puertas 4 y 5: dependen del disco elegido. El disco se canoniza (realpath) antes de mirar nada. */
export function checkDiskGates(probe: GateProbe, requested: string): GateResult {
  if (!requested) return fail(4, "No hay un disco de destino.")
  const disk = resolveDisk(probe, requested)
  // El plan interpola el disco en comandos de shell: solo rutas /dev/ simples.
  if (!/^\/dev\/[A-Za-z0-9._+-]+(\/[A-Za-z0-9._+-]+)*$/.test(disk)) {
    return fail(4, `La ruta canónica del disco (${disk}) no es una ruta /dev/ válida.`)
  }
  const alias = disk === requested ? "" : ` (${requested})`
  const type = probe.blockType(disk)
  if (type === null) return fail(4, `El disco ${disk}${alias} no existe.`)
  if (type !== "disk") {
    return fail(4, `${disk}${alias} no es un disco entero (tipo: ${type}). Hay que indicar el disco, no una partición.`)
  }
  // Falla CERRADO: cada comprobacion que no se puede hacer es un rechazo, no un pase.
  const unknown = (what: string) => fail(4, `No se pudo comprobar ${what} de ${disk}: por seguridad no se instala sobre un disco que no se puede verificar.`)
  const mounts = probe.mountpoints(disk)
  if (mounts === null) return unknown("los puntos de montaje")
  if (mounts.length > 0) {
    return fail(4, `${disk} o alguna de sus particiones está montada (${mounts.join(", ")}): puede ser el medio del ISO o un sistema en uso. Desmontala o elegí otro disco.`)
  }
  const swaps = probe.swaps()
  const names = probe.names(disk)
  if (swaps === null) return unknown("el swap activo")
  if (names === null) return unknown("las particiones")
  const used = swaps.filter((s) => names.includes(s) || names.includes(probe.realpath(s) ?? s))
  if (used.length > 0) return fail(4, `${disk} tiene swap activo (${used.join(", ")}): hacé swapoff antes o elegí otro disco.`)
  const fstypes = probe.fstypes(disk)
  if (fstypes === null) return unknown("los sistemas de archivos")
  if (fstypes.includes("iso9660")) {
    return fail(4, `${disk} contiene un sistema de archivos iso9660: es (o parece) el medio del ISO live. No se puede instalar sobre él.`)
  }
  const boot = probe.bootDisk()
  const iso = probe.isoDisk()
  for (const found of [boot, iso]) {
    if (found !== null && resolveDisk(probe, found) === disk) {
      return fail(4, `${disk} es el dispositivo desde el que arrancó el ISO live: no se puede instalar sobre él.`)
    }
  }
  if (!VIRTIO_DISK.test(disk) && probe.env(WIPE_ENV) !== disk) {
    return fail(5, `${disk} no es un disco virtio (/dev/vd*). Para borrarlo definí ${WIPE_ENV}=${disk} en el entorno.`)
  }
  return pass
}

/** Las cinco puertas, en orden; devuelve la primera que falla. */
export function checkAllGates(probe: GateProbe, disk: string): GateResult {
  const env = checkEnvironmentGates(probe)
  return env.ok ? checkDiskGates(probe, disk) : env
}

export function gateMessage(result: Extract<GateResult, { ok: false }>): string {
  return `PUERTA DE SEGURIDAD ${result.gate}/5 FALLÓ: ${result.reason}`
}

function run(cmd: string, args: string[]): string | null {
  try {
    return execFileSync(cmd, args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] })
  } catch {
    return null
  }
}

function lsblkValue(args: string[]): string | null {
  const out = run("lsblk", args)
  return out === null ? null : (out.split("\n")[0]?.trim() ?? "")
}

function lsblkLines(column: string, disk: string): string[] | null {
  const out = run("lsblk", ["-rnpo", column, disk])
  return out === null ? null : out.split("\n").map((l) => l.trim()).filter((l) => l !== "")
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8")
  } catch {
    return null
  }
}

function canonical(path: string): string | null {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** Disco entero que contiene a `device` (o el propio device si ya es un disco). */
function parentDisk(device: string): string {
  const parent = lsblkValue(["-dno", "PKNAME", device])
  return parent ? `/dev/${parent}` : device
}

/** Probe real: solo lectura del sistema. */
export function realProbe(): GateProbe {
  return {
    exists: (path) => existsSync(path),
    uid: () => (typeof process.getuid === "function" ? process.getuid() : -1),
    blockType: (path) => {
      const value = lsblkValue(["-dno", "TYPE", path])
      return value === null || value === "" ? null : value
    },
    bootDisk: () => {
      const source = run("findmnt", ["-n", "-o", "SOURCE", BOOTMNT])?.trim()
      if (!source || !source.startsWith("/dev/")) return null
      return parentDisk(source)
    },
    env: (name) => process.env[name],
    cmdline: () => readText("/proc/cmdline") ?? "",
    isMountpoint: (path) => run("mountpoint", ["-q", path]) !== null,
    realpath: canonical,
    isoDisk: () => {
      const cmdline = readText("/proc/cmdline") ?? ""
      const uuid = cmdline.match(/(?:^|\s)archisosearchuuid=(\S+)/)?.[1]
      const label = cmdline.match(/(?:^|\s)archisolabel=(\S+)/)?.[1]
      const device = uuid ? run("blkid", ["-U", uuid]) : label ? run("blkid", ["-L", label]) : null
      const path = device?.trim()
      if (!path) return null
      return canonical(parentDisk(path))
    },
    mountpoints: (disk) => lsblkLines("MOUNTPOINTS", disk),
    fstypes: (disk) => lsblkLines("FSTYPE", disk),
    names: (disk) => lsblkLines("NAME", disk),
    swaps: () => {
      const text = readText("/proc/swaps")
      if (text === null) return null
      return text.split("\n").slice(1).map((l) => l.split(/\s+/)[0] ?? "").filter((l) => l !== "")
    },
  }
}
