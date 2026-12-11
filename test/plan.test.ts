import assert from "node:assert/strict"
import { test } from "node:test"
import { loadFlavors } from "../src/flavors.ts"
import { generatePlan, PHASES, type PlanStep } from "../src/plan.ts"
import { createState, type InstallState } from "../src/state.ts"
import { TEST_DISKS } from "../testing/helpers.ts"

function stateFor(patch: Partial<InstallState> = {}): InstallState {
  const state = createState({
    disks: TEST_DISKS,
    cpu: { level: "v3", vendor: "AuthenticAMD", detected: true },
  })
  Object.assign(state, { username: "ana", password: "x", passwordConfirm: "x" }, patch)
  return state
}

const commands = (plan: PlanStep[], phase?: string) =>
  plan.filter((s) => !phase || s.phase === phase).map((s) => s.command)
/** El bloque que escribe los repos (sin las URLs de bootstrap, que traen todas las mirrorlists). */
const repoDropin = (plan: PlanStep[]) =>
  plan.find((s) => /^printf .* > \/etc\/pacman\.d\/oarpy-repos\.conf$/.test(s.command))?.command ?? ""
const indexOf = (plan: PlanStep[], re: RegExp) => plan.findIndex((s) => re.test(s.command))

test("las fases salen en el orden: disco, repos, pacstrap, chroot, shell, cierre", () => {
  const plan = generatePlan(stateFor())
  const seen = [...new Set(plan.map((s) => s.phase))]
  assert.deepEqual(seen, PHASES)
  // y nunca se intercalan
  const order = plan.map((s) => PHASES.indexOf(s.phase))
  assert.deepEqual(order, [...order].sort((a, b) => a - b))
})

test("CachyOS configura repos y keyring antes de pacstrap y usa linux-cachyos", () => {
  const plan = generatePlan(stateFor({ flavorId: "cachyos", cpuLevel: "v3" }))
  const pacstrap = indexOf(plan, /^pacstrap /)
  const key = indexOf(plan, /pacman-key --recv-keys F3B607488DB35A47/)
  const dropin = indexOf(plan, /\[cachyos-v3\]/)
  const include = indexOf(plan, /Include = \/etc\/pacman\.d\/oarpy-repos\.conf/)
  assert.ok(key >= 0 && dropin >= 0 && include >= 0 && pacstrap >= 0)
  assert.ok(key < pacstrap && dropin < pacstrap && include < pacstrap)
  assert.match(plan[pacstrap]!.command, /linux-cachyos/)
  assert.match(plan[pacstrap]!.command, /cachyos-keyring/)
  assert.doesNotMatch(plan[pacstrap]!.command, / linux /)
  assert.match(commands(plan, "repos").join("\n"), /Architecture = auto/)
  // un nivel v3 no debe escribir repos v4 ni znver4
  assert.doesNotMatch(repoDropin(plan), /v4|znver4/)
})

test("CachyOS con otro nivel de CPU cambia el conjunto de repos", () => {
  const v4 = repoDropin(generatePlan(stateFor({ flavorId: "cachyos", cpuLevel: "v4" })))
  assert.match(v4, /\[cachyos-core-v4\]/)
  assert.doesNotMatch(v4, /cachyos-v3\]/)
  const zen = repoDropin(generatePlan(stateFor({ flavorId: "cachyos", cpuLevel: "znver4" })))
  assert.match(zen, /'\[cachyos-core-znver4\]' 'Include = \/etc\/pacman\.d\/cachyos-v4-mirrorlist'/)
  assert.doesNotMatch(zen, /cachyos-znver4-mirrorlist/)
})

test("CachyOS inserta los repos antes de [core] y escribe Architecture = auto despues de los repos", () => {
  const plan = generatePlan(stateFor({ flavorId: "cachyos", cpuLevel: "v3" }))
  const dropin = indexOf(plan, /^printf .* > \/etc\/pacman\.d\/oarpy-repos\.conf$/)
  const include = indexOf(plan, /^sed -i '\/\^\\\[core\\\]\/i Include = \/etc\/pacman\.d\/oarpy-repos\.conf' \/etc\/pacman\.conf$/)
  const arch = indexOf(plan, /Architecture = auto\/' \/etc\/pacman\.conf$/)
  const sync = indexOf(plan, /^pacman -Syy$/)
  const gnupg = indexOf(plan, /cp -a \/etc\/pacman\.d\/gnupg/)
  const pacstrap = indexOf(plan, /^pacstrap /)
  assert.ok(dropin >= 0 && include > dropin && arch > include && sync > arch && gnupg > sync && pacstrap > gnupg)
  assert.equal(indexOf(plan, />> \/etc\/pacman\.conf/), -1)
  assert.doesNotMatch(JSON.stringify(plan), /x86_64_v3|x86_64_v4/)
})

test("CachyOS: claves, luego bootstrap (4 paquetes + su pacman), luego los repos", () => {
  const plan = generatePlan(stateFor({ flavorId: "cachyos", cpuLevel: "v4" }))
  const key = indexOf(plan, /--recv-keys F3B607488DB35A47 --keyserver keyserver\.ubuntu\.com .*--lsign-key F3B607488DB35A47/)
  const boot = (pkg: string) => indexOf(plan, new RegExp(`grep -oE '${pkg}-\\[0-9\\]`))
  const names = ["cachyos-keyring", "cachyos-mirrorlist", "cachyos-v3-mirrorlist", "cachyos-v4-mirrorlist", "pacman"]
  const idx = names.map(boot)
  assert.ok(idx.every((i) => i > key), "bootstrap despues de las claves")
  assert.deepEqual(idx, [...idx].sort((a, b) => a - b))
  assert.ok(idx.every((i) => i >= 0))
  assert.ok(Math.max(...idx) < indexOf(plan, /oarpy-repos\.conf$/))
  const step = plan[idx[0]!]!.command
  assert.match(step, /curl -fsS https:\/\/mirror\.cachyos\.org\/repo\/x86_64\/cachyos\/ \| grep -oE .*\| sort -uV \| tail -1/)
  assert.match(step, /pacman -U --noconfirm https:\/\/mirror\.cachyos\.org\/repo\/x86_64\/cachyos\/\$file$/)
})

test("CachyOS en una CPU v1/v2 no genera repos y el plan queda bloqueado", () => {
  for (const cpuLevel of ["v1", "v2"] as const) {
    const plan = generatePlan(stateFor({ flavorId: "cachyos", cpuLevel }))
    assert.equal(repoDropin(plan), "")
    assert.ok(indexOf(plan, /exit 1/) >= 0)
    assert.match(JSON.stringify(plan), /Tu CPU no soporta x86-64-v3/)
  }
})

test("Omarchy agrega el repo al final, con keys.openpgp.org, y no toca Architecture", () => {
  const plan = generatePlan(stateFor({ flavorId: "omarchy" }))
  const repos = commands(plan, "repos")
  assert.ok(repos.some((c) => /--recv-keys 40DFB630FF42BCFFB047046CF0134EE680CAC571 --keyserver keys\.openpgp\.org/.test(c)))
  assert.doesNotMatch(repos.join("\n"), /keyserver\.ubuntu\.com/)
  assert.match(repoDropin(plan), /'\[omarchy\]' 'SigLevel = Optional TrustAll' 'Server = https:\/\/pkgs\.omarchy\.org\/stable\/\$arch'/)
  const dropin = indexOf(plan, /oarpy-repos\.conf$/)
  const append = indexOf(plan, />> \/etc\/pacman\.conf$/)
  const sync = indexOf(plan, /^pacman -Syy$/)
  const keyring = indexOf(plan, /^pacman -S --noconfirm --needed omarchy-keyring$/)
  assert.ok(dropin >= 0 && append > dropin && sync > append && keyring > sync)
  assert.equal(indexOf(plan, /sed -i '\/\^\\\[core/), -1)
  assert.equal(indexOf(plan, /Architecture/), -1)
  assert.equal(indexOf(plan, /stable-mirror\.omarchy\.org/), -1)
  // solo el keyring: nunca los meta-paquetes de escritorio omarchy / omarchy-settings
  assert.doesNotMatch(commands(plan, "pacstrap")[0]!, /omarchy(?!-keyring)/)
  assert.match(commands(plan, "pacstrap")[0]!, / omarchy-keyring/)
})

test("Omarchy usa su mirrorlist de Arch solo si archMirrorOverride se activa", () => {
  const state = stateFor({ flavorId: "omarchy" })
  const omarchy = state.flavors.find((f) => f.id === "omarchy")!
  assert.equal(omarchy.archMirrorOverride?.enabled, false)
  omarchy.archMirrorOverride!.enabled = true
  const plan = generatePlan(state)
  assert.match(commands(plan, "repos").join("\n"), /Server = https:\/\/stable-mirror\.omarchy\.org\/\$repo\/os\/\$arch'? > \/etc\/pacman\.d\/mirrorlist/)
})

test("EndeavourOS: PackageRequired, al final, y el mirrorlist se instala antes de -Syy", () => {
  const plan = generatePlan(stateFor({ flavorId: "endeavouros" }))
  assert.match(repoDropin(plan), /'\[endeavouros\]' 'SigLevel = PackageRequired' 'Include = \/etc\/pacman\.d\/endeavouros-mirrorlist'/)
  assert.doesNotMatch(repoDropin(plan), /DatabaseOptional/)
  const key = indexOf(plan, /--recv-keys 0F20FADC599D1C46EB556455AED8858E4B9813F1/)
  const keyring = indexOf(plan, /grep -oE 'endeavouros-keyring-/)
  const mirrorlist = indexOf(plan, /grep -oE 'endeavouros-mirrorlist-/)
  const dropin = indexOf(plan, /oarpy-repos\.conf$/)
  const append = indexOf(plan, />> \/etc\/pacman\.conf$/)
  const sync = indexOf(plan, /^pacman -Syy$/)
  assert.ok(key >= 0 && keyring > key && mirrorlist > keyring && dropin > mirrorlist && append > dropin && sync > append)
  assert.match(plan[mirrorlist]!.command, /mirror\.alpix\.eu\/endeavouros\/repo\/endeavouros\/x86_64\//)
  assert.equal(indexOf(plan, /sed -i '\/\^\\\[core/), -1)
})

test("EndeavourOS: la key que se importa es la que firma keyring y mirrorlist (no la 497AF5... antigua)", () => {
  const plan = generatePlan(stateFor({ flavorId: "endeavouros" }))
  const all = commands(plan, "repos").join("\n")
  assert.match(all, /--recv-keys 0F20FADC599D1C46EB556455AED8858E4B9813F1 /)
  assert.match(all, /--lsign-key 0F20FADC599D1C46EB556455AED8858E4B9813F1/)
  assert.doesNotMatch(all, /497AF50C/)
})

test("ningun plan ni perfil deja <VERSION> sin resolver", () => {
  for (const flavor of loadFlavors()) {
    assert.doesNotMatch(JSON.stringify(flavor), /<VERSION>/, flavor.id)
    assert.doesNotMatch(JSON.stringify(flavor), /A VERIFICAR|TODO: verificar/, flavor.id)
    for (const cpuLevel of ["v1", "v3", "v4", "znver4"] as const) {
      assert.doesNotMatch(JSON.stringify(generatePlan(stateFor({ flavorId: flavor.id, cpuLevel }))), /<VERSION>/, flavor.id)
    }
  }
})

test("el plan de Arch no agrega repos extra", () => {
  const plan = generatePlan(stateFor({ flavorId: "arch" }))
  const repos = commands(plan, "repos").join("\n")
  assert.doesNotMatch(repos, /oarpy-repos\.conf/)
  assert.doesNotMatch(repos, /--recv-keys/)
  assert.match(commands(plan, "pacstrap")[0]!, / linux /)
})

test("el plan termina con la shell del chroot y luego el cierre; nada desmonta antes", () => {
  const plan = generatePlan(stateFor())
  const shell = plan.findIndex((s) => s.phase === "shell")
  assert.equal(plan[shell]!.command, "arch-chroot /mnt")
  assert.match(plan[shell]!.description, /shell root interactiva/)
  assert.match(plan[shell]!.description, /repo de UI a mano/)
  assert.deepEqual(commands(plan, "shell"), ["arch-chroot /mnt"])
  assert.deepEqual(plan.slice(shell + 1).map((s) => s.phase), ["close", "close"])
  assert.deepEqual(commands(plan, "close"), ["umount -R /mnt", "reboot"])
  assert.ok(plan.slice(1, shell).every((s) => !/umount|cryptsetup close/.test(s.command)))
  assert.ok(plan.every((s) => !/firstboot|git clone|bootstrap\.sh/.test(s.command)))
  assert.match(commands(plan, "pacstrap")[0]!, / git /)
})

test("con LUKS el cierre tambien cierra el volumen cifrado", () => {
  const plan = generatePlan(stateFor({ luks: true }))
  assert.deepEqual(commands(plan, "close"), ["umount -R /mnt", "cryptsetup close cryptroot", "reboot"])
  assert.equal(plan.findLastIndex((s) => /cryptsetup close/.test(s.command)) > plan.findIndex((s) => s.phase === "shell"), true)
})

test("LUKS agrega pasos de cryptsetup, el hook encrypt y el paquete", () => {
  const plain = generatePlan(stateFor({ luks: false }))
  const luks = generatePlan(stateFor({ luks: true }))
  assert.equal(indexOf(plain, /cryptsetup (luks|open)/), -1)
  const format = indexOf(luks, /cryptsetup luksFormat/)
  const open = indexOf(luks, /cryptsetup open/)
  const mkfs = indexOf(luks, /mkfs\.ext4 -F \/dev\/mapper\/cryptroot/)
  assert.ok(format >= 0 && open > format && mkfs > open)
  assert.ok(indexOf(luks, /HOOKS=.*encrypt/) >= 0)
  assert.match(commands(luks, "pacstrap")[0]!, /cryptsetup/)
  assert.ok(indexOf(luks, /cryptdevice=UUID=/) >= 0)
})

test("el plan nunca incluye la contrasena y numera particiones nvme con p", () => {
  const plan = generatePlan(stateFor({ password: "claveSuperSecreta", disk: "/dev/nvme0n1" }))
  assert.equal(JSON.stringify(plan).includes("claveSuperSecreta"), false)
  assert.ok(indexOf(plan, /mkfs\.fat -F32 \/dev\/nvme0n1p1/) >= 0)
  const sda = generatePlan(stateFor({ disk: "/dev/sda" }))
  assert.ok(indexOf(sda, /mkfs\.fat -F32 \/dev\/sda1/) >= 0)
})

test("modo manual usa cfdisk y marcadores de particion", () => {
  const plan = generatePlan(stateFor({ partitionMode: "manual" }))
  assert.ok(indexOf(plan, /^cfdisk /) >= 0)
  assert.equal(indexOf(plan, /sgdisk/), -1)
})
