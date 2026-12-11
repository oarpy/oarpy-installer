import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { bootstrapCommand, displayCommand, generatePlan, type PlanStep, stdinFor } from "../src/plan.ts"
import { finalPackages } from "../src/packages.ts"
import { createState, type InstallState } from "../src/state.ts"
import { TEST_DISKS } from "../testing/helpers.ts"

const PASSWORD = "claveSuperSecreta99"

function stateFor(patch: Partial<InstallState> = {}, vendor = "AuthenticAMD"): InstallState {
  const state = createState({ disks: TEST_DISKS, cpu: { level: "v3", vendor, detected: true } })
  Object.assign(state, { username: "ana", password: PASSWORD, passwordConfirm: PASSWORD, disk: "/dev/vda" }, patch)
  return state
}
const find = (plan: PlanStep[], re: RegExp) => plan.find((s) => re.test(s.command))
const index = (plan: PlanStep[], re: RegExp) => plan.findIndex((s) => re.test(s.command))

test("kernelParams se agregan a la linea options de la entrada de arranque", () => {
  const plan = generatePlan(stateFor({ kernelParams: ["console=ttyS0,115200", "loglevel=7"] }))
  const entry = find(plan, /loader\/entries\/oarpy\.conf/)!.command
  assert.match(entry, /"options root=UUID=\$\(blkid -s UUID -o value \/dev\/vda2\) rw console=ttyS0,115200 loglevel=7"/)
  // sin parametros la linea queda como antes
  const plain = find(generatePlan(stateFor()), /loader\/entries\/oarpy\.conf/)!.command
  assert.match(plain, /"options root=UUID=\$\(blkid -s UUID -o value \/dev\/vda2\) rw"/)
  // con LUKS tambien, y con GRUB van a GRUB_CMDLINE_LINUX
  const luks = find(generatePlan(stateFor({ luks: true, kernelParams: ["console=ttyS0"] })), /entries\/oarpy\.conf/)!.command
  assert.match(luks, /cryptdevice=UUID=.*root=\/dev\/mapper\/cryptroot rw console=ttyS0"/)
  const grub = generatePlan(stateFor({ bootloader: "grub", kernelParams: ["console=ttyS0"] }))
  assert.match(find(grub, /GRUB_CMDLINE_LINUX/)!.command, /GRUB_CMDLINE_LINUX=\\"console=ttyS0\\"/)
})

test("la entrada de CachyOS usa vmlinuz-linux-cachyos e initramfs-linux-cachyos.img", () => {
  const entry = find(generatePlan(stateFor({ flavorId: "cachyos" })), /entries\/oarpy\.conf/)!.command
  assert.match(entry, /"linux \/vmlinuz-linux-cachyos"/)
  assert.match(entry, /"initrd \/initramfs-linux-cachyos\.img"/)
  assert.match(entry, /mkdir -p \/mnt\/boot\/loader\/entries/)
})

test("el microcode solo se carga si su paquete se instala (por vendor)", () => {
  const amd = generatePlan(stateFor({}, "AuthenticAMD"))
  assert.match(find(amd, /entries\/oarpy\.conf/)!.command, /"initrd \/amd-ucode\.img" "initrd \/initramfs-linux\.img"/)
  assert.match(amd.find((s) => s.phase === "pacstrap")!.command, / amd-ucode/)
  const intel = generatePlan(stateFor({}, "GenuineIntel"))
  assert.match(find(intel, /entries\/oarpy\.conf/)!.command, /intel-ucode\.img/)
  assert.doesNotMatch(find(intel, /entries\/oarpy\.conf/)!.command, /amd-ucode/)
  const unknown = generatePlan(stateFor({}, ""))
  assert.doesNotMatch(find(unknown, /entries\/oarpy\.conf/)!.command, /ucode/)
  assert.doesNotMatch(unknown.find((s) => s.phase === "pacstrap")!.command, /ucode/)
})

test("pacman.conf, repos y mirrorlists del flavor se copian a /mnt antes de la configuracion", () => {
  for (const flavorId of ["cachyos", "omarchy", "endeavouros"]) {
    const plan = generatePlan(stateFor({ flavorId }))
    const pacstrap = index(plan, /^pacstrap /)
    const copy = index(plan, /^cp \/etc\/pacman\.conf \/mnt\/etc\/pacman\.conf && cp \/etc\/pacman\.d\/\*mirrorlist \/etc\/pacman\.d\/oarpy-repos\.conf \/mnt\/etc\/pacman\.d\/$/)
    assert.ok(copy > pacstrap, `${flavorId}: se copia justo despues de pacstrap`)
    assert.ok(copy < index(plan, /genfstab/), `${flavorId}: antes de genfstab`)
    assert.ok(copy < index(plan, /locale-gen/))
  }
  // Arch oficial: pacstrap ya copia la mirrorlist; no hay repos extra que copiar
  assert.equal(index(generatePlan(stateFor({ flavorId: "arch" })), /\/mnt\/etc\/pacman\.conf/), -1)
})

test("el keyring del flavor se instala en el destino y se puebla en el chroot", () => {
  const cases: [string, string][] = [["cachyos", "cachyos-keyring"], ["omarchy", "omarchy-keyring"], ["endeavouros", "endeavouros-keyring"]]
  for (const [flavorId, keyring] of cases) {
    const state = stateFor({ flavorId })
    assert.ok(finalPackages(state).includes(keyring), `${keyring} va en pacstrap`)
    const plan = generatePlan(state)
    const populate = index(plan, /^arch-chroot \/mnt pacman-key --populate$/)
    assert.ok(populate > index(plan, /^pacstrap /), `${flavorId}: populate despues de pacstrap`)
    assert.equal(plan[populate]!.phase, "chroot")
    assert.ok(populate > index(plan, /cp \/etc\/pacman\.conf/))
  }
  // el gnupg del live (con las keys del flavor firmadas) se copia antes de pacstrap
  const plan = generatePlan(stateFor({ flavorId: "omarchy" }))
  const gnupg = index(plan, /cp -a \/etc\/pacman\.d\/gnupg \/mnt\/etc\/pacman\.d\/gnupg/)
  assert.ok(gnupg > index(plan, /--lsign-key 40DFB630/) && gnupg < index(plan, /^pacstrap /))
  assert.match(plan[gnupg]!.command, /gpgconf --homedir \/etc\/pacman\.d\/gnupg --kill all/)
  // el keyring de Omarchy se instala en el live solo despues de -Syy
  assert.ok(index(plan, /^pacman -S --noconfirm --needed omarchy-keyring$/) > index(plan, /^pacman -Syy$/))
})

test("la contraseña nunca esta en un comando; chpasswd y cryptsetup la reciben por stdin", () => {
  for (const luks of [false, true]) {
    const plan = generatePlan(stateFor({ luks }))
    assert.equal(JSON.stringify(plan).includes(PASSWORD), false)
    for (const step of plan) assert.equal(step.command.includes(PASSWORD), false)
    const secret = plan.filter((s) => s.stdinSecret)
    assert.deepEqual(
      secret.map((s) => s.command),
      luks
        ? [
            "cryptsetup luksFormat --type luks2 --batch-mode --key-file=- /dev/vda2",
            "cryptsetup open --key-file=- /dev/vda2 cryptroot",
            "arch-chroot /mnt chpasswd",
          ]
        : ["arch-chroot /mnt chpasswd"],
    )
    const chpasswd = secret.at(-1)!
    assert.equal(chpasswd.stdinSecret, "password")
    assert.equal(stdinFor(chpasswd, PASSWORD), `ana:${PASSWORD}\n`)
    if (luks) assert.equal(stdinFor(secret[0]!, PASSWORD), PASSWORD) // sin salto de linea
    assert.equal(stdinFor(plan[0]!, PASSWORD), undefined)
    // la vista dry-run sigue mostrando el marcador
    assert.equal(displayCommand(chpasswd), "printf %s 'ana:<contraseña>' | arch-chroot /mnt chpasswd")
    assert.equal(displayCommand(plan[0]!), plan[0]!.command)
  }
})

test("la simulacion y el resumen muestran <contraseña> y no la clave", async () => {
  const { summaryLines } = await import("../src/describe.ts")
  const text = summaryLines(stateFor()).join("\n")
  assert.match(text, /ana:<contraseña>/)
  assert.equal(text.includes(PASSWORD), false)
})

test("correcciones del plan para correr de verdad", () => {
  const plan = generatePlan(stateFor({ timezone: "America/Argentina/Buenos_Aires" }))
  // las particiones se releen antes de formatear
  assert.ok(index(plan, /^partprobe \/dev\/vda && udevadm settle$/) > index(plan, /sgdisk -n2/))
  assert.ok(index(plan, /^partprobe/) < index(plan, /^mkfs\.fat/))
  // ESP con permisos cerrados
  assert.ok(find(plan, /^mount --mkdir -o umask=0077 \/dev\/vda1 \/mnt\/boot$/))
  // hwclock no mata la instalacion si la VM no tiene RTC; la zona se verifica
  const tz = find(plan, /ln -sf \/usr\/share\/zoneinfo/)!.command
  assert.match(tz, /^\[ -e \/mnt\/usr\/share\/zoneinfo\/America\/Argentina\/Buenos_Aires \]/)
  assert.match(tz, /hwclock --systohc \|\| echo/)
  // el locale se verifica antes de generar
  assert.match(find(plan, /locale-gen/)!.command, /grep -q '\^es_AR\.UTF-8 ' \/mnt\/etc\/locale\.gen && arch-chroot \/mnt locale-gen$/)
  // reflector no rompe el plan si falla
  assert.match(find(plan, /^systemctl stop reflector/)!.command, /\|\| echo 'aviso: reflector falló/)
  // fstab despues de que todo este montado y pacstrap hecho
  assert.ok(index(plan, /genfstab/) > index(plan, /^pacstrap /))
})

test("bootstrap: grep sin coincidencias falla con un mensaje claro; con coincidencia instala", () => {
  const dir = mkdtempSync(join(tmpdir(), "oarpy-bootstrap-"))
  try {
    const script = (name: string, body: string) => {
      writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`)
      chmodSync(join(dir, name), 0o755)
    }
    const cmd = bootstrapCommand("https://mirror.example/repo/", "cachyos-keyring")
    const env = { ...process.env, PATH: `${dir}:${process.env.PATH}` }
    const run = () => spawnSync("bash", ["-euo", "pipefail", "-c", cmd], { env, encoding: "utf8" })
    script("curl", `echo '<a href="otro-paquete-1-1-any.pkg.tar.zst">x</a>'`)
    script("pacman", `echo "PACMAN-NO-DEBIO-CORRER $*"`)
    const miss = run()
    assert.notEqual(miss.status, 0)
    assert.match(miss.stderr, /No se encontró cachyos-keyring en https:\/\/mirror\.example\/repo\//)
    assert.doesNotMatch(miss.stdout, /PACMAN-NO-DEBIO-CORRER/)
    script("curl", `echo '<a href="cachyos-keyring-1-1-any.pkg.tar.zst">a</a> <a href="cachyos-keyring-20240331-1-any.pkg.tar.zst">b</a>'`)
    script("pacman", `echo "PACMAN $*"`)
    const hit = run()
    assert.equal(hit.status, 0)
    assert.match(hit.stdout, /^PACMAN -U --noconfirm https:\/\/mirror\.example\/repo\/cachyos-keyring-20240331-1-any\.pkg\.tar\.zst$/m)
    // curl falla (sin red): tambien corta
    script("curl", "exit 22")
    assert.notEqual(run().status, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test("cada comando del plan es sintaxis bash valida (bash -n) para todos los flavors y modos", () => {
  for (const flavorId of ["arch", "cachyos", "omarchy", "endeavouros"]) {
    for (const luks of [false, true]) {
      for (const bootloader of ["systemd-boot", "grub"] as const) {
        const plan = generatePlan(stateFor({ flavorId, luks, bootloader, kernelParams: ["console=ttyS0,115200"] }))
        for (const step of plan) {
          if (step.phase === "shell") continue
          const out = spawnSync("bash", ["-n", "-c", step.command], { encoding: "utf8" })
          assert.equal(out.status, 0, `${flavorId} ${step.description}: ${out.stderr}`)
        }
      }
    }
  }
  assert.ok(execFileSync("bash", ["--version"]).length > 0)
})

// ---- keyring en el live (hallazgo 4) ----------------------------------------------------------

test("archlinux-keyring se actualiza primero en TODOS los flavors, antes de keys, bootstrap o repos", () => {
  for (const flavorId of ["arch", "cachyos", "omarchy", "endeavouros"]) {
    const plan = generatePlan(stateFor({ flavorId }))
    const refresh = index(plan, /^pacman -Sy --noconfirm archlinux-keyring$/)
    assert.ok(refresh >= 0, flavorId)
    assert.equal(plan[refresh]!.phase, "repos")
    for (const later of [/pacman-key --recv-keys/, /pacman -U /, /oarpy-repos\.conf/, /^pacman -Syy?$/, /pacman-key --populate archlinux/]) {
      const at = index(plan, later)
      if (at >= 0) assert.ok(refresh < at, `${flavorId}: keyring antes de ${later}`)
    }
    assert.equal(plan.slice(0, refresh).some((s) => s.phase === "repos" && /recv-keys|pacman -U/.test(s.command)), false)
  }
})

// ---- pacman.conf: snapshot, restauracion y aserciones (hallazgo 3) -----------------------------

test("CachyOS/EndeavourOS: snapshot de pacman.conf antes del primer pacman -U y restauracion despues del ultimo", () => {
  for (const flavorId of ["cachyos", "endeavouros"]) {
    const plan = generatePlan(stateFor({ flavorId }))
    const snapshot = index(plan, /oarpy-base/)
    assert.match(plan[snapshot]!.command, /^\[ -f \/etc\/pacman\.conf\.oarpy-base \] \|\| cp -p \/etc\/pacman\.conf \/etc\/pacman\.conf\.oarpy-base$/)
    const installs = plan.flatMap((s, i) => (/pacman -U /.test(s.command) ? [i] : []))
    assert.ok(installs.length > 0)
    assert.ok(snapshot < installs[0]!, `${flavorId}: snapshot antes del primer pacman -U`)
    const restore = index(plan, /^cp -f \/etc\/pacman\.conf\.oarpy-base \/etc\/pacman\.conf && rm -f \/etc\/pacman\.conf\.pacnew$/)
    assert.ok(restore > installs.at(-1)!, `${flavorId}: restauracion despues del ultimo pacman -U`)
    assert.ok(restore < index(plan, /oarpy-repos\.conf >|> \/etc\/pacman\.d\/oarpy-repos\.conf/), `${flavorId}: restauracion antes de nuestras ediciones`)
    assert.ok(restore < index(plan, /^sed -i .*pacman\.conf|>> \/etc\/pacman\.conf/))
  }
  // sin bootstrap (omarchy, arch) no hay nada que guardar
  for (const flavorId of ["omarchy", "arch"]) assert.equal(index(generatePlan(stateFor({ flavorId })), /oarpy-base/), -1)
})

/** Ejecuta el comando del plan en un directorio temporal en lugar de /etc (solo bash, sin pacman). */
function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "oarpy-conf-"))
  mkdirSync(join(dir, "pacman.d"))
  mkdirSync(join(dir, "bin"))
  const base = ["[options]", "#Architecture = auto", "", "[core]", "Include = /etc/pacman.d/mirrorlist", "", "[extra]", "Include = /etc/pacman.d/mirrorlist", ""].join("\n")
  writeFileSync(join(dir, "pacman.conf"), base)
  // pacman-conf falso: lista las secciones de pacman.conf, expandiendo los Include que existen en el sandbox
  const fakePacmanConf = `#!/bin/bash
list() { while IFS= read -r l; do case "$l" in "[options]") ;; "["*"]") n=\${l#[}; echo "\${n%]}";; "Include = "*) f=\${l#Include = }; [ -f "$f" ] && list "$f";; esac; done < "$1"; }
list ${join(dir, "pacman.conf")}
exit 0
`
  writeFileSync(join(dir, "bin", "pacman-conf"), fakePacmanConf, { mode: 0o755 })
  const env = { ...process.env, PATH: `${join(dir, "bin")}:${process.env.PATH}` }
  const run = (command: string) =>
    spawnSync("bash", ["-euo", "pipefail", "-c", command.replaceAll("/etc/pacman.", `${dir}/pacman.`)], { env, encoding: "utf8" })
  return { dir, base, run, conf: () => readFileSync(join(dir, "pacman.conf"), "utf8"), cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

const stepCommand = (plan: PlanStep[], re: RegExp) => {
  const step = plan.find((s) => re.test(s.description))
  assert.ok(step, String(re))
  return step.command
}

test("snapshot/restauracion: si el bootstrap pisa pacman.conf, se recupera el original y se borra el .pacnew", () => {
  const sb = sandbox()
  try {
    const plan = generatePlan(stateFor({ flavorId: "cachyos" }))
    assert.equal(sb.run(stepCommand(plan, /Guardar una copia de pacman\.conf/)).status, 0)
    assert.equal(readFileSync(join(sb.dir, "pacman.conf.oarpy-base"), "utf8"), sb.base)
    writeFileSync(join(sb.dir, "pacman.conf"), "[options]\n# pisado por el paquete pacman de CachyOS\n")
    writeFileSync(join(sb.dir, "pacman.conf.pacnew"), "x")
    // un segundo snapshot (rerun) no guarda el conf pisado
    assert.equal(sb.run(stepCommand(plan, /Guardar una copia de pacman\.conf/)).status, 0)
    assert.equal(readFileSync(join(sb.dir, "pacman.conf.oarpy-base"), "utf8"), sb.base)
    assert.equal(sb.run(stepCommand(plan, /Restaurar el pacman\.conf original/)).status, 0)
    assert.equal(sb.conf(), sb.base)
    assert.equal(existsSync(join(sb.dir, "pacman.conf.pacnew")), false)
  } finally {
    sb.cleanup()
  }
})

test("las ediciones de pacman.conf se aplican y las aserciones pasan (cachyos antes de core; omarchy al final)", () => {
  for (const [flavorId, order] of [["cachyos", ["cachyos-v3", "cachyos-core-v3", "cachyos-extra-v3", "cachyos", "core", "extra"]], ["omarchy", ["core", "extra", "omarchy"]]] as const) {
    const sb = sandbox()
    try {
      const plan = generatePlan(stateFor({ flavorId }))
      const sequence = [/^Escribir los repos/, /^Incluirlos/, /^Verificar que pacman\.conf incluye/, /^Ajustar Architecture/, /^Verificar Architecture/, /^Verificar que los repos quedaron/]
      for (const re of sequence) {
        const step = plan.find((s) => re.test(s.description))
        if (!step) continue // omarchy no ajusta Architecture
        const out = sb.run(step.command)
        assert.equal(out.status, 0, `${flavorId} ${step.description}: ${out.stderr}`)
      }
      const listed = spawnSync("pacman-conf", ["--repo-list"], { env: { ...process.env, PATH: `${join(sb.dir, "bin")}:${process.env.PATH}` }, encoding: "utf8" }).stdout.trim().split("\n")
      assert.deepEqual(listed, order as unknown as string[])
    } finally {
      sb.cleanup()
    }
  }
})

test("las aserciones FALLAN cuando la edicion no se aplico (con mensaje claro)", () => {
  const plan = generatePlan(stateFor({ flavorId: "cachyos" }))
  const include = stepCommand(plan, /^Verificar que pacman\.conf incluye/)
  const arch = stepCommand(plan, /^Verificar Architecture = auto/)
  const order = stepCommand(plan, /^Verificar que los repos quedaron/)
  const sb = sandbox()
  const drop = `${sb.dir}/pacman.d/oarpy-repos.conf`
  try {
    // conf sin editar: las tres fallan
    const noInclude = sb.run(include)
    assert.notEqual(noInclude.status, 0)
    assert.match(noInclude.stderr, /no incluye .*oarpy-repos\.conf.*no se aplicó/)
    const noArch = sb.run(arch) // solo hay "#Architecture = auto" comentado
    assert.notEqual(noArch.status, 0)
    assert.match(noArch.stderr, /Architecture = auto/)
    const noRepos = sb.run(order)
    assert.notEqual(noRepos.status, 0)
    assert.match(noRepos.stderr, /repos esperados en este orden: cachyos-v3 cachyos-core-v3 cachyos-extra-v3 cachyos core\. Orden real: core extra/)
    // un Include comentado no cuenta
    writeFileSync(join(sb.dir, "pacman.conf"), "#Include = /etc/pacman.d/oarpy-repos.conf\n")
    assert.notEqual(sb.run(include).status, 0)
    // Architecture aplicada: pasa
    assert.equal(sb.run(stepCommand(plan, /^Ajustar Architecture/)).status, 0) // sed sobre un conf sin esa linea: no cambia nada
    assert.notEqual(sb.run(arch).status, 0)
    writeFileSync(join(sb.dir, "pacman.conf"), "[options]\nArchitecture = auto\n")
    assert.equal(sb.run(arch).status, 0)
    // los repos existen pero DESPUES de core (la edicion de "antes de core" no se aplico bien): orden incorrecto
    writeFileSync(join(sb.dir, "pacman.d", "oarpy-repos.conf"), "[cachyos-v3]\n[cachyos-core-v3]\n[cachyos-extra-v3]\n[cachyos]\n")
    writeFileSync(join(sb.dir, "pacman.conf"), `[core]\n[extra]\nInclude = ${drop}\n`)
    const wrongOrder = sb.run(order)
    assert.notEqual(wrongOrder.status, 0)
    assert.match(wrongOrder.stderr, /Orden real: core extra cachyos-v3/)
    // falta uno de los repos
    writeFileSync(join(sb.dir, "pacman.d", "oarpy-repos.conf"), "[cachyos-v3]\n[cachyos]\n")
    writeFileSync(join(sb.dir, "pacman.conf"), `Include = ${drop}\n[core]\n[extra]\n`)
    assert.notEqual(sb.run(order).status, 0)
    // correcto: pasa
    writeFileSync(join(sb.dir, "pacman.d", "oarpy-repos.conf"), "[cachyos-v3]\n[cachyos-core-v3]\n[cachyos-extra-v3]\n[cachyos]\n")
    assert.equal(sb.run(order).status, 0)
    // pacman-conf roto: falla
    writeFileSync(join(sb.dir, "bin", "pacman-conf"), "#!/bin/sh\nexit 1\n", { mode: 0o755 })
    assert.match(sb.run(order).stderr, /pacman-conf --repo-list falló/)
  } finally {
    sb.cleanup()
  }
})

test("cada asercion va inmediatamente despues de su edicion y la de orden justo antes de -Syy", () => {
  for (const flavorId of ["cachyos", "omarchy", "endeavouros"]) {
    const plan = generatePlan(stateFor({ flavorId }))
    const place = plan.findIndex((s) => /^Incluirlos/.test(s.description))
    assert.match(plan[place + 1]!.command, /^grep -q '\^Include = \/etc\/pacman\.d\/oarpy-repos\.conf\$' \/etc\/pacman\.conf \|\| /)
    assert.match(plan[place + 1]!.command, /oarpy-repos\.conf/)
    const syy = index(plan, /^pacman -Syy$/)
    assert.match(plan[syy - 1]!.command, /pacman-conf --repo-list/)
  }
  const cachy = generatePlan(stateFor({ flavorId: "cachyos" }))
  const adjust = cachy.findIndex((s) => /^Ajustar Architecture/.test(s.description))
  assert.match(cachy[adjust + 1]!.command, /^grep -q '\^Architecture = auto' \/etc\/pacman\.conf \|\|/)
  // el flavor oficial no toca pacman.conf: ni aserciones ni snapshot
  assert.equal(index(generatePlan(stateFor({ flavorId: "arch" })), /pacman-conf|oarpy-base/), -1)
})

// ---- GRUB (hallazgo 7) ----------------------------------------------------------------------------

test("GRUB se instala tambien con --removable (ruta de respaldo para NVRAM no persistente)", () => {
  const plan = generatePlan(stateFor({ bootloader: "grub" }))
  const cmd = find(plan, /grub-install/)!.command
  assert.match(cmd, /arch-chroot \/mnt grub-install --target=x86_64-efi --efi-directory=\/boot --bootloader-id=GRUB \|\| echo 'aviso/)
  assert.match(cmd, /; arch-chroot \/mnt grub-install --target=x86_64-efi --efi-directory=\/boot --removable$/)
  assert.ok(index(plan, /grub-install/) < index(plan, /grub-mkconfig/))
  // systemd-boot no lo necesita
  assert.equal(index(generatePlan(stateFor()), /grub-install/), -1)
})
