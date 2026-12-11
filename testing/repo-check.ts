// Verificacion de repos SIN root y SIN efectos en el host (necesita red: solo GET a los mirrors de los perfiles).
// Uso: npm run repo-check [-- <caso> ...]   (casos: arch cachyos-v3 cachyos-v4 cachyos-znver4 omarchy endeavouros)
//
// Toma los comandos de repos del plan real (generatePlan), reescribe /etc/... a una raiz temporal bajo
// <proyecto>/tmp/repo-check/<caso>/ y los ejecuta ahi. Luego usa pacman/pacman-conf con --config/--dbpath propios.
// No toca /etc, /var/lib/pacman ni el keyring del host. No se incluye en `npm test` (usa red).
import { spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import type { CpuLevel } from "../src/detect.ts"
import { effectiveRepos, type Flavor } from "../src/flavors.ts"
import { currentFlavor } from "../src/packages.ts"
import { generatePlan, REPOS_DROPIN, type PlanStep } from "../src/plan.ts"
import { createState, type InstallState } from "../src/state.ts"
import { OPTIONAL_PACKAGES } from "../src/packages.ts"

const PROJECT = fileURLToPath(new URL("../", import.meta.url)).replace(/\/$/, "")
const BASE = `${PROJECT}/tmp/repo-check`
const ARCH_MIRROR = "Server = https://geo.mirror.pkgbuild.com/$repo/os/$arch"

interface CaseDef {
  id: string
  flavor: string
  level: CpuLevel
  /** false = solo parseo de la configuracion (sin bajar bases ni mirrorlists de paquetes de mas). */
  network: boolean
  expectedOrder: string[]
}

const ARCH_REPOS = ["core", "extra", "multilib"]
const CASES: CaseDef[] = [
  { id: "arch", flavor: "arch", level: "v3", network: true, expectedOrder: ARCH_REPOS },
  {
    id: "cachyos-v3", flavor: "cachyos", level: "v3", network: true,
    expectedOrder: ["cachyos-v3", "cachyos-core-v3", "cachyos-extra-v3", "cachyos", ...ARCH_REPOS],
  },
  {
    id: "cachyos-v4", flavor: "cachyos", level: "v4", network: false,
    expectedOrder: ["cachyos-v4", "cachyos-core-v4", "cachyos-extra-v4", "cachyos", ...ARCH_REPOS],
  },
  {
    id: "cachyos-znver4", flavor: "cachyos", level: "znver4", network: false,
    expectedOrder: ["cachyos-znver4", "cachyos-core-znver4", "cachyos-extra-znver4", "cachyos", ...ARCH_REPOS],
  },
  { id: "omarchy", flavor: "omarchy", level: "v3", network: true, expectedOrder: [...ARCH_REPOS, "omarchy"] },
  { id: "endeavouros", flavor: "endeavouros", level: "v3", network: true, expectedOrder: [...ARCH_REPOS, "endeavouros"] },
]

interface Check {
  name: string
  ok: boolean
  evidence: string
}

interface Result {
  id: string
  checks: Check[]
  notes: string[]
  mirrorFiles: string[]
  sig: string
}

class Abort extends Error {}

// --- ejecucion segura -------------------------------------------------------------------------

const FORBIDDEN = /\b(pacman -U|pacman-key|pacstrap|mount|umount|sgdisk|mkfs[.\w]*|arch-chroot|sudo)\b/

function run(file: string, args: string[], opts: { cwd?: string; input?: string; timeout?: number } = {}) {
  const r = spawnSync(file, args, {
    cwd: opts.cwd,
    input: opts.input,
    encoding: "utf8",
    timeout: opts.timeout ?? 180_000,
    env: { ...process.env, LC_ALL: "C" },
  })
  return { code: r.status ?? (r.error ? 127 : 1), out: r.stdout ?? "", err: (r.stderr ?? "") + (r.error ? String(r.error) : "") }
}

/** Rutas absolutas: un directorio raiz conocido, o dos componentes (no `/i` de un sed ni `//host` de una URL). */
const ABS_PATH =
  /(?<![\w.:/$%\]-])\/(?:(?:etc|usr|var|mnt|tmp|home|root|dev|proc|sys|opt|boot|run|bin|sbin|lib\w*|srv|media)(?![\w-])|[\w.-]+\/[\w.-]+)[^\s'"]*/g

/** Reescribe /etc/... a la raiz temporal y verifica que no quede ninguna ruta absoluta fuera de ella. */
export function rewriteToRoot(command: string, root: string): string {
  if (FORBIDDEN.test(command)) throw new Abort(`comando prohibido: ${command}`)
  const rewritten = command.replace(/(?<![\w./$-])\/etc\//g, `${root}/etc/`)
  const paths = rewritten.match(ABS_PATH) ?? []
  for (const p of paths) {
    if (!p.startsWith(`${root}/`)) throw new Abort(`ruta fuera de la raiz temporal (${p}) en: ${command}`)
  }
  return rewritten
}

function runPlanCommand(command: string, root: string): { code: number; out: string; err: string } {
  const rewritten = rewriteToRoot(command, root)
  return run("sh", ["-c", rewritten], { cwd: root })
}

// --- armado de la raiz temporal ----------------------------------------------------------------

function baseConf(root: string): string {
  const inc = `Include = ${root}/etc/pacman.d/mirrorlist`
  return [
    "[options]",
    "Architecture = auto",
    "SigLevel = Required DatabaseOptional",
    "LocalFileSigLevel = Optional",
    "",
    "[core]", inc, "",
    "[extra]", inc, "",
    "[multilib]", inc, "",
  ].join("\n")
}

function makeState(def: CaseDef): InstallState {
  const state = createState({
    disks: [{ name: "vda", path: "/dev/vda", size: "10G", model: "repo-check" }],
    cpu: { level: def.level, vendor: "AuthenticAMD", detected: true },
  })
  Object.assign(state, {
    flavorId: def.flavor,
    cpuLevel: def.level,
    username: "ana",
    password: "x",
    passwordConfirm: "x",
    optionalPackages: OPTIONAL_PACKAGES.map((p) => p.value),
  })
  return state
}

/** Pasos del plan que editan pacman.conf / el drop-in (se ejecutan en la raiz temporal). */
function editSteps(plan: PlanStep[]): PlanStep[] {
  return plan.filter(
    (s) =>
      s.phase === "repos" &&
      !s.command.includes("/mnt") &&
      (s.command.includes(REPOS_DROPIN) || /\/etc\/pacman\.conf/.test(s.command)) &&
      !/^pacman /.test(s.command),
  )
}

/** Resuelve y baja los paquetes *mirrorlist* con la misma logica curl|grep de bootstrapCommand. */
function fetchMirrorlists(flavor: Flavor, plan: PlanStep[], root: string, res: Result, checks: Check[]) {
  const pkgs = (flavor.bootstrap?.packages ?? []).filter((p) => /mirrorlist$/.test(p))
  for (const pkg of pkgs) {
    const step = plan.find((s) => s.phase === "repos" && s.command.startsWith("file=$(curl") && s.command.includes(`'${pkg}-[0-9]`))
    if (!step) {
      checks.push({ name: `mirrorlist ${pkg}`, ok: false, evidence: "el plan no trae el comando de resolucion" })
      continue
    }
    const marker = " && pacman -U --noconfirm "
    const at = step.command.indexOf(marker)
    if (at < 0) throw new Abort(`forma inesperada del comando bootstrap: ${step.command}`)
    const resolve = step.command.slice(0, at)
    const dir = step.command.slice(at + marker.length).replace(/\$file$/, "")
    if (!/^https:\/\/[^\s]+\/$/.test(dir)) throw new Abort(`mirrorDir inesperado: ${dir}`)
    if (FORBIDDEN.test(resolve)) throw new Abort(`comando prohibido: ${resolve}`)
    const r = run("sh", ["-c", `${resolve}; printf '%s' "$file"`], { cwd: root })
    const file = r.out.trim()
    if (r.code !== 0 || !file) {
      checks.push({ name: `mirrorlist ${pkg}`, ok: false, evidence: `no se pudo resolver el archivo: ${r.err.trim().slice(0, 150)}` })
      continue
    }
    const pkgPath = `${root}/cache/${file}`
    const dl = run("curl", ["-fsSL", "-o", pkgPath, `${dir}${file}`])
    if (dl.code !== 0) {
      checks.push({ name: `mirrorlist ${pkg}`, ok: false, evidence: `descarga fallida: ${dl.err.trim().slice(0, 150)}` })
      continue
    }
    const stage = `${root}/cache/extract-${pkg}`
    mkdirSync(stage, { recursive: true })
    const x = run("bsdtar", ["-xf", pkgPath, "-C", stage, "--include", "etc/pacman.d/*mirrorlist*"])
    const dest = `${stage}/etc/pacman.d`
    const files = x.code === 0 && existsSync(dest) ? readdirSync(dest).filter((f) => f !== "mirrorlist") : []
    for (const f of files) cpSync(`${dest}/${f}`, `${root}/etc/pacman.d/${f}`)
    res.mirrorFiles.push(file)
    checks.push({
      name: `mirrorlist ${pkg}`,
      ok: files.length > 0,
      evidence: files.length > 0 ? `${file} -> ${files.join(", ")}` : `bsdtar no extrajo nada: ${x.err.trim().slice(0, 150)}`,
    })
  }
}

// --- pacman ------------------------------------------------------------------------------------

function pacmanArgs(root: string, conf: string): string[] {
  return ["--config", conf, "--dbpath", `${root}/db`, "--cachedir", `${root}/cache`, "--logfile", `${root}/log`, "--gpgdir", `${root}/gnupg`]
}

function syncDbs(root: string, conf: string) {
  rmSync(`${root}/db`, { recursive: true, force: true })
  mkdirSync(`${root}/db`, { recursive: true })
  return run("fakeroot", ["pacman", "-Sy", ...pacmanArgs(root, conf), "--noconfirm"])
}

const tail = (s: string, n = 220) => s.trim().split("\n").slice(-3).join(" | ").slice(0, n)

function repoOf(root: string, conf: string, pkg: string): string | null {
  const r = run("pacman", ["-Si", ...pacmanArgs(root, conf), pkg])
  if (r.code !== 0) return null
  return /^Repository\s*:\s*(\S+)/m.exec(r.out)?.[1] ?? null
}

function neverSigConf(conf: string): string {
  return readFileSync(conf, "utf8").replace(/^(SigLevel|LocalFileSigLevel)\s*=.*$/gm, "$1 = Never")
}

/**
 * Keyring temporal rootless. gpg-agent no arranca bajo fakeroot (busca /run/user/0), asi que las
 * operaciones de pacman-key corren en un user+mount namespace propio (`unshare -rm`) con un tmpfs
 * privado en /run/user: no toca el host. Las keys salen del keyserver del perfil (recv; si dirmngr
 * falla, GET HKP con curl + pacman-key --add).
 */
function setupTempKeyring(root: string, flavor: Flavor, conf: string): string[] {
  const log: string[] = []
  const g = `${root}/gnupg`
  const script = [
    "mount -t tmpfs tmpfs /run/user && mkdir -m700 /run/user/0 || exit 90",
    'K="--config $CONF --gpgdir $GPG"',
    "pacman-key $K --init || exit 91",
    "pacman-key $K --populate archlinux || exit 92",
    'if [ -n "$KEYID" ]; then',
    '  pacman-key $K --recv-keys "$KEYID" ${KEYSERVER:+--keyserver "$KEYSERVER"} ||',
    '    { curl -fsSL "https://$KEYSERVER/pks/lookup?op=get&options=mr&search=0x$KEYID" -o "$ASC" && pacman-key $K --add "$ASC"; } || exit 93',
    '  pacman-key $K --lsign-key "$KEYID" || exit 94',
    "fi",
    'gpgconf --homedir "$GPG" --kill all',
  ].join("\n")
  writeFileSync(`${root}/cache/keys.sh`, script)
  const keys = flavor.keyring.keys.length > 0 ? flavor.keyring.keys : [{ id: "", keyserver: "" }]
  keys.forEach((key, i) => {
    if (key.id && !/^[0-9A-Fa-f]+$/.test(key.id)) throw new Abort(`key id invalido: ${key.id}`)
    if (key.keyserver && !/^[\w.-]+$/.test(key.keyserver)) throw new Abort(`keyserver invalido: ${key.keyserver}`)
    const r = spawnSync("unshare", ["-rm", "sh", `${root}/cache/keys.sh`], {
      encoding: "utf8",
      timeout: 300_000,
      env: { ...process.env, LC_ALL: "C", CONF: conf, GPG: g, KEYID: key.id, KEYSERVER: key.keyserver ?? "", ASC: `${root}/cache/key-${i}.asc` },
    })
    log.push(`${key.id ? key.id.slice(-8) : "init"}: exit ${r.status}${r.status ? ` (${tail((r.stderr ?? "") + (r.stdout ?? ""), 120)})` : ""}`)
  })
  return log
}

function trySignatures(root: string, flavor: Flavor, conf: string, res: Result, checks: Check[]): string {
  // Intento 1: SigLevels reales, keyring vacio.
  let r = syncDbs(root, conf)
  if (r.code === 0) {
    checks.push({ name: "pacman -Sy (SigLevel real, keyring vacio)", ok: true, evidence: tail(r.out) })
    res.sig = "bases: sin firma o sin keys que verificar; "
  } else {
    res.notes.push(`-Sy con SigLevel real y keyring vacio fallo: ${tail(r.err || r.out)}`)
  }
  // Intento 2: keyring temporal con la key del flavor.
  const klog = setupTempKeyring(root, flavor, conf)
  res.notes.push(`keyring temporal: ${klog.join("; ")}`)
  const keyed = klog.every((l) => /exit 0/.test(l))
  if (keyed && r.code !== 0) {
    r = syncDbs(root, conf)
    checks.push({ name: "pacman -Sy (SigLevel real + keyring temporal)", ok: r.code === 0, evidence: r.code === 0 ? "bases verificadas con la key importada" : tail(r.err || r.out) })
    if (r.code === 0) res.sig = "bases: FIRMAS VERIFICADAS con keyring temporal; "
  }
  if (r.code === 0) {
    // Verificacion de firma de paquete: baja un paquete pequeno del repo del flavor con el SigLevel real.
    const pkg = flavor.keyring.packages[0]
    if (pkg && keyed) {
      const w = run("fakeroot", ["pacman", "-Sw", ...pacmanArgs(root, conf), "--noconfirm", pkg])
      checks.push({ name: `firma de paquete: -Sw ${pkg} (SigLevel real)`, ok: w.code === 0, evidence: w.code === 0 ? tail(w.out) : tail(w.err || w.out) })
      res.sig += w.code === 0 ? `paquete ${pkg} verificado con SigLevel real` : `paquete ${pkg} FALLO la verificacion`
    } else {
      res.sig += "paquetes: no verificados"
    }
    return conf
  }
  // Intento 3: solo en la copia temporal, SigLevel = Never.
  const nosig = `${root}/etc/pacman.nosig.conf`
  writeFileSync(nosig, neverSigConf(conf))
  r = syncDbs(root, nosig)
  res.sig = "NO PROBADA (se uso SigLevel = Never solo en la copia temporal)"
  checks.push({
    name: "pacman -Sy (SigLevel = Never, firmas NO verificadas)",
    ok: r.code === 0,
    evidence: r.code === 0 ? tail(r.out) : tail(r.err || r.out),
  })
  return nosig
}

// --- un caso -----------------------------------------------------------------------------------

function runCase(def: CaseDef): Result {
  const root = `${BASE}/${def.id}`
  if (!root.startsWith(`${PROJECT}/tmp/repo-check/`)) throw new Abort(`raiz temporal invalida: ${root}`)
  rmSync(root, { recursive: true, force: true })
  for (const d of ["etc/pacman.d", "db", "cache", "gnupg"]) mkdirSync(`${root}/${d}`, { recursive: true })
  writeFileSync(`${root}/log`, "")
  const conf = `${root}/etc/pacman.conf`
  writeFileSync(conf, baseConf(root))
  writeFileSync(`${root}/etc/pacman.d/mirrorlist`, `${ARCH_MIRROR}\n`)

  const res: Result = { id: def.id, checks: [], notes: [], mirrorFiles: [], sig: "no aplica (solo parseo)" }
  const checks = res.checks
  const state = makeState(def)
  const flavor = currentFlavor(state)
  const plan = generatePlan(state)

  // 3. Ediciones del plan, en la raiz temporal.
  const edits = editSteps(plan)
  const expectRepos = effectiveRepos(flavor, def.level).length > 0
  if (expectRepos && edits.length < 2) {
    checks.push({ name: "pasos de edicion del plan", ok: false, evidence: `solo ${edits.length} pasos encontrados` })
  }
  // Las mirrorlists van antes: el Include se resuelve al parsear, no al escribir.
  if (def.network || flavor.bootstrap) fetchMirrorlists(flavor, plan, root, res, checks)
  for (const step of edits) {
    const r = runPlanCommand(step.command, root)
    checks.push({
      name: `plan: ${step.description}`.slice(0, 90),
      ok: r.code === 0,
      evidence: r.code === 0 ? "ok" : tail(r.err),
    })
  }

  // 5. Orden de repos.
  const list = run("pacman-conf", ["--config", conf, "--repo-list"])
  const order = list.out.trim().split("\n").filter(Boolean)
  checks.push({
    name: "orden de repos (pacman-conf --repo-list)",
    ok: list.code === 0 && JSON.stringify(order) === JSON.stringify(def.expectedOrder),
    evidence: list.code === 0 ? order.join(" > ") : tail(list.err),
  })
  const probe = def.expectedOrder.find((r) => !ARCH_REPOS.includes(r) && /^(cachyos-v3|cachyos-v4|cachyos-znver4|omarchy|endeavouros)$/.test(r)) ?? "core"
  const probes = def.flavor === "cachyos" ? [probe, "cachyos"] : [probe]
  for (const name of probes) {
    const s = run("pacman-conf", ["--config", conf, "--repo", name, "Server"])
    const servers = s.out.trim().split("\n").filter(Boolean)
    checks.push({
      name: `Server de [${name}]`,
      ok: s.code === 0 && servers.length > 0 && servers.every((x) => /^https:\/\//.test(x)),
      evidence: servers.length > 0 ? `${servers.length} servers, p.ej. ${servers[0]}` : `sin servers ${tail(s.err)}`,
    })
  }
  if (!def.network) return res

  // 6. Bases de datos.
  const used = trySignatures(root, flavor, conf, res, checks)
  const synced = checks.some((c) => c.name.startsWith("pacman -Sy") && c.ok)
  if (!synced) return res

  // 7. Paquetes.
  const exists = (pkg: string, repoRe?: RegExp, label = `${pkg}`) => {
    const repo = repoOf(root, used, pkg)
    checks.push({
      name: repoRe ? `${label} desde ${repoRe.source}` : `${label} existe`,
      ok: repo !== null && (!repoRe || repoRe.test(repo)),
      evidence: `-Si ${pkg}: Repository = ${repo ?? "NO ENCONTRADO"}`,
    })
  }
  if (def.id === "cachyos-v3") {
    exists("linux-cachyos")
    exists("linux-cachyos-headers")
    const cands = ["glibc", "bash", "zlib", "coreutils"]
    const seen = cands.map((p) => `${p}=${repoOf(root, used, p) ?? "?"}`)
    checks.push({
      name: "prioridad: paquete core viene de cachyos-*-v3",
      ok: seen.some((x) => /=cachyos-(core-|extra-)?v3$/.test(x)),
      evidence: seen.join(", "),
    })
    exists("cachyos-keyring")
    exists("cachyos-mirrorlist")
  } else if (def.id === "omarchy") {
    exists("omarchy-keyring", /^omarchy$/)
    exists("yay", /^omarchy$/)
    exists("expat", /^(core|extra)$/)
    exists("hyprland", /^(core|extra)$/)
  } else if (def.id === "endeavouros") {
    exists("endeavouros-keyring", /^endeavouros$/)
    exists("endeavouros-mirrorlist", /^endeavouros$/)
    exists("pacman", /^core$/)
  } else if (def.id === "arch") {
    exists("linux", /^core$/)
    exists("base", /^core$/)
  }

  const pacstrap = plan.find((s) => s.phase === "pacstrap")?.command ?? ""
  const list2 = pacstrap.split(" /mnt ")[1]?.split(" ").filter(Boolean) ?? []
  const p = run("pacman", ["-Sddp", "--print-format", "%r/%n", ...pacmanArgs(root, used), ...list2])
  const missing = [...p.err.matchAll(/target not found: (\S+)/g)].map((m) => m[1])
  const resolved = p.out.trim().split("\n").filter(Boolean)
  checks.push({
    name: `lista de pacstrap (${list2.length} paquetes) resuelve`,
    ok: p.code === 0 && missing.length === 0 && resolved.length >= list2.length,
    evidence: missing.length > 0 ? `FALTAN: ${missing.join(", ")}` : p.code !== 0 ? tail(p.err) : resolved.slice(0, 6).join(" ") + " ...",
  })
  return res
}

// --- salida ------------------------------------------------------------------------------------

function main() {
  const t0 = Date.now()
  const only = process.argv.slice(2)
  const defs = only.length > 0 ? CASES.filter((c) => only.includes(c.id)) : CASES
  if (defs.length === 0) throw new Abort(`casos validos: ${CASES.map((c) => c.id).join(", ")}`)
  mkdirSync(BASE, { recursive: true })
  const results: Result[] = []
  for (const def of defs) {
    console.log(`... ${def.id}`)
    try {
      results.push(runCase(def))
    } catch (e) {
      if (e instanceof Abort) {
        console.error(`ABORTADO: ${e.message}`)
        process.exit(2)
      }
      throw e
    }
  }
  let failed = 0
  for (const r of results) {
    console.log(`\n=== ${r.id} ===`)
    for (const c of r.checks) {
      if (!c.ok) failed++
      console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}\n      ${c.evidence}`)
    }
    if (r.mirrorFiles.length > 0) console.log(`  mirrorlists resueltas: ${r.mirrorFiles.join(", ")}`)
    console.log(`  firmas: ${r.sig}`)
    for (const n of r.notes) console.log(`  nota: ${n}`)
  }
  console.log(
    "\nInclude de un archivo con cabeceras de seccion al final de pacman.conf: " +
      (results.filter((r) => ["omarchy", "endeavouros"].includes(r.id)).every((r) => r.checks.find((c) => c.name.startsWith("orden"))?.ok)
        ? "SE PARSEA BIEN (orden verificado)"
        : "NO verificado / fallo"),
  )
  console.log(`\n${failed === 0 ? "OK" : `${failed} FAIL`} en ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  process.exit(failed === 0 ? 0 : 1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main()
