// Generacion pura del plan de instalacion: (estado) -> lista de {phase, description, command}.
// IMPORTANTE: son solo textos. Nada de este modulo ejecuta comandos (eso es src/real/execute.ts).
import { CPU_UNSUPPORTED_MESSAGE, effectiveRepos, usesOfficialFallback } from "./flavors.ts"
import { ucodePackage } from "./detect.ts"
import { currentFlavor, finalPackages } from "./packages.ts"
import type { InstallState } from "./state.ts"

export type Phase = "storage" | "repos" | "pacstrap" | "chroot" | "shell" | "close"

export const PHASES: Phase[] = ["storage", "repos", "pacstrap", "chroot", "shell", "close"]

export const PHASE_LABELS: Record<Phase, string> = {
  storage: "Particionado, formato y montaje",
  repos: "Configurar repos en el live",
  pacstrap: "Instalar base (pacstrap)",
  chroot: "Configurar el sistema (chroot)",
  shell: "Shell en el chroot",
  close: "Cierre",
}

export interface PlanStep {
  phase: Phase
  description: string
  /** Texto del comando, SIN secretos: nunca contiene la contraseña. */
  command: string
  /** El paso necesita la contraseña por stdin (el ejecutor la inyecta; nunca va en `command`). */
  stdinSecret?: "password"
  /** Lo que se escribe por stdin; `{password}` se reemplaza por la contraseña. Default: "{password}". */
  stdinTemplate?: string
}

export const PASSWORD_PLACEHOLDER = "<contraseña>"

/** Texto exacto para el stdin del paso, o undefined si no usa secretos. Solo lo llama el ejecutor. */
export function stdinFor(step: PlanStep, password: string): string | undefined {
  if (!step.stdinSecret) return undefined
  return (step.stdinTemplate ?? "{password}").replace("{password}", () => password)
}

/** Comando para mostrar (resumen, simulacion): con stdin secreto se muestra con el marcador <contraseña>. */
export function displayCommand(step: PlanStep): string {
  if (!step.stdinSecret) return step.command
  const shown = (step.stdinTemplate ?? "{password}").replace("{password}", PASSWORD_PLACEHOLDER).replace(/\n$/, "")
  return `printf %s ${sh(shown)} | ${step.command}`
}

export const REPOS_DROPIN = "/etc/pacman.d/oarpy-repos.conf"

/** Cita un valor para el shell (comillas simples). */
export function sh(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

export function partitionPath(disk: string, n: number): string {
  return /\d$/.test(disk) ? `${disk}p${n}` : `${disk}${n}`
}

/**
 * Resuelve el archivo actual de un paquete versionado desde el listado del mirror y lo instala.
 * Solo construye el texto; nada se ejecuta aqui.
 */
export function bootstrapCommand(mirrorDir: string, pkg: string): string {
  const dir = mirrorDir.endsWith("/") ? mirrorDir : `${mirrorDir}/`
  const re = `${pkg}-[0-9][^"<> /]*-(any|x86_64)\\.pkg\\.tar\\.zst`
  // Con pipefail, un grep sin coincidencias hace fallar la asignacion: se corta con un mensaje claro.
  const fail = sh(`No se encontró ${pkg} en ${dir}`)
  return `file=$(curl -fsS ${dir} | grep -oE ${sh(re)} | sort -uV | tail -1) || { echo ${fail} >&2; exit 1; }; pacman -U --noconfirm ${dir}$file`
}

export const PACMAN_CONF = "/etc/pacman.conf"
export const PACMAN_CONF_BASE = "/etc/pacman.conf.oarpy-base"

const die = (message: string) => `{ echo ${sh(message)} >&2; exit 1; }`

/** Falla si pacman.conf no incluye el drop-in de repos (la edicion no se aplico). */
export function assertIncludeCommand(conf = PACMAN_CONF): string {
  return `grep -q ${sh(`^Include = ${REPOS_DROPIN}$`)} ${conf} || ${die(`ERROR: ${conf} no incluye ${REPOS_DROPIN}: la edicion de pacman.conf no se aplicó.`)}`
}

/** Falla si pacman.conf no tiene `Architecture = <arch>` (descomentada). */
export function assertArchitectureCommand(arch: string, conf = PACMAN_CONF): string {
  return `grep -q ${sh(`^Architecture = ${arch}`)} ${conf} || ${die(`ERROR: ${conf} no tiene "Architecture = ${arch}": la edicion no se aplicó.`)}`
}

/**
 * Falla si `pacman-conf --repo-list` no contiene `expected` como subsecuencia en ese orden
 * (los repos del flavor y su posicion respecto de core/extra). Sin pacman: solo awk.
 */
export function assertRepoOrderCommand(expected: string[]): string {
  const want = expected.join(" ")
  const message = `ERROR: pacman.conf no tiene los repos esperados en este orden: ${want}. Orden real:`
  return (
    `list=$(pacman-conf --repo-list) || ${die("ERROR: pacman-conf --repo-list falló: pacman.conf es inválido.")}; ` +
    `printf '%s\\n' "$list" | awk -v want=${sh(want)} 'BEGIN{n=split(want,w," ");i=1} i<=n&&$0==w[i]{i++} END{exit !(i>n)}' ` +
    `|| { echo ${sh(message)} $(printf '%s' "$list" | tr '\\n' ' ') >&2; exit 1; }`
  )
}

export function repoBlock(repo: { name: string; include?: string; server?: string; sigLevel?: string }): string[] {
  const lines = [`[${repo.name}]`]
  if (repo.sigLevel) lines.push(`SigLevel = ${repo.sigLevel}`)
  lines.push(repo.include ? `Include = ${repo.include}` : `Server = ${repo.server}`)
  return lines
}

export function generatePlan(state: InstallState): PlanStep[] {
  return [
    ...storageSteps(state),
    ...repoSteps(state),
    ...pacstrapSteps(state),
    ...chrootSteps(state),
    ...shellSteps(),
    ...closeSteps(state),
  ]
}

function storageSteps(state: InstallState): PlanStep[] {
  const step = (description: string, command: string): PlanStep => ({ phase: "storage", description, command })
  // Rerun idempotente: un intento anterior pudo dejar /mnt montado o cryptroot abierto.
  const steps: PlanStep[] = [
    step("Limpiar restos de un intento anterior (/mnt y cryptroot)", "umount -R /mnt 2>/dev/null || true; cryptsetup close cryptroot 2>/dev/null || true"),
  ]
  const wipe = state.partitionMode === "wipe"
  const esp = wipe ? partitionPath(state.disk, 1) : "<particion-ESP>"
  const rootPart = wipe ? partitionPath(state.disk, 2) : "<particion-raiz>"
  if (wipe) {
    steps.push(
      step(`Borrar la tabla de particiones de ${state.disk}`, `wipefs -af ${state.disk} && sgdisk --zap-all ${state.disk}`),
      step("Crear la particion ESP de 1 GiB", `sgdisk -n1:0:+1G -t1:ef00 -c1:ESP ${state.disk}`),
      step(
        state.luks ? "Crear la particion raiz (tipo LUKS)" : "Crear la particion raiz con el resto del disco",
        `sgdisk -n2:0:0 -t2:${state.luks ? "8309" : "8300"} -c2:root ${state.disk}`,
      ),
      step("Releer la tabla de particiones y esperar a udev", `partprobe ${state.disk} && udevadm settle`),
    )
  } else {
    steps.push(
      step(`Particionado manual de ${state.disk || "<disco>"}`, `cfdisk ${state.disk || "<disco>"}`),
    )
  }
  let rootDevice = rootPart
  if (state.luks) {
    rootDevice = "/dev/mapper/cryptroot"
    // La frase de paso es la contraseña del usuario, por stdin y SIN salto de linea (con --key-file=-
    // cryptsetup lee hasta EOF): asi coincide con lo que se tipea al arrancar.
    steps.push(
      {
        ...step(
          "Cifrar la raiz con LUKS2 (frase de paso = contraseña, por stdin)",
          `cryptsetup luksFormat --type luks2 --batch-mode --key-file=- ${rootPart}`,
        ),
        stdinSecret: "password",
      },
      {
        ...step("Abrir el volumen cifrado", `cryptsetup open --key-file=- ${rootPart} cryptroot`),
        stdinSecret: "password",
      },
    )
  }
  steps.push(
    step("Formatear la ESP en FAT32", `mkfs.fat -F32 ${esp}`),
    step("Formatear la raiz en ext4", `mkfs.ext4 -F ${rootDevice}`),
    step("Montar la raiz en /mnt", `mount ${rootDevice} /mnt`),
    step("Montar la ESP en /mnt/boot", `mount --mkdir -o umask=0077 ${esp} /mnt/boot`),
  )
  return steps
}

function repoSteps(state: InstallState): PlanStep[] {
  const flavor = currentFlavor(state)
  const step = (description: string, command: string): PlanStep => ({ phase: "repos", description, command })
  const repos = effectiveRepos(flavor, state.cpuLevel)
  const steps: PlanStep[] = [
    // reflector puede tardar o fallar sin red estable: si falla se queda con la mirrorlist del live.
    step(
      "Regenerar la mirrorlist oficial de Arch (si falla, queda la del live)",
      "systemctl stop reflector.service 2>/dev/null || true; " +
        "reflector --latest 20 --protocol https --sort rate --download-timeout 10 --save /etc/pacman.d/mirrorlist.oarpy " +
        "&& install -m 644 /etc/pacman.d/mirrorlist.oarpy /etc/pacman.d/mirrorlist " +
        "|| echo 'aviso: reflector falló, se mantiene la mirrorlist del live' >&2",
    ),
    // Para TODO flavor y antes de importar keys o instalar nada: el keyring del ISO puede estar vencido.
    step("Actualizar archlinux-keyring en el live (el del ISO puede estar vencido)", "pacman -Sy --noconfirm archlinux-keyring"),
    step("Iniciar el keyring del live y cargar las keys de Arch", "pacman-key --init && pacman-key --populate archlinux"),
  ]
  if (usesOfficialFallback(flavor)) {
    steps.push(
      step(
        `${flavor.name}: sin repos propios, se usan solo los oficiales`,
        `pacman -Sy --noconfirm --needed ${flavor.keyring.packages.join(" ") || "archlinux-keyring"}`,
      ),
    )
  } else {
    for (const key of flavor.keyring.keys) {
      steps.push(
        step(
          `Importar y firmar la key ${key.id}`,
          `pacman-key --recv-keys ${key.id}${key.keyserver ? ` --keyserver ${key.keyserver}` : ""} && pacman-key --lsign-key ${key.id}`,
        ),
      )
    }
    const bootstrapPackages = flavor.bootstrap?.packages ?? []
    if (bootstrapPackages.length > 0) {
      // El `pacman -U` de un paquete del flavor (p. ej. cachyos-keyring/pacman) puede pisar /etc/pacman.conf:
      // se guarda el original (solo la primera vez: un rerun no debe guardar un conf ya editado) y se restaura.
      steps.push(
        step(
          "Guardar una copia de pacman.conf antes del bootstrap",
          `[ -f ${PACMAN_CONF_BASE} ] || cp -p ${PACMAN_CONF} ${PACMAN_CONF_BASE}`,
        ),
      )
    }
    for (const pkg of bootstrapPackages) {
      steps.push(step(`Instalar ${pkg} (version actual del listado) en el live`, bootstrapCommand(flavor.bootstrap!.mirrorDir, pkg)))
    }
    if (bootstrapPackages.length > 0) {
      steps.push(
        step(
          "Restaurar el pacman.conf original (el bootstrap pudo reemplazarlo)",
          `cp -f ${PACMAN_CONF_BASE} ${PACMAN_CONF} && rm -f ${PACMAN_CONF}.pacnew`,
        ),
      )
    }
    if (flavor.mirrorlist.url) {
      const file = flavor.mirrorlist.file ?? `/etc/pacman.d/${flavor.id}-mirrorlist`
      steps.push(step("Descargar la mirrorlist del flavor", `curl -fsSL ${sh(flavor.mirrorlist.url)} -o ${file}`))
    }
    const override = flavor.archMirrorOverride
    if (override?.enabled) {
      steps.push(
        step(
          "Reemplazar la mirrorlist de Arch por la del flavor",
          `printf '%s\\n' ${sh(`Server = ${override.stable}`)} > /etc/pacman.d/mirrorlist`,
        ),
      )
    }
    if (repos.length === 0 && flavor.cpuLevels) {
      steps.push(
        step(
          "BLOQUEADO: tu nivel de CPU no tiene repos en este flavor",
          `echo ${sh(CPU_UNSUPPORTED_MESSAGE)} >&2 && exit 1`,
        ),
      )
    }
    if (repos.length > 0) {
      const lines = repos.flatMap((repo, i) => (i === 0 ? repoBlock(repo) : ["", ...repoBlock(repo)]))
      steps.push(
        step(
          `Escribir los repos de ${flavor.name} (${repos.map((r) => r.name).join(", ")})`,
          `printf '%s\\n' ${lines.map(sh).join(" ")} > ${REPOS_DROPIN}`,
        ),
        flavor.placement === "before-core"
          ? step(
              "Incluirlos en pacman.conf antes de [core]",
              `sed -i '/^\\[core\\]/i Include = ${REPOS_DROPIN}' /etc/pacman.conf`,
            )
          : step(
              "Incluirlos al final de pacman.conf (despues de core/extra/multilib)",
              `printf '\\nInclude = %s\\n' ${REPOS_DROPIN} >> /etc/pacman.conf`,
            ),
        step("Verificar que pacman.conf incluye los repos", assertIncludeCommand()),
      )
      if (flavor.architecture) {
        steps.push(
          step(
            `Ajustar Architecture = ${flavor.architecture}`,
            `sed -i 's/^#\\?Architecture = .*/Architecture = ${flavor.architecture}/' /etc/pacman.conf`,
          ),
          step(`Verificar Architecture = ${flavor.architecture}`, assertArchitectureCommand(flavor.architecture)),
        )
      }
      const expected = flavor.placement === "before-core" ? [...repos.map((r) => r.name), "core"] : ["core", "extra", ...repos.map((r) => r.name)]
      steps.push(step("Verificar que los repos quedaron en el orden esperado", assertRepoOrderCommand(expected)))
    }
  }
  const synced = !usesOfficialFallback(flavor)
  steps.push(step("Sincronizar las bases de datos con los repos nuevos", synced ? "pacman -Syy" : "pacman -Sy"))
  if (synced && !flavor.bootstrap && flavor.keyring.packages.length > 0) {
    steps.push(
      step(
        `Instalar ${flavor.keyring.packages.join(", ")} desde el repo ya agregado`,
        `pacman -S --noconfirm --needed ${flavor.keyring.packages.join(" ")}`,
      ),
    )
  }
  steps.push(
    step(
      "Llevar el keyring (con las keys ya firmadas) al sistema destino",
      // pacstrap sin -K usa /mnt/etc/pacman.d/gnupg: se copia el del live (con las keys del flavor
      // ya importadas y firmadas). Antes se cierran gpg-agent/dirmngr para no copiar sockets.
      "gpgconf --homedir /etc/pacman.d/gnupg --kill all 2>/dev/null || true; " +
        "mkdir -p /mnt/etc/pacman.d && cp -a /etc/pacman.d/gnupg /mnt/etc/pacman.d/gnupg && rm -f /mnt/etc/pacman.d/gnupg/S.*",
    ),
  )
  return steps
}

function pacstrapSteps(state: InstallState): PlanStep[] {
  const flavor = currentFlavor(state)
  const packages = finalPackages(state)
  return [
    {
      phase: "pacstrap",
      description: `Instalar la base minima con el kernel ${flavor.kernel.package}`,
      command: `pacstrap -C /etc/pacman.conf /mnt ${packages.join(" ")}`,
    },
  ]
}

function chrootSteps(state: InstallState): PlanStep[] {
  const flavor = currentFlavor(state)
  const step = (description: string, command: string): PlanStep => ({ phase: "chroot", description, command })
  const chroot = (cmd: string) => `arch-chroot /mnt ${cmd}`
  const wipe = state.partitionMode === "wipe"
  const rootPart = wipe ? partitionPath(state.disk, 2) : "<particion-raiz>"
  const rootDevice = state.luks ? "/dev/mapper/cryptroot" : rootPart
  const user = sh(state.username)
  const steps: PlanStep[] = []
  // pacstrap -C usa el pacman.conf del live pero NO lo copia: sin esto el sistema instalado no
  // tendria los repos del flavor (ni su mirrorlist). Va primero, justo despues de pacstrap.
  if (!usesOfficialFallback(flavor)) {
    steps.push(
      step(
        "Copiar pacman.conf, repos y mirrorlists del flavor al sistema",
        `cp /etc/pacman.conf /mnt/etc/pacman.conf && cp /etc/pacman.d/*mirrorlist ${REPOS_DROPIN} /mnt/etc/pacman.d/`,
      ),
    )
  }
  steps.push(
    // Sin argumentos pacman-key puebla TODOS los keyrings instalados (archlinux + el del flavor).
    step("Poblar los keyrings instalados (flavor incluido) en el sistema nuevo", chroot("pacman-key --populate")),
    step("Generar fstab", "genfstab -U /mnt >> /mnt/etc/fstab"),
  )
  steps.push(
    step(
      "Zona horaria",
      `[ -e /mnt/usr/share/zoneinfo/${state.timezone} ] && ${chroot(`ln -sf /usr/share/zoneinfo/${state.timezone} /etc/localtime`)} && (${chroot("hwclock --systohc")} || echo 'aviso: sin reloj de hardware, se omite hwclock' >&2)`,
    ),
    step(
      "Generar el locale",
      `sed -i 's/^#${state.locale} /${state.locale} /' /mnt/etc/locale.gen && grep -q '^${state.locale} ' /mnt/etc/locale.gen && ${chroot("locale-gen")}`,
    ),
    step("Idioma y teclado de la consola", `echo LANG=${state.locale} > /mnt/etc/locale.conf && echo KEYMAP=${state.keymap} > /mnt/etc/vconsole.conf`),
    step("Nombre del equipo", `echo ${sh(state.hostname)} > /mnt/etc/hostname`),
  )
  if (state.luks) {
    steps.push(
      step(
        "Agregar el hook encrypt al initramfs",
        "sed -i 's/^HOOKS=.*/HOOKS=(base udev autodetect modconf kms keyboard keymap consolefont block encrypt filesystems fsck)/' /mnt/etc/mkinitcpio.conf",
      ),
    )
  }
  steps.push(
    step("Regenerar los initramfs", chroot("mkinitcpio -P")),
    step("Crear el usuario con sudo", chroot(`useradd -m -G wheel -s /bin/bash ${user}`)),
    {
      ...step("Poner la contraseña (por stdin, nunca en el plan)", chroot("chpasswd")),
      stdinSecret: "password",
      stdinTemplate: `${state.username}:{password}\n`,
    },
    step("Habilitar sudo para el grupo wheel", "echo '%wheel ALL=(ALL:ALL) ALL' > /mnt/etc/sudoers.d/10-wheel && chmod 440 /mnt/etc/sudoers.d/10-wheel"),
    step("Bloquear la cuenta root", chroot("passwd -l root")),
    step("Habilitar NetworkManager", chroot("systemctl enable NetworkManager")),
  )
  const kernelImage = `vmlinuz-${flavor.kernel.package}`
  const initramfs = `initramfs-${flavor.kernel.package}.img`
  const params = state.kernelParams.join(" ")
  const cmdline = [
    state.luks
      ? `cryptdevice=UUID=$(blkid -s UUID -o value ${rootPart}):cryptroot root=/dev/mapper/cryptroot rw`
      : `root=UUID=$(blkid -s UUID -o value ${rootDevice}) rw`,
    ...(params ? [params] : []),
  ].join(" ")
  if (state.bootloader === "systemd-boot") {
    // El microcode solo se carga si su paquete se instala (mismo criterio que requiredPackages).
    const ucodePkg = ucodePackage(state.cpuVendor)
    const ucode = ucodePkg && finalPackages(state).includes(ucodePkg) ? ucodePkg : ""
    const entry = [
      "title Arch (oarpy)",
      `linux /${kernelImage}`,
      ...(ucode ? [`initrd /${ucode}.img`] : []),
      `initrd /${initramfs}`,
      `options ${cmdline}`,
    ]
    steps.push(
      step("Instalar systemd-boot", chroot("bootctl install")),
      step(
        "Crear la entrada de arranque",
        `mkdir -p /mnt/boot/loader/entries && printf '%s\\n' ${entry.map((l) => `"${l}"`).join(" ")} > /mnt/boot/loader/entries/oarpy.conf && echo 'default oarpy.conf' > /mnt/boot/loader/loader.conf`,
      ),
    )
  } else {
    if (state.luks) {
      steps.push(
        step(
          "Pasar el cryptdevice a GRUB",
          `sed -i "s|^GRUB_CMDLINE_LINUX=.*|GRUB_CMDLINE_LINUX=\\"${cmdline}\\"|" /mnt/etc/default/grub`,
        ),
      )
    } else if (params) {
      steps.push(
        step(
          "Pasar los parametros del kernel a GRUB",
          `sed -i "s|^GRUB_CMDLINE_LINUX=.*|GRUB_CMDLINE_LINUX=\\"${params}\\"|" /mnt/etc/default/grub`,
        ),
      )
    }
    steps.push(
      step(
        "Instalar GRUB (UEFI), con entrada NVRAM y ademas en la ruta de respaldo (--removable)",
        // La NVRAM puede no persistir (VM): la copia en EFI/BOOT/BOOTX64.EFI garantiza el arranque.
        `${chroot("grub-install --target=x86_64-efi --efi-directory=/boot --bootloader-id=GRUB")} || echo 'aviso: no se pudo escribir la entrada NVRAM, queda la ruta de respaldo' >&2; ` +
          chroot("grub-install --target=x86_64-efi --efi-directory=/boot --removable"),
      ),
      step("Generar grub.cfg", chroot("grub-mkconfig -o /boot/grub/grub.cfg")),
    )
  }
  return steps
}

/** Shell interactiva en el sistema nuevo (el ultimo paso que toca /mnt) y cierre. */
export const CHROOT_SHELL_COMMAND = "arch-chroot /mnt"

function shellSteps(): PlanStep[] {
  return [
    {
      phase: "shell",
      description:
        "Abre una shell root interactiva en el sistema nuevo para que instales tu repo de UI a mano; al salir (exit) sigue el cierre",
      command: CHROOT_SHELL_COMMAND,
    },
  ]
}

function closeSteps(state: InstallState): PlanStep[] {
  const step = (description: string, command: string): PlanStep => ({ phase: "close", description, command })
  return [
    step("Desmontar todo (recien despues de salir de la shell)", "umount -R /mnt"),
    ...(state.luks ? [step("Cerrar el volumen cifrado", "cryptsetup close cryptroot")] : []),
    step("Reiniciar (se ofrece al terminar)", "reboot"),
  ]
}
