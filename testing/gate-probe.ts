// Probe falso de las puertas de seguridad: por defecto, un ISO live valido con un disco virtio /dev/vda.
import type { GateProbe } from "../src/real/gates.ts"

export type FakeProbePatch = Partial<GateProbe> & { paths?: string[]; types?: Record<string, string> }

export function fakeProbe(patch: FakeProbePatch = {}): GateProbe {
  const paths = new Set(patch.paths ?? ["/run/archiso", "/run/archiso/airootfs", "/sys/firmware/efi"])
  const types = patch.types ?? { "/dev/vda": "disk", "/dev/vda1": "part", "/dev/sr0": "rom", "/dev/sda": "disk", "/dev/vdb": "disk" }
  return {
    exists: patch.exists ?? ((p) => paths.has(p)),
    uid: patch.uid ?? (() => 0),
    blockType: patch.blockType ?? ((p) => types[p] ?? null),
    bootDisk: patch.bootDisk ?? (() => "/dev/sr0"),
    env: patch.env ?? (() => undefined),
    cmdline: patch.cmdline ?? (() => "BOOT_IMAGE=/arch/boot/x86_64/vmlinuz-linux archisobasedir=arch archisosearchuuid=2026-01-01-00-00-00-00 copytoram"),
    isMountpoint: patch.isMountpoint ?? ((p) => paths.has(p) && p.startsWith("/run/archiso/")),
    realpath: patch.realpath ?? ((p) => p),
    isoDisk: patch.isoDisk ?? (() => "/dev/sr0"),
    mountpoints: patch.mountpoints ?? (() => []),
    fstypes: patch.fstypes ?? (() => ["", "vfat", "ext4"]),
    names: patch.names ?? ((d) => [d, `${d}1`, `${d}2`]),
    swaps: patch.swaps ?? (() => []),
  }
}
