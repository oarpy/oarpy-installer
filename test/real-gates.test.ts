import assert from "node:assert/strict"
import { test } from "node:test"
import { fakeProbe } from "../testing/gate-probe.ts"
import {
  checkAllGates,
  checkDiskGates,
  checkEnvironmentGates,
  GATE_EXIT_CODE,
  isArchisoLive,
  type GateProbe,
  gateMessage,
  realProbe,
  resolveDisk,
  WIPE_ENV,
} from "../src/real/gates.ts"

const fake = fakeProbe

const failure = (result: ReturnType<typeof checkAllGates>) => (result.ok ? null : result)

test("con todo en orden las cinco puertas pasan para un disco virtio", () => {
  assert.deepEqual(checkAllGates(fake(), "/dev/vda"), { ok: true })
})

test("puerta 1: sin /run/archiso falla (no es el ISO live)", () => {
  const result = failure(checkAllGates(fake({ paths: ["/sys/firmware/efi"], isMountpoint: () => false }), "/dev/vda"))
  assert.equal(result?.gate, 1)
  assert.match(result!.reason, /ISO live de Arch/)
  assert.match(gateMessage(result!), /PUERTA DE SEGURIDAD 1\/5/)
})

test("puerta 2: sin root falla", () => {
  const result = failure(checkAllGates(fake({ uid: () => 1000 }), "/dev/vda"))
  assert.equal(result?.gate, 2)
  assert.match(result!.reason, /root/)
})

test("puerta 3: sin /sys/firmware/efi falla (solo UEFI)", () => {
  const result = failure(checkAllGates(fake({ paths: ["/run/archiso", "/run/archiso/airootfs"] }), "/dev/vda"))
  assert.equal(result?.gate, 3)
  assert.match(result!.reason, /UEFI/)
})

test("puerta 4: disco inexistente, particion, y el disco del que arranco el ISO", () => {
  const missing = failure(checkAllGates(fake(), "/dev/vdz"))
  assert.equal(missing?.gate, 4)
  assert.match(missing!.reason, /no existe/)
  const part = failure(checkAllGates(fake(), "/dev/vda1"))
  assert.equal(part?.gate, 4)
  assert.match(part!.reason, /no es un disco entero/)
  const boot = failure(checkAllGates(fake({ bootDisk: () => "/dev/vda" }), "/dev/vda"))
  assert.equal(boot?.gate, 4)
  assert.match(boot!.reason, /arrancó el ISO/)
  assert.equal(failure(checkDiskGates(fake(), ""))?.gate, 4)
})

test("puerta 5: un disco no virtio exige OARPY_I_KNOW_THIS_WIPES con el path exacto", () => {
  const none = failure(checkAllGates(fake(), "/dev/sda"))
  assert.equal(none?.gate, 5)
  assert.match(none!.reason, new RegExp(`${WIPE_ENV}=/dev/sda`))
  const other = failure(checkAllGates(fake({ env: (n) => (n === WIPE_ENV ? "/dev/sdb" : undefined) }), "/dev/sda"))
  assert.equal(other?.gate, 5)
  const exact = checkAllGates(fake({ env: (n) => (n === WIPE_ENV ? "/dev/sda" : undefined) }), "/dev/sda")
  assert.deepEqual(exact, { ok: true })
  // virtio no la necesita
  assert.deepEqual(checkAllGates(fake(), "/dev/vda"), { ok: true })
})

test("las puertas de entorno se chequean antes que las del disco", () => {
  const result = failure(checkAllGates(fake({ paths: [] }), "/dev/vdz"))
  assert.equal(result?.gate, 1)
  assert.equal(checkEnvironmentGates(fake()).ok, true)
  assert.equal(GATE_EXIT_CODE, 2)
})

test("con el probe REAL de este host las puertas fallan (no es el ISO live)", () => {
  const result = checkAllGates(realProbe(), "/dev/vda")
  assert.equal(result.ok, false)
  if (!result.ok) {
    assert.equal(result.gate, 1)
    assert.match(result.reason, /\/run\/archiso/)
  }
  assert.equal(realProbe().exists("/run/archiso"), false)
  assert.equal(isArchisoLive(realProbe()), false)
})

// ---- fallo cerrado (hallazgo 1) -------------------------------------------------------------

test("puerta 4 falla CERRADO: bootDisk null y el ISO es /dev/vdb -> el iso9660 lo atrapa", () => {
  const types = { "/dev/vda": "disk", "/dev/vdb": "disk" }
  const probe = fake({
    types,
    bootDisk: () => null,
    isoDisk: () => null,
    fstypes: (d) => (d === "/dev/vdb" ? ["iso9660", "iso9660", "vfat"] : ["vfat", "ext4"]),
  })
  const bad = failure(checkAllGates(probe, "/dev/vdb"))
  assert.equal(bad?.gate, 4)
  assert.match(bad!.reason, /iso9660/)
  // el otro disco, sin iso9660 ni montajes, sigue siendo seguro aunque no se conozca el disco de arranque
  assert.deepEqual(checkAllGates(probe, "/dev/vda"), { ok: true })
})

test("puerta 4: un hijo montado (o el propio disco) se rechaza", () => {
  const mounted = failure(checkAllGates(fake({ mountpoints: () => ["/run/archiso/bootmnt"] }), "/dev/vda"))
  assert.equal(mounted?.gate, 4)
  assert.match(mounted!.reason, /montada.*\/run\/archiso\/bootmnt/)
})

test("puerta 4: swap activo sobre una particion del disco se rechaza", () => {
  const swap = failure(checkAllGates(fake({ swaps: () => ["/dev/vda2"] }), "/dev/vda"))
  assert.equal(swap?.gate, 4)
  assert.match(swap!.reason, /swap/)
  // swap en OTRO disco no molesta
  assert.deepEqual(checkAllGates(fake({ swaps: () => ["/dev/vdb2"] }), "/dev/vda"), { ok: true })
})

test("puerta 4: el disco del ISO segun /proc/cmdline (blkid) o findmnt se rechaza", () => {
  const byCmdline = failure(checkAllGates(fake({ isoDisk: () => "/dev/vda", bootDisk: () => null }), "/dev/vda"))
  assert.equal(byCmdline?.gate, 4)
  assert.match(byCmdline!.reason, /arrancó el ISO/)
  assert.equal(failure(checkAllGates(fake({ bootDisk: () => "/dev/vda" }), "/dev/vda"))?.gate, 4)
})

test("puerta 4: si algo no se puede consultar, se rechaza con mensaje claro (nunca pasa)", () => {
  for (const patch of [
    { mountpoints: () => null },
    { fstypes: () => null },
    { names: () => null },
    { swaps: () => null },
  ]) {
    const result = failure(checkAllGates(fake(patch), "/dev/vda"))
    assert.equal(result?.gate, 4, JSON.stringify(Object.keys(patch)))
    assert.match(result!.reason, /No se pudo comprobar .* de \/dev\/vda/)
  }
})

// ---- archiso real (hallazgo 2) ----------------------------------------------------------------

test("puerta 1: un `mkdir /run/archiso` vacio no alcanza", () => {
  const spoof = fake({ paths: ["/run/archiso", "/sys/firmware/efi"], isMountpoint: () => false, cmdline: () => "archisobasedir=arch" })
  assert.equal(isArchisoLive(spoof), false)
  assert.equal(failure(checkAllGates(spoof, "/dev/vda"))?.gate, 1)
  // con el directorio pero sin archisobasedir= en el cmdline tampoco, aunque haya montajes y copytoram
  const noParam = fake({ cmdline: () => "root=/dev/sda1 copytoram", paths: ["/run/archiso", "/run/archiso/copytoram"] })
  assert.equal(isArchisoLive(noParam), false)
})

test("puerta 1: acepta airootfs/bootmnt montados, o copytoram (marcador o parametro)", () => {
  const cmd = () => "archisobasedir=arch"
  assert.equal(isArchisoLive(fake({ cmdline: cmd, paths: [], isMountpoint: (p) => p === "/run/archiso/airootfs" })), true)
  assert.equal(isArchisoLive(fake({ cmdline: cmd, paths: [], isMountpoint: (p) => p === "/run/archiso/bootmnt" })), true)
  assert.equal(isArchisoLive(fake({ cmdline: cmd, paths: ["/run/archiso", "/run/archiso/copytoram"], isMountpoint: () => false })), true)
  assert.equal(isArchisoLive(fake({ cmdline: () => "archisobasedir=arch copytoram=y", paths: ["/run/archiso"], isMountpoint: () => false })), true)
  // el parametro copytoram sin el directorio /run/archiso: no
  assert.equal(isArchisoLive(fake({ cmdline: () => "archisobasedir=arch copytoram", paths: [], isMountpoint: () => false })), false)
})

test("el disco se canoniza con realpath: /dev/live -> /dev/vdb se trata como /dev/vdb", () => {
  const realpath = (p: string) => (p === "/dev/live" ? "/dev/vdb" : p)
  assert.equal(resolveDisk(fake({ realpath }), "/dev/live"), "/dev/vdb")
  // el alias no esquiva la puerta del ISO: /dev/vdb es el ISO (iso9660)
  const iso = fake({ realpath, fstypes: (d) => (d === "/dev/vdb" ? ["iso9660"] : []) })
  assert.equal(failure(checkAllGates(iso, "/dev/live"))?.gate, 4)
  // ni la puerta 5: el path exacto que se exige es el canonico
  const sda = fake({ realpath: (p) => (p === "/dev/disk/by-id/x" ? "/dev/sda" : p) })
  const need = failure(checkAllGates(sda, "/dev/disk/by-id/x"))
  assert.equal(need?.gate, 5)
  assert.match(need!.reason, new RegExp(`${WIPE_ENV}=/dev/sda`))
  // sin symlink, igual
  assert.equal(resolveDisk(fake(), "/dev/vda"), "/dev/vda")
})
