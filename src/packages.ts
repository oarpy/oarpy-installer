import { ucodePackage } from "./detect.ts"
import { findFlavor, type Flavor, usesOfficialFallback } from "./flavors.ts"
import type { InstallState } from "./state.ts"

export interface PackageItem {
  value: string
  label: string
  required: boolean
}

export const OPTIONAL_PACKAGES: { value: string; label: string }[] = [
  { value: "base-devel", label: "base-devel (para compilar la UI)" },
  { value: "linux-headers", label: "headers del kernel (DKMS)" },
  { value: "vim", label: "vim" },
  { value: "neovim", label: "neovim" },
  { value: "openssh", label: "openssh" },
  { value: "htop", label: "htop" },
  { value: "man-db", label: "man-db y man-pages" },
  { value: "reflector", label: "reflector" },
]

export function currentFlavor(state: InstallState): Flavor {
  return findFlavor(state.flavors, state.flavorId)
}

/** Paquetes obligatorios para un TTY que arranque y pueda clonar tu repo de UI a mano (git). */
export function requiredPackages(state: InstallState): string[] {
  const flavor = currentFlavor(state)
  const list = [
    "base",
    flavor.kernel.package,
    "linux-firmware",
    "networkmanager",
    "sudo",
    "git",
    "nano",
  ]
  const ucode = ucodePackage(state.cpuVendor)
  if (ucode) list.push(ucode)
  if (state.bootloader === "grub") list.push("grub", "efibootmgr")
  if (state.luks) list.push("cryptsetup")
  list.push(...flavor.extraPackages)
  // El sistema instalado necesita el keyring del flavor para poder actualizarse (omarchy-keyring
  // no esta en extraPackages). Arch oficial ya lo trae como dependencia de pacman.
  if (!usesOfficialFallback(flavor)) list.push(...flavor.keyring.packages)
  return unique(list)
}

/** El paquete de headers depende del flavor: "linux-headers" se traduce al del kernel elegido. */
export function resolveOptional(state: InstallState, value: string): string {
  return value === "linux-headers" ? currentFlavor(state).kernel.headers : value
}

export function selectedOptional(state: InstallState): string[] {
  const known = new Set(OPTIONAL_PACKAGES.map((p) => p.value))
  return state.optionalPackages.filter((p) => known.has(p))
}

export function packageItems(state: InstallState): PackageItem[] {
  const required = requiredPackages(state).map((value) => ({
    value,
    label: `${value}  (obligatorio)`,
    required: true,
  }))
  const optional = OPTIONAL_PACKAGES.map((p) => ({ ...p, required: false }))
  return [...required, ...optional]
}

/** Lista final para pacstrap: obligatorios + opcionales elegidos, sin repetidos. */
export function finalPackages(state: InstallState): string[] {
  return unique([
    ...requiredPackages(state),
    ...selectedOptional(state).map((p) => resolveOptional(state, p)),
    ...state.extraPackages,
  ])
}

function unique(list: string[]): string[] {
  return [...new Set(list)]
}
