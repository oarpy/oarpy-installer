// Harness de VM: instala cada flavor en una ISO live de Arch bajo QEMU/KVM y prueba el arranque.
// Uso: node vm/run.ts <caso|all|matrix> | --smoke | clean   (casos: ver tabla CASES)
// Sin dependencias. Solo toca archivos bajo vm/ (discos como imagenes, nunca discos del host).
import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, copyFileSync, rmSync, readdirSync, openSync, ftruncateSync, closeSync, mkdtempSync } from "node:fs"
import { connect, type Socket } from "node:net"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { tmpdir } from "node:os"
import { StringDecoder } from "node:string_decoder"

const VM = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(VM, "..")
const CACHE = join(VM, "cache")
const DISKS = join(VM, "disks")
const LOGS = join(VM, "logs")
const ISO = join(CACHE, "archlinux-x86_64.iso")
const OVMF_CODE = "/usr/share/edk2/x64/OVMF_CODE.4m.fd"
const OVMF_VARS = "/usr/share/edk2/x64/OVMF_VARS.4m.fd"
const FLAVORS = ["arch", "cachyos", "omarchy", "endeavouros"]

// ---------- Casos de prueba ----------
// Una sola tabla: cada caso = respuestas (vm/answers/<answers>.json), modelo de CPU de QEMU y expectativas.
// QEMU 11 no trae modelos nombrados x86-64-v2/v3/v4: se usan modelos reales con exactamente esos
// niveles (Nehalem = v2, Haswell = v3, Skylake-Server = v4 sin avx512_bf16, Intel, asi no se confunde con znver4).
type Case = {
  /** flavor base (decide el kernel esperado) */
  base: string
  /** archivo vm/answers/<answers>.json (por defecto el id del caso) */
  answers?: string
  /** valor de -cpu de QEMU */
  cpu: string
  luks?: boolean
  bootloader?: "systemd-boot" | "grub"
  /** el instalador debe negarse antes de tocar el disco (no hay fase 2) */
  blocked?: boolean
  /** nivel de CPU que el instalador debe detectar en el live (informativo si falta) */
  level?: string
  /** lista exacta esperada de pacman-conf --repo-list */
  repos?: string[]
  /** mirrorlist que debe estar incluida / no incluida */
  mirror?: { has: string; hasNot?: string }
  /** repo del nivel del que se pide un paquete con pacman -Si */
  levelRepo?: string
  /** instala con install.sh (desde /oarpy, via pipe) en vez de pacman -Sy nodejs + node /oarpy/app.ts: el script baja nodejs/npm y el codigo publicado en GitHub */
  curl?: boolean
}
const CASES: Record<string, Case> = {
  arch: { base: "arch", cpu: "host" },
  cachyos: { base: "cachyos", cpu: "host" },
  omarchy: { base: "omarchy", cpu: "host" },
  endeavouros: { base: "endeavouros", cpu: "host" },
  "curl-arch": { base: "arch", answers: "arch", cpu: "host", curl: true },
  "arch-luks": { base: "arch", cpu: "host", luks: true, bootloader: "systemd-boot" },
  "arch-grub": { base: "arch", cpu: "host", luks: false, bootloader: "grub" },
  "cachyos-luks-grub": { base: "cachyos", cpu: "host", luks: true, bootloader: "grub", level: "znver4" },
  "cachyos-v3": {
    base: "cachyos", cpu: "Haswell", level: "v3", levelRepo: "cachyos-v3",
    repos: ["cachyos-v3", "cachyos-core-v3", "cachyos-extra-v3", "cachyos", "core", "extra"],
    mirror: { has: "cachyos-v3-mirrorlist", hasNot: "cachyos-v4-mirrorlist" },
  },
  "cachyos-v4": {
    base: "cachyos", cpu: "Skylake-Server", level: "v4", levelRepo: "cachyos-v4",
    repos: ["cachyos-v4", "cachyos-core-v4", "cachyos-extra-v4", "cachyos", "core", "extra"],
    mirror: { has: "cachyos-v4-mirrorlist", hasNot: "cachyos-v3-mirrorlist" },
  },
  "cachyos-v2-blocked": { base: "cachyos", cpu: "Nehalem", level: "v2", blocked: true },
}
const MATRIX = ["arch-luks", "arch-grub", "cachyos-luks-grub", "cachyos-v3", "cachyos-v4", "cachyos-v2-blocked"]
const INSTALL_TIMEOUT = 45 * 60_000
const BOOT_TIMEOUT = 10 * 60_000

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const log = (m: string) => console.log(`[vm] ${m}`)
// Quita secuencias ANSI y \r para poder buscar patrones en la salida serie.
const clean = (s: string) =>
  s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]/g, "").replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, "").replace(/\x1b[()][A-Za-z0-9]/g, "").replace(/\x1bP[^\x1b]*\x1b\\/g, "").replace(/\x1b[78=>\\]/g, "").replace(/\r\n/g, "\n").replace(/\r/g, "")

class Timeout extends Error {}

// ---------- QEMU ----------
const live = new Set<ChildProcess>()
function killAll() {
  for (const p of live) if (p.exitCode === null) p.kill("SIGKILL")
}
process.on("exit", killAll)
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(sig, () => { killAll(); process.exit(130) })

type Qemu = { proc: ChildProcess; exited: Promise<number>; sock: string; kill: () => void }

function startQemu(args: string[], sockDir: string, cpu: string): Qemu {
  const sock = join(sockDir, "serial.sock")
  const mon = join(sockDir, "mon.sock")
  const full = [
    "-machine", "q35,accel=kvm", "-cpu", cpu, "-smp", "4", "-m", "6G",
    "-drive", `if=pflash,format=raw,readonly=on,file=${OVMF_CODE}`,
    ...args,
    "-nic", "user,model=virtio-net-pci",
    "-display", "none",
    "-serial", `unix:${sock},server,nowait`,
    "-monitor", `unix:${mon},server,nowait`,
  ]
  const proc = spawn("qemu-system-x86_64", full, { stdio: ["ignore", "ignore", "pipe"] })
  live.add(proc)
  let err = ""
  proc.stderr!.on("data", (d) => { err += d; if (err.length > 8000) err = err.slice(-8000) })
  const exited = new Promise<number>((res) => proc.on("exit", (c) => { live.delete(proc); if (c && err) console.error(`[qemu] ${err.trim()}`); res(c ?? -1) }))
  return { proc, exited, sock, kill: () => { if (proc.exitCode === null) proc.kill("SIGKILL") } }
}

// ---------- Consola serie ----------
class Serial {
  buf = ""
  pos = 0
  private sock!: Socket
  private closed = false
  private line = ""
  private held = ""
  private waiters = new Set<() => void>()
  private logFile: string
  private echoSteps: boolean
  private secrets: string[]
  constructor(logFile: string, echoSteps = true, secrets: string[] = []) { this.logFile = logFile; this.echoSteps = echoSteps; this.secrets = secrets }

  private redact(s: string) { for (const x of this.secrets) if (x) s = s.split(x).join("***"); return s }
  /** Segunda pasada sobre el log completo (una password partida entre dos chunks se escapa de redact). */
  scrub() {
    try { writeFileSync(this.logFile, this.redact(readFileSync(this.logFile, "utf8"))) } catch {}
  }

  async open(path: string, qemu: Qemu) {
    const t0 = Date.now()
    for (;;) {
      if (qemu.proc.exitCode !== null) throw new Error("QEMU termino antes de abrir la consola serie")
      if (existsSync(path)) {
        try {
          this.sock = await new Promise<Socket>((res, rej) => {
            const s = connect(path)
            s.once("connect", () => res(s))
            s.once("error", rej)
          })
          break
        } catch {}
      }
      if (Date.now() - t0 > 30_000) throw new Error("no se pudo conectar al socket serie")
      await sleep(200)
    }
    const dec = new StringDecoder("utf8") // un caracter UTF-8 puede llegar partido entre dos chunks
    this.sock.on("data", (d) => this.onData(dec.write(d)))
    this.sock.on("close", () => { this.closed = true; this.wake() })
    this.sock.on("error", () => { this.closed = true; this.wake() })
  }

  private wake() { for (const w of this.waiters) w() }

  private onData(raw: string) {
    appendFileSync(this.logFile, this.redact(raw))
    // Una secuencia ANSI cortada entre dos chunks se retiene hasta que llegue completa.
    raw = this.held + raw
    this.held = ""
    const i = raw.lastIndexOf("\x1b")
    // Solo se retiene una secuencia realmente incompleta (CSI/OSC/DCS/charset cortada); una ESC suelta no.
    if (i >= 0 && raw.length - i < 300 && /^\x1b(\[[0-9;?]*[ -\/]*|\][^\x07\x1b]*\x1b?|P[^\x1b]*\x1b?|[()]?)$/.test(raw.slice(i))) {
      this.held = raw.slice(i)
      raw = raw.slice(0, i)
    }
    const c = clean(raw)
    this.buf += c
    if (this.echoSteps) {
      this.line += c
      const parts = this.line.split("\n")
      this.line = parts.pop() ?? ""
      for (const l of parts) if (/OARPY-(STEP|RESULT)/.test(l) && !/echo |node \//.test(l)) console.log(`  ${l.trim()}`)
    }
    this.wake()
  }

  send(s: string) { if (!this.closed) this.sock.write(s) }
  close() { try { this.sock.destroy() } catch {} }

  /** Espera a que el regex aparezca en la salida nueva (desde el cursor); avanza el cursor. */
  waitFor(re: RegExp, timeoutMs: number, what = String(re)): Promise<RegExpExecArray> {
    return new Promise((res, rej) => {
      const check = () => {
        const m = re.exec(this.buf.slice(this.pos))
        if (m) { this.pos += m.index + m[0].length; cleanup(); res(m) }
        else if (this.closed) { cleanup(); rej(new Error(`consola serie cerrada esperando ${what}`)) }
      }
      const timer = setTimeout(() => { cleanup(); rej(new Timeout(`timeout (${Math.round(timeoutMs / 1000)}s) esperando ${what}`)) }, timeoutMs)
      const cleanup = () => { clearTimeout(timer); this.waiters.delete(check) }
      this.waiters.add(check)
      check()
    })
  }

  private n = 0
  /** Ejecuta un comando en la shell y devuelve su salida y codigo de salida (sentinelas unicas). */
  async run(cmd: string, timeoutMs = 120_000): Promise<{ out: string; code: number }> {
    const id = `${Date.now().toString(36)}${this.n++}`
    this.send(`echo __B_${id}__; ${cmd}; echo __DONE_${id}_$?__\n`)
    const m = await this.waitFor(new RegExp(`__B_${id}__\\n([\\s\\S]*?)__DONE_${id}_(\\d+)__`), timeoutMs, `fin de "${cmd.slice(0, 60)}"`)
    return { out: m[1]!.trim(), code: Number(m[2]) }
  }
}

// ---------- Utilidades ----------
function mustHave() {
  for (const f of [ISO, OVMF_CODE, OVMF_VARS]) if (!existsSync(f)) throw new Error(`falta ${f} (corre vm/fetch-iso.sh)`)
  if (spawnSync("qemu-system-x86_64", ["--version"]).error) throw new Error("falta qemu-system-x86_64")
  if (spawnSync("bsdtar", ["--version"]).error) throw new Error("falta bsdtar")
}

function isoUuid(): string {
  // El UUID/label del ISO se saca de sus propias entradas de arranque (nada hardcodeado).
  const r = spawnSync("bsdtar", ["-xOf", ISO, "--include", "loader/entries/01-archiso-linux.conf"], { encoding: "utf8" })
  const m = /archisosearchuuid=(\S+)/.exec(r.stdout)
  if (!m) throw new Error("no encontre archisosearchuuid en loader/entries del ISO")
  return m[1]!
}

function extractKernel() {
  const need = ["vmlinuz-linux", "initramfs-linux.img"]
  const stamp = join(CACHE, ".kernel-from")
  if (need.every((f) => existsSync(join(CACHE, f))) && existsSync(stamp) && readFileSync(stamp, "utf8") === statKey()) return
  for (const f of need) {
    const r = spawnSync("bsdtar", ["-xOf", ISO, `arch/boot/x86_64/${f}`], { maxBuffer: 1 << 30 })
    if (r.status !== 0 || !r.stdout.length) throw new Error(`no pude extraer ${f} del ISO`)
    writeFileSync(join(CACHE, f), r.stdout)
  }
  writeFileSync(stamp, statKey())
}
function statKey() {
  const r = spawnSync("stat", ["-c", "%s-%Y", ISO], { encoding: "utf8" })
  return r.stdout.trim()
}

function makeDisk(name: string): string {
  mkdirSync(DISKS, { recursive: true })
  if (spawnSync("qemu-img", ["--version"]).error === undefined) {
    const p = join(DISKS, `${name}.qcow2`)
    rmSync(p, { force: true })
    const r = spawnSync("qemu-img", ["create", "-f", "qcow2", p, "30G"], { encoding: "utf8" })
    if (r.status !== 0) throw new Error(`qemu-img fallo: ${r.stderr}`)
    return `file=${p},if=virtio,format=qcow2`
  }
  // Sin qemu-img (paquete aparte en Arch): imagen raw esparcida, equivalente para el test.
  const p = join(DISKS, `${name}.img`)
  rmSync(p, { force: true })
  const fd = openSync(p, "w")
  ftruncateSync(fd, 30 * 1024 ** 3)
  closeSync(fd)
  return `file=${p},if=virtio,format=raw`
}

function freshVars(name: string): string {
  const p = join(DISKS, `${name}.VARS.4m.fd`)
  copyFileSync(OVMF_VARS, p)
  return p
}

type Env = { qemu: Qemu; ser: Serial; sockDir: string }

async function bootLive(name: string, diskSpec: string, vars: string, logFile: string, cpu = "host", secrets: string[] = []): Promise<Env> {
  extractKernel()
  const sockDir = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "oarpy-vm-"))
  const qemu = startQemu([
    "-drive", `if=pflash,format=raw,file=${vars}`,
    "-cdrom", ISO,
    "-drive", diskSpec,
    "-kernel", join(CACHE, "vmlinuz-linux"),
    "-initrd", join(CACHE, "initramfs-linux.img"),
    "-append", `archisobasedir=arch archisosearchuuid=${isoUuid()} console=ttyS0,115200 cow_spacesize=4G`,
    "-virtfs", `local,path=${ROOT},mount_tag=oarpy,security_model=none,readonly=on`,
  ], sockDir, cpu)
  const ser = new Serial(logFile, true, secrets)
  await ser.open(qemu.sock, qemu)
  return { qemu, ser, sockDir }
}

async function finish(env: Env | undefined) {
  if (!env) return
  env.ser.close()
  env.qemu.kill()
  await Promise.race([env.qemu.exited, sleep(5000)])
  env.ser.scrub()
  rmSync(env.sockDir, { recursive: true, force: true })
}

async function powerOff(env: Env) {
  env.ser.send("poweroff\n")
  const r = await Promise.race([env.qemu.exited, sleep(120_000).then(() => "timeout" as const)])
  if (r === "timeout") { log("poweroff no termino en 120s, matando QEMU"); env.qemu.kill() }
}

/** Espera el autologin root del live ISO en ttyS0 (si pide login, entra como root sin password). */
async function liveLogin(ser: Serial, qemu: Qemu) {
  const dead = qemu.exited.then((c) => { throw new Error(`QEMU salio (codigo ${c}) durante el arranque`) })
  dead.catch(() => {})
  const wait = (async () => {
    const t0 = Date.now()
    let sentRoot = 0
    while (Date.now() - t0 < BOOT_TIMEOUT) {
      const tail = ser.buf.slice(-400)
      if (/root@archiso[^\n]*[#%] ?$/.test(tail)) break
      if (/archiso login: ?$/.test(tail) && Date.now() - sentRoot > 5000) { sentRoot = Date.now(); ser.send("root\n") }
      else if (!/login: ?$/.test(tail)) ser.send("\n")
      await sleep(2000)
    }
    if (!/root@archiso[^\n]*[#%] ?$/.test(ser.buf.slice(-400))) throw new Timeout("timeout esperando shell root del live ISO")
    ser.pos = ser.buf.length
    // zsh (autocorrect, redibujado de linea) ensucia la serie: se pasa a bash plano y sin eco.
    ser.send("unsetopt correct 2>/dev/null; exec env PS1= bash --noediting --norc --noprofile\n")
    await sleep(1500)
    ser.send("stty -echo -onlcr; export TERM=dumb PAGER=cat\n")
    await sleep(500)
    await ser.run("true", 30_000)
  })()
  await Promise.race([wait, dead])
}

async function liveSetup(ser: Serial, withNode = true) {
  const step = async (label: string, cmd: string, t: number) => {
    log(label)
    const r = await ser.run(cmd, t)
    if (r.code !== 0) throw new Error(`${label} fallo (codigo ${r.code}):\n${r.out.split("\n").slice(-15).join("\n")}`)
    return r.out
  }
  await step("montando 9p /oarpy", "mkdir -p /oarpy && mount -t 9p -o trans=virtio,version=9p2000.L oarpy /oarpy && ls /oarpy/app.ts", 60_000)
  await step("esperando red", "timeout 300 sh -c 'until curl -fsI -o /dev/null https://geo.mirror.pkgbuild.com/; do sleep 2; done'", 330_000)
  await step("esperando pacman-init (keyring)", "timeout 300 sh -c 'until systemctl is-active --quiet pacman-init.service; do sleep 2; done'", 330_000)
  if (!withNode) return
  await step("pacman -Sy nodejs", "pacman -Sy --noconfirm nodejs >/tmp/pacman-node.log 2>&1 || { tail -15 /tmp/pacman-node.log; false; }", 600_000)
}

// ---------- Smoke ----------
async function smoke(): Promise<boolean> {
  mkdirSync(LOGS, { recursive: true })
  const logFile = join(LOGS, "smoke.log")
  writeFileSync(logFile, "")
  const disk = makeDisk("smoke")
  const vars = freshVars("smoke")
  let env: Env | undefined
  let ok = true
  try {
    log("smoke: arrancando ISO live")
    env = await bootLive("smoke", disk, vars, logFile)
    await liveLogin(env.ser, env.qemu)
    log("login root OK")
    await liveSetup(env.ser)
    const checks: [string, string][] = [
      ["/run/archiso existe", "test -d /run/archiso"],
      ["/sys/firmware/efi existe (UEFI)", "test -d /sys/firmware/efi"],
      ["uid 0", "test $(id -u) -eq 0"],
      ["lsblk muestra vda", "lsblk -dn -o NAME | grep -qx vda"],
      ["/oarpy montado (app.ts)", "test -f /oarpy/app.ts"],
      ["red (curl mirror)", "curl -fsI -o /dev/null https://geo.mirror.pkgbuild.com/"],
      ["node --version >= 24", "node --version; test $(node --version | tr -d v | cut -d. -f1) -ge 24"],
      ["efivars legibles", "ls /sys/firmware/efi/efivars | head -1 | grep -q ."],
    ]
    for (const [name, cmd] of checks) {
      const r = await env.ser.run(cmd, 60_000)
      const pass = r.code === 0
      ok &&= pass
      console.log(`  ${pass ? "PASS" : "FAIL"}  ${name}${r.out && pass ? `  (${r.out.split("\n").pop()})` : ""}`)
    }
    const lsblk = await env.ser.run("lsblk -d -o NAME,SIZE,TYPE", 30_000)
    console.log(lsblk.out.split("\n").map((l) => `    ${l}`).join("\n"))
    await powerOff(env)
  } catch (e) {
    ok = false
    console.error(`[vm] smoke ERROR: ${(e as Error).message}`)
  } finally {
    await finish(env)
  }
  console.log(`[vm] smoke: ${ok ? "PASS" : "FAIL"} (log: ${logFile})`)
  return ok
}

// ---------- Caso ----------
type Check = [string, boolean, string]
type Row = { id: string; install: string; checks: Check[]; info: Record<string, string>; secs: number }

const answersOf = (id: string, c: Case) => `${c.answers ?? id}`
const readAnswers = (id: string, c: Case) => JSON.parse(readFileSync(join(VM, "answers", `${answersOf(id, c)}.json`), "utf8"))

const record = (checks: Check[], name: string, ok: boolean, detail: string) => {
  checks.push([name, ok, detail.slice(0, 200)])
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}  ${detail.slice(0, 200)}`)
}

/** Nivel de CPU segun el instalador (src/detect.ts) y segun ld.so (metodo oficial de CachyOS). */
async function captureCpu(ser: Serial): Promise<Record<string, string>> {
  const info: Record<string, string> = {}
  const get = async (cmd: string) => {
    try { return (await ser.run(cmd, 60_000)).out.replace(/\s+/g, " ").trim() } catch { return "?" }
  }
  info.cpu = await get("grep -m1 '^model name' /proc/cpuinfo | cut -d: -f2; grep -m1 '^vendor_id' /proc/cpuinfo | cut -d: -f2; grep -m1 '^cpu family' /proc/cpuinfo | cut -d: -f2")
  info.detected = await get(`node --input-type=module -e "import {detectCpu} from '/oarpy/src/detect.ts'; const d=detectCpu(); console.log(d.level)"`)
  info.ldso = await get("/lib/ld-linux-x86-64.so.2 --help | grep -E 'x86-64-v[234] \\(supported' | awk '{print $1}'")
  info.avx512_bf16 = await get("grep -m1 '^flags' /proc/cpuinfo | grep -qw avx512_bf16 && echo si || echo no")
  return info
}

async function install(id: string, c: Case, logFile: string, secrets: string[]): Promise<{ ok: boolean; note: string; info: Record<string, string>; checks: Check[] }> {
  const disk = makeDisk(id)
  const vars = freshVars(id)
  const checks: Check[] = []
  let info: Record<string, string> = {}
  let env: Env | undefined
  try {
    log(`${id}: arrancando ISO live (cpu ${c.cpu})`)
    env = await bootLive(id, disk, vars, logFile, c.cpu, secrets)
    await liveLogin(env.ser, env.qemu)
    await liveSetup(env.ser, !c.curl)
    // curl-arch: sin node todavia; install.sh lo instala, asi que no se captura la CPU con node.
    if (!c.curl) info = await captureCpu(env.ser)
    if (!c.curl) console.log(`  CPU live: ${info.cpu} | detectado=${info.detected} | ld.so=${info.ldso} | avx512_bf16=${info.avx512_bf16}`)
    log(`${id}: ejecutando instalador (timeout 45 min)`)
    const answersPath = `/oarpy/vm/answers/${answersOf(id, c)}.json`
    // curl-arch: install.sh por pipe (como `curl | bash`), sin OARPY_SRC: instala nodejs+npm y baja el codigo de GitHub.
    const cmd = c.curl
      ? `cat /oarpy/install.sh | OARPY_REF=main bash -s -- --real --headless --answers ${answersPath}`
      : `node /oarpy/app.ts --real --headless --answers ${answersPath}`
    const r = await env.ser.run(cmd, INSTALL_TIMEOUT)
    if (c.blocked) {
      record(checks, "instalador sale con codigo != 0", r.code !== 0, `codigo ${r.code}`)
      record(checks, "mensaje 'Tu CPU no soporta x86-64-v3'", /Tu CPU no soporta x86-64-v3/.test(r.out), r.out.split("\n").slice(-3).join(" | "))
      record(checks, "no se ejecuto ningun paso (sin OARPY-STEP)", !/OARPY-STEP/.test(r.out), "")
      const w = await env.ser.run("wipefs -n /dev/vda; echo ---; lsblk -rno NAME,TYPE /dev/vda", 60_000)
      const [wipe = "", parts = ""] = w.out.split("---")
      record(checks, "disco intacto: wipefs -n vacio", wipe.trim() === "", wipe.trim() || "(sin firmas)")
      record(checks, "disco intacto: lsblk sin particiones", parts.trim().split("\n").filter(Boolean).length === 1, parts.trim().replace(/\n/g, " | "))
      if (checks.some((k) => !k[1])) return { ok: false, note: "el bloqueo no se comporto como se esperaba", info, checks }
      await powerOff(env)
      return { ok: true, note: "OK", info, checks }
    }
    const res = /OARPY-RESULT: (OK|FAIL[^\n]*)/.exec(r.out)
    if (r.code !== 0 || res?.[1] !== "OK") return { ok: false, note: res?.[1] ?? `exit ${r.code}, sin OARPY-RESULT`, info, checks }
    log(`${id}: instalacion OK, apagando`)
    await powerOff(env)
    return { ok: true, note: "OK", info, checks }
  } catch (e) {
    return { ok: false, note: (e as Error).message.split("\n")[0]!, info, checks }
  } finally {
    await finish(env)
  }
}

async function bootTest(id: string, c: Case, logFile: string): Promise<Check[]> {
  const answers = readAnswers(id, c)
  const user: string = answers.username
  const pw: string = answers.password
  const luks = answers.luks === true
  const bootloader: string = answers.bootloader ?? "systemd-boot"
  const diskFile = existsSync(join(DISKS, `${id}.qcow2`)) ? join(DISKS, `${id}.qcow2`) : join(DISKS, `${id}.img`)
  const fmt = diskFile.endsWith(".qcow2") ? "qcow2" : "raw"
  const sockDir = mkdtempSync(join(process.env.XDG_RUNTIME_DIR ?? tmpdir(), "oarpy-vm-"))
  const results: Check[] = []
  const qemu = startQemu([
    "-drive", `if=pflash,format=raw,file=${join(DISKS, `${id}.VARS.4m.fd`)}`,
    "-drive", `file=${diskFile},if=virtio,format=${fmt}`,
  ], sockDir, c.cpu)
  const ser = new Serial(logFile, false, [pw])
  const env: Env = { qemu, ser, sockDir }
  try {
    log(`${id}: arrancando sistema instalado`)
    await ser.open(qemu.sock, qemu)
    const dead = qemu.exited.then((code) => { throw new Error(`QEMU salio (codigo ${code}) durante el arranque`) })
    dead.catch(() => {})
    await Promise.race([dead, (async () => {
      // Espera el login; en el camino atiende el prompt LUKS (serie) y un menu de GRUB que espere una tecla.
      const t0 = Date.now()
      let sentPass = 0
      let sawPrompt = false
      let sentGrub = false
      for (;;) {
        const fresh = ser.buf.slice(ser.pos)
        if (/login: ?$/m.test(fresh)) break
        if (luks && /(Enter passphrase for|Please enter passphrase|password is required to access)[^\n]*:? ?$/i.test(fresh.slice(-300))) {
          sawPrompt = true
          if (sentPass >= 2) throw new Error("el prompt de passphrase LUKS volvio a aparecer: passphrase rechazada")
          ser.pos = ser.buf.length
          log(`${id}: prompt LUKS detectado, enviando passphrase (redactada)`)
          ser.send(`${pw}\n`)
          sentPass++
        } else if (!sentGrub && /GNU GRUB +version/.test(fresh) && /(Use the|highlighted entry|will be executed automatically)/.test(fresh)) {
          // GRUB sin pantalla: si espera una tecla por serie, Enter arranca la entrada por defecto.
          sentGrub = true
          log(`${id}: menu de GRUB visible en serie, enviando Enter`)
          ser.send("\n")
        }
        if (Date.now() - t0 > BOOT_TIMEOUT) {
          throw new Timeout(luks && !sawPrompt ? "timeout: nunca aparecio el prompt de passphrase LUKS en la consola serie" : "timeout (600s) esperando prompt login")
        }
        await sleep(500)
      }
      ser.send(`${user}\n`)
      await ser.waitFor(/[Pp]assword: ?$|[Cc]ontrase.a: ?$/m, 30_000, "prompt password")
      ser.send(`${pw}\n`)
      await ser.waitFor(/[$#] ?$/m, 60_000, "shell del usuario")
      ser.send("exec env PS1= bash --noediting --norc --noprofile\n")
      await sleep(1500)
      ser.send("stty -echo -onlcr; export TERM=dumb PAGER=cat LC_ALL=C\n")
      await sleep(500)
      await ser.run("true", 30_000)
    })()])
    log(`${id}: login como ${user} OK`)
    const sudo = (cmd: string) => `echo '${pw}' | sudo -S -p '' ${cmd}`
    const check = async (name: string, cmd: string, test: (r: { out: string; code: number }) => boolean, t = 90_000) => {
      try {
        const r = await ser.run(cmd, t)
        record(results, name, test(r), r.out.split("\n").slice(-6).join(" | "))
      } catch (e) { record(results, name, false, (e as Error).message) }
    }
    const cachy = c.base === "cachyos"
    await check("kernel", "uname -r", (r) => cachy ? /cachyos/.test(r.out) : /arch/.test(r.out) && !/cachyos/.test(r.out))
    await check("hostname", "cat /etc/hostname", (r) => r.out === answers.hostname)
    await check("system running", "systemctl is-system-running; systemctl --failed --no-legend --plain | cut -d' ' -f1", (r) => /^(running|degraded)/.test(r.out))
    await check("chroot command", sudo("test -f /root/oarpy-chroot-ok"), (r) => r.code === 0)
    const expectRepos = c.repos
    await check("pacman repos", "pacman-conf --repo-list | tr '\\n' ' '", (r) =>
      r.code === 0 && /\bcore\b/.test(r.out) && /\bextra\b/.test(r.out) && (!cachy || /cachyos/.test(r.out)) &&
      (expectRepos === undefined || r.out.trim() === expectRepos.join(" ")))
    if (c.mirror) {
      const { has, hasNot } = c.mirror
      await check(`mirrorlist ${has}`, "grep -rh '^Include' /etc/pacman.conf /etc/pacman.d/*.conf | sort -u | tr '\\n' ' '", (r) =>
        r.out.includes(has) && (!hasNot || !r.out.includes(hasNot)))
    }
    await check("pacman -Sy", sudo("pacman -Sy"), (r) => r.code === 0, 300_000)
    if (c.levelRepo) {
      const repo = c.levelRepo
      await check(`pacman -Si desde [${repo}]`, `p=$(pacman -Sl ${repo} | awk 'NR==1{print $2}'); echo "pkg=$p"; pacman -Si ${repo}/$p | grep -E '^(Repository|Name|Version)' | tr '\\n' ' '`, (r) =>
        r.code === 0 && /pkg=\S+/.test(r.out) && new RegExp(`Repository\\s*:\\s*${repo}\\b`).test(r.out))
    }
    await check("red: ruta por defecto", "ip route | grep -m1 '^default'", (r) => r.code === 0)
    await check("red: ping archlinux.org", "ping -c1 -W5 archlinux.org | tail -2", (r) => r.code === 0, 60_000)
    await check("NetworkManager activo", "systemctl is-active NetworkManager", (r) => r.out === "active")
    await check("findmnt /boot", "findmnt -n /boot", (r) => r.code === 0)
    await check("kernel cmdline: console=ttyS0", "cat /proc/cmdline", (r) => /console=ttyS0/.test(r.out))
    if (luks) {
      await check("LUKS: vda2 es crypto_LUKS", "lsblk -rno NAME,TYPE,FSTYPE", (r) => /^vda2 part crypto_LUKS$/m.test(r.out))
      await check("LUKS: / en /dev/mapper/cryptroot", "findmnt -no SOURCE /", (r) => r.out.trim() === "/dev/mapper/cryptroot")
    }
    if (bootloader === "grub") {
      await check("GRUB: /boot/grub/grub.cfg", sudo("test -s /boot/grub/grub.cfg"), (r) => r.code === 0)
      await check("GRUB: /boot/EFI/BOOT/BOOTX64.EFI (fallback)", sudo("test -f /boot/EFI/BOOT/BOOTX64.EFI"), (r) => r.code === 0)
    }
    ser.send("sudo -k; sudo -S -p '' poweroff <<< '" + pw + "'\n")
    await Promise.race([qemu.exited, sleep(120_000)])
  } catch (e) {
    record(results, "boot/login", false, (e as Error).message)
    console.error(`[vm] ${id}: ERROR ${(e as Error).message}`)
  } finally {
    await finish(env)
  }
  return results
}

async function runCase(id: string): Promise<Row> {
  const c = CASES[id]!
  const t0 = Date.now()
  mkdirSync(LOGS, { recursive: true })
  const ilog = join(LOGS, `${id}-install.log`)
  const blog = join(LOGS, `${id}-boot.log`)
  writeFileSync(ilog, "")
  writeFileSync(blog, "")
  const secrets = [String(readAnswers(id, c).password)]
  const inst = await install(id, c, ilog, secrets)
  const row: Row = { id, install: inst.ok ? "PASS" : `FAIL (${inst.note})`, checks: inst.checks, info: inst.info, secs: 0 }
  if (inst.ok && !c.blocked) row.checks = await bootTest(id, c, blog)
  if (c.level && inst.info.detected !== undefined) {
    const okLevel = inst.info.detected === c.level
    record(row.checks, `nivel de CPU detectado = ${c.level}`, okLevel, `detectado=${inst.info.detected} ld.so=[${inst.info.ldso}] bf16=${inst.info.avx512_bf16} cpu=${inst.info.cpu}`)
  }
  row.secs = Math.round((Date.now() - t0) / 1000)
  return row
}

const mmss = (s: number) => `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`
const rowOk = (r: Row) => r.install === "PASS" && r.checks.length > 0 && r.checks.every((k) => k[1])

function summary(rows: Row[], file: string, table: boolean): boolean {
  const lines: string[] = []
  if (table) {
    const hdr = ["caso", "install", "checks", "nivel", "uname -r", "duracion"]
    const body = rows.map((r) => [
      r.id, r.install === "PASS" ? "PASS" : "FAIL", `${r.checks.filter((k) => k[1]).length}/${r.checks.length}${rowOk(r) ? "" : " FAIL"}`,
      r.info.detected ?? "?", r.checks.find((k) => k[0] === "kernel")?.[2] ?? "-", mmss(r.secs),
    ])
    const w = hdr.map((h, i) => Math.max(h.length, ...body.map((b) => b[i]!.length)))
    const fmt = (cols: string[]) => cols.map((x, i) => x.padEnd(w[i]!)).join("  ")
    lines.push(fmt(hdr), fmt(w.map((n) => "-".repeat(n))), ...body.map(fmt), "")
  }
  for (const r of rows) {
    lines.push(`== ${r.id}: install ${r.install} (${mmss(r.secs)})`)
    if (r.info.cpu) lines.push(`   cpu: ${r.info.cpu} | detectado=${r.info.detected} | ld.so=[${r.info.ldso}] | avx512_bf16=${r.info.avx512_bf16}`)
    for (const [n, ok, d] of r.checks) lines.push(`   ${ok ? "PASS" : "FAIL"}  ${n}${d ? `  [${d}]` : ""}`)
  }
  const ok = rows.every(rowOk)
  lines.push("", `RESULTADO: ${ok ? "OK" : "FAIL"}`)
  const text = lines.join("\n")
  console.log(`\n${text}`)
  writeFileSync(join(LOGS, file), text + "\n")
  return ok
}

// ---------- main ----------
const arg = process.argv[2]
if (arg === "clean") {
  for (const f of existsSync(DISKS) ? readdirSync(DISKS) : []) rmSync(join(DISKS, f), { force: true })
  log("discos borrados")
  process.exit(0)
}
if (!arg || (arg !== "--smoke" && arg !== "all" && arg !== "matrix" && !CASES[arg])) {
  console.error(`uso: node vm/run.ts <${Object.keys(CASES).join("|")}|all|matrix> | --smoke | clean`)
  process.exit(2)
}
try { mustHave() } catch (e) { console.error(`[vm] ${(e as Error).message}`); process.exit(2) }
if (arg === "--smoke") process.exit((await smoke()) ? 0 : 1)
const ids = arg === "all" ? FLAVORS : arg === "matrix" ? MATRIX : [arg]
const rows: Row[] = []
for (const id of ids) rows.push(await runCase(id))
process.exit(summary(rows, arg === "matrix" ? "matrix-summary.txt" : "summary.txt", arg === "matrix") ? 0 : 1)
