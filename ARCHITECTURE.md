# oarpy-installer: arquitectura

Instalador de Arch Linux al estilo Calamares, pensado para correr desde un ISO live.
Este repositorio es un **prototipo en modo dry-run por defecto**: la TUI recorre todo el flujo y genera
el plan de comandos, pero **nunca ejecuta nada** (ni particionado, ni `mkfs`, ni `pacstrap`,
ni `pacman`, ni `arch-chroot`) y no escribe fuera de la carpeta del proyecto. Lo único que
lee del sistema es `lsblk` y `/proc/cpuinfo`. La ejecución real existe solo detrás de `--real`
y únicamente dentro de una VM descartable (sección 12).

```
npm install
npm run dev     # TUI (necesita una terminal real)
npm test        # node --test
```

## 1. Fases del producto

1. **Preguntas estilo Calamares**: idioma, teclado, zona horaria, disco (modo de
   particionado, LUKS, bootloader), usuario/contraseña/hostname.
2. **Elegir el "Arch flavor"**: CachyOS, Omarchy, Arch oficial u Otra. Cada flavor trae sus
   repos de pacman; si no tiene, se cae a los repos oficiales de Arch.
3. **Configurar los repos del flavor** (keyring, mirrorlist, entradas de `pacman.conf`)
   *antes* de instalar paquetes, para que `pacstrap` los use.
4. **Instalar una base mínima** que arranca a un TTY sin entorno gráfico.
5. **Abrir una shell en el sistema nuevo** (`arch-chroot /mnt`) para que el usuario instale
   su repo de UI a mano; al salir, desmontar y ofrecer reiniciar.

## 2. Orden de pantallas vs. orden de ejecución

Las pantallas siguen el orden natural para el usuario (primero lo que conoce, después la
distro y sus detalles). La ejecución sigue el orden que exige el sistema:

| Pantallas | Ejecución (`src/plan.ts`) |
| --- | --- |
| Idioma y teclado, Zona horaria | (se aplican dentro del chroot) |
| Disco | 1. particionar, formatear y montar en `/mnt` |
| Usuario | |
| Flavor, Repositorios | 2. configurar repos **en el live** |
| Paquetes base | 3. `pacstrap` |
| | 4. fstab, locale, hostname, usuario y bootloader en chroot |
| Resumen, Instalación | 5. shell en el chroot (`arch-chroot /mnt`) |
| Listo | 6. cierre: `umount -R /mnt`, `cryptsetup close` (LUKS), reiniciar |

Por qué no coinciden:

- **Los repos deben existir antes de `pacstrap`.** `pacstrap` usa el `pacman.conf` y el
  keyring del *live*, no los del destino. Si el flavor no se configura antes, el kernel
  `linux-cachyos` no se encuentra o falla la verificación de firmas.
- **El flavor se pregunta después de los datos del usuario** porque es la decisión menos
  universal, pero su efecto (repos, kernel, paquetes) se necesita antes que casi todo lo demás.
- **El particionado va primero en ejecución** porque `/mnt` tiene que estar montado para que
  `pacstrap` escriba ahí; las preguntas de disco solo *recogen* datos, nada se toca hasta
  después del Resumen.

La confirmación llega en el **Resumen**, que muestra todo el plan como texto. La pantalla
**Instalación** solo simula el avance.

## 3. Perfiles de flavor (`flavors/*.json`)

Un archivo JSON por flavor. `src/flavors.ts` los carga y valida al arrancar; un perfil roto
falla con un error que nombra el archivo.

```jsonc
{
  "id": "cachyos",                    // a-z, 0-9 y guion; coincide con el nombre del archivo
  "name": "CachyOS",
  "description": "...",
  "placement": "before-core",         // o "end": antes de [core] / al final de pacman.conf (obligatorio)
  "repos": [                          // en orden; la ubicacion la fija "placement"
    { "name": "cachyos-v3", "include": "/etc/pacman.d/cachyos-v3-mirrorlist" },
    { "name": "omarchy", "server": "https://...", "sigLevel": "Optional TrustAll" }
  ],
  "cpuLevels": { "v3": ["cachyos-v3", "..."] },   // opcional: nivel de CPU -> repos
  "architecture": "auto",                         // opcional: valor de Architecture en pacman.conf
  "keyring": {
    "packages": ["cachyos-keyring"],
    "keys": [{ "id": "F3B6...", "keyserver": "keyserver.ubuntu.com" }],
  },
  "bootstrap": {                      // opcional: paquetes versionados para `pacman -U`
    "mirrorDir": "https://mirror.cachyos.org/repo/x86_64/cachyos/",
    "packages": ["cachyos-keyring", "cachyos-mirrorlist"]   // el archivo real se resuelve del listado
  },
  // opcionales, solo Omarchy: "channels": {stable, edge} (dato) y
  // "archMirrorOverride": {enabled: false, stable, edge} (la mirrorlist de Arch del flavor; apagado)
  "mirrorlist": { "packages": ["cachyos-mirrorlist"], "url": "...", "file": "..." },
  "kernel": { "package": "linux-cachyos", "headers": "linux-cachyos-headers" },
  "extraPackages": ["cachyos-keyring"],           // se instalan en el destino
  "notes": ["Verificado 2026-12-10: ...", "No confirmado: ..."]
}
```

- Cada repo lleva exactamente uno de `include` (mirrorlist) o `server` (URL directa).
- **Arch es el perfil por defecto y el respaldo**: `repos: []`. Un flavor sin repos, o un id
  desconocido, termina en Arch. `placement` decide dónde van los repos del flavor: `before-core`
  (CachyOS, con prioridad sobre Arch) o `end` (Omarchy, EndeavourOS: solo aportan lo que Arch no tiene).
- **Agregar una "Otra" distro = agregar un JSON** en `flavors/`. No hay que tocar código; el
  ejemplo es `endeavouros.json`.
- Todo dato va en `notes` como `Verificado 2026-12-10: <fuente>` o `No confirmado: ...` (se muestra en la pantalla Repositorios).

## 4. CachyOS: nivel de CPU

CachyOS publica repos compilados para distintos niveles de microarquitectura. **Elegir un
nivel que la CPU no soporta deja un sistema que no arranca** (instrucciones ilegales en el
kernel o en `glibc`), así que es la decisión de mayor riesgo del flujo.

`src/detect.ts` lee `/proc/cpuinfo` (solo lectura) y calcula el nivel de forma acumulativa:

| Nivel | Requisito (flags de cpuinfo) | Repos |
| --- | --- | --- |
| v1 / v2 | base / `cx16 lahf_lm popcnt sse4_1 sse4_2 ssse3` | ninguno: CachyOS no soporta CPUs por debajo de v3 y el paso Repositorios se bloquea |
| v3 | v2 + `avx avx2 bmi1 bmi2 f16c fma abm movbe xsave` | `cachyos-v3`, `cachyos-core-v3`, `cachyos-extra-v3`, `cachyos` |
| v4 | v3 + `avx512f avx512bw avx512cd avx512dq avx512vl` | `cachyos-v4`, `cachyos-core-v4`, `cachyos-extra-v4`, `cachyos` |
| znver4 | v4 + `avx512_bf16`, vendor AMD, familia 25 o 26 | `cachyos-znver4`, `cachyos-core-znver4`, `cachyos-extra-znver4`, `cachyos` |

Reglas de seguridad:

- El valor por defecto es el nivel **detectado**. Si `/proc/cpuinfo` no se puede leer, se
  asume `v1` (el más seguro).
- El usuario puede elegir otro nivel, pero uno **mayor al detectado se rechaza**
  (`levelSupported`) y bloquea el avance de la pantalla Repositorios.
- El script oficial pone `Architecture = auto` para todos los niveles; el perfil lo declara
  (`"architecture": "auto"`) y el plan lo escribe en `pacman.conf`.
- **Detección**: el script oficial de CachyOS (`cachyos-repo.sh`) mide el nivel con
  `/lib/ld-linux-x86-64.so.2 --help` (líneas `(supported, searched)`) y el znver con
  `gcc -march=native` (`znver4|znver5`, o sea Zen 4 y Zen 5, y además exige v4). Aquí se
  sigue leyendo `/proc/cpuinfo` (solo lectura, sin spawn); AMD familia 25 y 26 (Zen 4 y Zen 5)
  con `avx512_bf16` se mapean a `znver4`.
- Se detecta el fabricante para elegir `amd-ucode` o `intel-ucode`.

## 5. Keyring y mirrorlist

Los repos de terceros están firmados con claves que ni el live ni el destino conocen, y
suelen usar su propia mirrorlist. Para cada flavor, en el live y antes de `pacstrap`:

1. `pacman-key --init && --populate archlinux` y `reflector` para la mirrorlist oficial.
2. Importar y firmar localmente las keys del flavor (`--recv-keys` + `--lsign-key`).
3. Instalar con `pacman -U` el keyring y las mirrorlists del flavor (**bootstrap**: el repo
   todavía no está configurado). Los archivos son versionados, así que no se fijan: el plan
   resuelve el nombre actual desde el listado de `bootstrap.mirrorDir`
   (`curl -fsS <dir>/ | grep -oE '<pkg>-[0-9]...' | sort -uV | tail -1`) y hace `pacman -U <dir>/<archivo>`.
4. Escribir los repos en `/etc/pacman.d/oarpy-repos.conf` e incluirlo en `pacman.conf` según
   `placement` (`before-core`: `sed` antes de `[core]`; `end`: se agrega al final); ajustar
   `Architecture` si el perfil lo pide; `pacman -Syy` (si el flavor no instala el keyring por
   bootstrap, como Omarchy, se instala de su repo justo después).
5. Copiar `/etc/pacman.d/gnupg` al destino **antes** de `pacstrap`, y llamar a `pacstrap`
   sin `-K`: así las keys ya firmadas valen también en `/mnt` y los paquetes `*-keyring`
   instalados dentro dejan el sistema consistente.
6. Ya en el chroot, copiar `pacman.conf`, el drop-in y las mirrorlists, para que el sistema
   instalado actualice contra los mismos repos.

## 6. Paquetes mínimos

Objetivo: un TTY que arranca, con red y lo necesario para clonar tu repo de UI a mano (`git`, y `base-devel` si se deja marcado). Los
obligatorios (calculados en `src/packages.ts`, no se pueden desmarcar):

`base`, kernel del flavor, `linux-firmware`, `networkmanager`, `sudo`, `git`, `nano`, el
microcódigo (`amd-ucode` / `intel-ucode`), `grub` + `efibootmgr` si se eligió GRUB (systemd-boot
viene con `systemd`), `cryptsetup` con LUKS, y los `extraPackages` del flavor.

Opcionales: `base-devel` y headers del kernel (marcados por defecto), `vim`, `neovim`,
`openssh`, `htop`, `man-db`, `reflector`.

## 7. Shell en el chroot (en lugar de un handoff automático)

La instalación no ejecuta ningún repo de UI. Al terminar el plan base, la pantalla **Listo**
explica el siguiente paso y, con Enter, el instalador deja la TUI y abre `arch-chroot /mnt`:
una shell root interactiva en el sistema nuevo. Ahí el usuario hace lo que quiera, por
ejemplo `su - <usuario>`, `git clone <tu-repo>`, `cd <repo> && ./install.sh`, y `exit` para volver.

Por qué así:

- **El usuario controla la instalación de la UI**: ve la salida, responde preguntas y
  reintenta si algo falla, sin que el instalador tenga que adivinar el punto de entrada, la
  URL o el modo de entrega.
- **Los montajes deben seguir en pie hasta que la shell termine.** Por eso el plan tiene dos
  fases finales: "Shell en el chroot" (`arch-chroot /mnt`) y, recién después, "Cierre"
  (`umount -R /mnt`, `cryptsetup close cryptroot` con LUKS y reinicio). Nada desmonta `/mnt`
  antes de la shell.
- **`arch-chroot` comparte la red del live** (monta `/etc/resolv.conf` y los pseudo-filesystems),
  así que `git clone` y `pacman` funcionan dentro sin configurar nada.

Limitaciones del chroot: no hay systemd corriendo ni sesión real, así que servicios, dbus o
`systemctl --user` pueden fallar; habilitar unidades con `systemctl enable` sí funciona.

En este prototipo **Enter en Listo no lanza nada**: `src/chroot.ts` (`openChrootShell`, solo
`dryRun`) restaura la terminal, imprime por stderr `arch-chroot /mnt` y los comandos del
"Cierre", marcados como simulados. Ahí mismo está comentado dónde iría el `spawn` real
(`stdio: "inherit"`, después de salir de la pantalla alternativa).

## 8. Omarchy: solo el repo

Omarchy es en gran medida una capa de configuración de Hyprland sobre Arch. Si se instala su
meta-paquete o su instalador, trae su propio `~/.config/hypr` y compite con el repo de UI que instale el usuario.
Por eso el perfil toma **únicamente el repo de paquetes** (más su keyring) y:

- kernel `linux` de Arch (el repo también ofrece `linux-omarchy`, opcional), sin `extraPackages` de escritorio;
- nunca instalar los meta-paquetes `omarchy` ni `omarchy-settings`;
- `[omarchy]` va al final de `pacman.conf`;
- nunca se ejecuta el instalador de Omarchy ni se copian sus dotfiles;
- la UI final siempre es la del repo que el usuario instala a mano.

## 9. Módulos del prototipo

| Archivo | Rol |
| --- | --- |
| `app.ts` | entrada: `runApp` con alternate screen |
| `src/wizard.ts` | layout (sidebar, panel, barra de atajos), navegación y teclas |
| `src/state.ts` | estado fuera de la vista, pasos y validación |
| `src/flavors.ts` | carga y valida `flavors/*.json` |
| `src/detect.ts` | nivel de CPU y discos (solo lectura) |
| `src/packages.ts` | paquetes obligatorios y opcionales |
| `src/chroot.ts` | shell del chroot: dry-run solo imprime; real lanza `arch-chroot /mnt` con stdio heredado |
| `src/real/gates.ts` | puertas de seguridad del modo real (puras, con probe inyectable) |
| `src/real/answers.ts` | esquema estricto del JSON de `--answers` y su paso a `InstallState` |
| `src/real/execute.ts` | ejecutor del plan con runner inyectable y líneas `OARPY-*` |
| `src/real/runner.ts` | runner real: `bash -euo pipefail -c`, stdin por tubería |
| `src/real/cli.ts` | argumentos y flujos (`--headless`, `--real`) sin TTY, testeables |
| `src/plan.ts` | **puro**: estado → `{phase, description, command}[]` |
| `src/simulate.ts` | avance simulado por reloj de frames |
| `src/steps/*.ts` | una función de vista por paso |

Notas de la TUI: la lista consume Enter, así que el avance con Enter sobre una lista se
detecta en `onValueChange`; en los campos de texto las flechas mueven el cursor y `q`
escribe, por eso ahí se avanza con Enter y se sale con Ctrl+C.

## 10. Pendientes

Resueltos (probados, 2026-12-10/11; detalle en la sección 13):

- ~~**`pacstrap` sin `-K` + copia de `gnupg`**~~: resuelto. Los sistemas instalados de todos
  los flavors ejecutan `pacman -Sy` con las keys de su flavor (chequeos de arranque de la VM).
- ~~**`Include` de un archivo con secciones antes de `[core]`**~~: resuelto con
  `npm run repo-check` (`pacman-conf`) y las instalaciones en VM (CachyOS antes de `[core]`,
  Omarchy y EndeavourOS al final).
- ~~**Contraseña**~~: resuelto en modo real: va por stdin (`stdinSecret`), nunca en comandos ni logs.

Abiertos:

- **Shell del chroot, camino interactivo**: el camino headless (`chrootCommand` →
  `arch-chroot /mnt sh -c …`) está probado en la VM (se verifica el archivo marcador tras el
  arranque). Sigue sin probar el camino de la TUI: diálogo de confirmación, `arch-chroot /mnt`
  con stdio heredado y la pregunta de reinicio.
- **BIOS/legacy**: el prototipo asume UEFI (ESP en `/mnt/boot`); falta el camino BIOS.
- Falta: btrfs/subvolúmenes, swap/zram, multilib, particionado manual guiado (hoy solo
  `cfdisk` y marcadores `<particion-...>`), selección real de idioma del live.
- La edición de la contraseña enmascarada asume que se escribe al final del campo.
- El harness `vm/run.ts` no tiene tests unitarios (solo se prueba ejecutándolo).
- Hechos sin confirmar (CachyOS: fingerprint completo de la key; Omarchy: kernel por defecto
  del ISO x86_64; EndeavourOS: etiqueta → fingerprint de las 7 keys): ver "No confirmado" en
  la sección 11.

## 11. Verificación de repositorios (2026-12-10)

Los perfiles se escribieron de memoria y se contrastaron con fuentes oficiales. Cada hecho
también queda en `notes` del JSON (se ve en la pantalla Repositorios).

### CachyOS

Fuente: https://mirror.cachyos.org/cachyos-repo.tar.xz (`cachyos-repo.sh` + `install-*.awk`);
listado https://mirror.cachyos.org/repo/x86_64/cachyos/

| Dato | Estado |
| --- | --- |
| Repos por nivel (v3/v4/znver4 + `[cachyos]`), todos antes de `[core]` | Confirmado |
| v3 → `cachyos-v3-mirrorlist`; v4 y znver4 → `cachyos-v4-mirrorlist`; `[cachyos]` → `cachyos-mirrorlist` | Confirmado |
| Key `F3B607488DB35A47` (keyserver.ubuntu.com + `--lsign-key`) | Confirmado |
| Los 4 paquetes (keyring + 3 mirrorlists) se instalan en todos los niveles; kernel `linux-cachyos` | Confirmado |
| `Architecture`: el script usa `auto` siempre | Corregido (era `x86_64 x86_64_v3 ...`) |
| Debajo de x86-64-v3 el script no agrega repos | Corregido: v1/v2 fuera de `cpuLevels`; Repositorios bloquea |
| El bootstrap también instala el `pacman` propio de CachyOS | Corregido: agregado a `bootstrap.packages` |
| Archivos versionados | Resuelto: `bootstrap` + resolución desde el listado. Referencia 2026-12-10: `cachyos-keyring-20240331-1-any`, `cachyos-mirrorlist-27-1-any`, `cachyos-v3-mirrorlist-27-1-any`, `cachyos-v4-mirrorlist-27-1-any`, `pacman-7.1.0.r9.g54d9411-6-x86_64` |

### Omarchy

Fuente: https://github.com/basecamp/omarchy (ahora omacom/omarchy): `default/pacman/pacman-stable.conf`,
`pacman-edge.conf`, `mirrorlist-stable`, `install/preflight/pacman.sh`; base viva
https://pkgs.omarchy.org/stable/x86_64/omarchy.db

| Dato | Estado |
| --- | --- |
| `[omarchy]`, `Server = https://pkgs.omarchy.org/stable/$arch` (edge: `/edge/$arch`), `SigLevel = Optional TrustAll` | Confirmado |
| Key `40DFB630FF42BCFFB047046CF0134EE680CAC571` + `--lsign-key`; paquete `omarchy-keyring` tras agregar el repo | Confirmado |
| Keyserver | Corregido: `keys.openpgp.org` |
| Ubicación | Corregido: `placement: "end"` (después de core/extra/multilib) |
| Canales | Agregado `channels {stable, edge}` (solo datos) |
| Mirrorlist propia de Omarchy | `archMirrorOverride`, `enabled: false` (stable `https://stable-mirror.omarchy.org/$repo/os/$arch`, edge `https://mirror.omarchy.org/$repo/os/$arch`) |
| Kernel | `linux` por defecto; el repo ofrece `linux-omarchy` (opcional) |
| Meta-paquetes `omarchy`, `omarchy-settings` | Nunca instalarlos. Posiblemente útiles en TTY: `yay`, `kmscon` |

### EndeavourOS

Fuentes: https://raw.githubusercontent.com/endeavouros-team/EndeavourOS-ISO/main/airootfs/etc/pacman.conf,
https://raw.githubusercontent.com/endeavouros-team/keyring/master/endeavouros-trusted,
https://mirror.alpix.eu/endeavouros/repo/endeavouros/x86_64/,
https://raw.githubusercontent.com/endeavouros-team/EndeavourOS-ISO/main/packages.x86_64

| Dato | Estado |
| --- | --- |
| `[endeavouros]` + `Include = /etc/pacman.d/endeavouros-mirrorlist`; paquetes `endeavouros-keyring` y `endeavouros-mirrorlist`; ruta del mirror; kernel `linux` | Confirmado |
| Key `0F20FADC599D1C46EB556455AED8858E4B9813F1` es una de las 7 keys de confianza y firma `endeavouros-keyring`/`-mirrorlist` (subclave `A367FB01AE54040E`) | Corregido: antes `497AF5...`, que no firma esos paquetes (hallado con `npm run repo-check`) |
| `SigLevel` | Corregido: `PackageRequired` |
| Ubicación | El ISO la pone antes de `[core]`; sobre Arch plano se usa `placement: "end"` para no pisar paquetes de Arch |
| Orden | key → keyring (`pacman -U`, trae las 7 keys) → mirrorlist (`pacman -U`, el `Include` debe existir antes de `-Syy`) → repo → `pacman -Syy` |
| Archivos versionados | Resueltos desde el listado. Referencia 2026-12-10: `endeavouros-keyring-20231222-1-any`, `endeavouros-mirrorlist-26.10-1-any` |

### No confirmado

- CachyOS: fingerprint completo de la key (el script solo usa los 16 hex).
- CachyOS: si el repo plano `[cachyos]` funciona en CPUs anteriores a v3.
- Omarchy: qué kernel instala el ISO x86_64.
- EndeavourOS: correspondencia entre las etiquetas de las 7 keys y sus fingerprints.
- EndeavourOS: página oficial de la wiki para agregar el repo a un Arch plano.

## 12. Modo real y modo headless

El modo real **solo** existe para correr dentro de una VM QEMU descartable arrancada desde el
ISO oficial de Arch. El default sigue siendo dry-run.

### CLI

```
node app.ts                                           # TUI, dry-run (nunca ejecuta nada)
node app.ts --real                                    # TUI, ejecución real tras confirmar
node app.ts --headless --answers <archivo.json>       # imprime el plan (dry-run) y sale 0
node app.ts --real --headless --answers <archivo.json> # sin TUI: valida, ejecuta, imprime progreso
```

Argumentos inválidos (`--headless` sin `--answers`, opciones desconocidas) salen con 2.

`--real` con TUI: las puertas 1-3 se chequean antes de dibujar; en el Resumen, Enter abre el
diálogo "Esto BORRA <disco>. Escribí el nombre del disco para confirmar" (se acepta `/dev/vda` o
`vda`). Al confirmar la TUI se cierra (pantalla alternativa abandonada), se re-chequean las
cinco puertas con el disco elegido y el ejecutor corre el plan en la terminal normal. El paso
"Shell en el chroot" lanza `arch-chroot /mnt` con `stdio: "inherit"` (`src/chroot.ts`), al salir
sigue el cierre y se pregunta `¿Reiniciar ahora? [s/N]`. Las pantallas Instalación/Listo
(simuladas) no se usan en modo real. El particionado manual (`cfdisk`) se rechaza en modo real.

### Puertas de seguridad (`src/real/gates.ts`)

Se chequean ANTES de ejecutar nada; cada falla imprime una razón en español
(`PUERTA DE SEGURIDAD n/5 FALLÓ: ...`) y sale con **2**:

1. ISO live de archiso real: `/proc/cmdline` tiene `archisobasedir=` Y (`/run/archiso/airootfs` o
   `/run/archiso/bootmnt` es un punto de montaje, o existe `/run/archiso` con evidencia de
   `copytoram`: el marcador `/run/archiso/copytoram` o el parámetro `copytoram` en el cmdline).
   Un `mkdir /run/archiso` vacío no pasa;
2. uid 0;
3. existe `/sys/firmware/efi` (el plan es solo UEFI);
4. el disco se **canoniza con `realpath`** (`/dev/live -> /dev/vdb` es `/dev/vdb`; el plan, el
   estado y las puertas usan solo la ruta canónica, que debe ser una ruta `/dev/` simple), existe,
   es un disco entero (`lsblk` TYPE=disk) y **falla cerrado**: se rechaza si
   - él o cualquier hijo tiene punto de montaje (`lsblk -rno MOUNTPOINTS`) o swap activo (`/proc/swaps`);
   - él o cualquier partición tiene un sistema `iso9660` (`lsblk -rno FSTYPE`): atrapa el ISO aunque
     con `copytoram` ya no esté montado `/run/archiso/bootmnt` y `findmnt` no devuelva nada;
   - es el disco del ISO según `findmnt /run/archiso/bootmnt` o según `/proc/cmdline`
     (`archisosearchuuid=`/`archisolabel=` → `blkid -U`/`-L` → disco padre por `PKNAME`);
   - alguna de esas consultas no se pudo hacer (`null`): "No se pudo comprobar ...", nunca pasa.
   Que el disco de arranque sea desconocido no alcanza para rechazar si las demás comprobaciones
   lo descartan; si no pueden descartarlo, se rechaza;
5. si el disco no es virtio (`/dev/vd*`), hace falta `OARPY_I_KNOW_THIS_WIPES=<path canónico exacto>`.

Son funciones puras sobre un `GateProbe` inyectable (fs, uid, lsblk, env); los tests usan probes
falsos y comprueban que el probe real falla en este host.

### Respuestas (`src/real/answers.ts`)

```json
{ "language": "es_AR.UTF-8", "keymap": "la-latin1", "timezone": "America/Argentina/Buenos_Aires",
  "disk": "/dev/vda", "partitionMode": "wipe", "luks": false, "bootloader": "systemd-boot",
  "username": "ana", "hostname": "oarpy-vm", "password": "...", "flavor": "cachyos",
  "cpuLevel": "auto", "extraPackages": [], "kernelParams": ["console=ttyS0,115200"],
  "chrootCommand": "touch /root/oarpy-chroot-ok" }
```

Obligatorias: `language keymap timezone disk username hostname password flavor`. Defaults:
`partitionMode: "wipe"` (headless no admite `manual`), `luks: false`, `bootloader: "systemd-boot"`,
`cpuLevel: "auto"` (usa `src/detect.ts`; también `v1 v2 v3 v4 znver4`), `extraPackages: []`,
`kernelParams: []`. **Claves desconocidas = error.** Como los valores se interpolan en comandos
de shell, además de `validateStep` (disco, usuario/hostname/contraseña, repos/nivel de CPU: los
mismos validadores del asistente) hay formatos acotados para idioma, teclado, zona, disco,
paquetes y parámetros del kernel. En headless solo se instala lo obligatorio más `extraPackages`
(no se preseleccionan `base-devel`/headers como en la TUI). `kernelParams` se agrega a la línea
`options` de la entrada de arranque (o a `GRUB_CMDLINE_LINUX`). `chrootCommand` es solo headless:
el paso "Shell en el chroot" corre `arch-chroot /mnt sh -c <chrootCommand>`; sin él se omite.
Con LUKS la frase de paso es la misma contraseña, por stdin y sin salto de línea.

### Ejecutor (`src/real/execute.ts`)

Corre los pasos en orden, cada uno con `bash -euo pipefail -c <command>` mediante un `Runner`
inyectado (`src/real/runner.ts` es el real; los tests usan uno falso). Transmite la salida a
stdout y la agrega a `/var/log/oarpy-installer.log`; justo antes de la fase Cierre la copia a
`/mnt/var/log/oarpy-installer.log`. Líneas para el harness (consola serie):

```
OARPY-STEP <n>/<total> <descripción>        antes de cada paso
OARPY-SKIP <n>/<total> <descripción> (...)  paso omitido (reboot en headless, shell sin chrootCommand)
OARPY-RESULT: OK                            exit 0 (headless nunca reinicia: el harness apaga la VM)
OARPY-RESULT: FAIL <n>/<total> <descripción> exit 1; no corre el Cierre ni el reboot
```

**Limpieza y fallos.** El primer paso de storage es idempotente para reruns:
`umount -R /mnt 2>/dev/null || true; cryptsetup close cryptroot 2>/dev/null || true`. Ante CUALQUIER
fallo (un paso con código ≠ 0, el runner lanza, `interactiveShell`/`confirmReboot` lanzan) el
ejecutor imprime `OARPY-RESULT: FAIL ...` (con la excepción en una línea previa), copia el log a
`/mnt/var/log` solo si ese directorio existe, y hace `umount -R /mnt` y `cryptsetup close cryptroot`
ignorando errores (también si la propia limpieza lanza); devuelve `ok: false` (exit 1), nunca un
rechazo sin manejar.

Secretos: los pasos que necesitan la contraseña llevan `stdinSecret: "password"` (+ `stdinTemplate`,
p. ej. `ana:{password}\n` para `chpasswd`) y un `command` sin secretos. El ejecutor la escribe
solo por el stdin del proceso hijo; además filtra (`***`) cualquier aparición en la salida, para
contraseñas de cualquier largo (≥1) y aunque llegue partida entre dos `onData` (cola de
`len-1` caracteres entre chunks; se vacía al terminar cada comando). El log
`/var/log/oarpy-installer.log` se crea con modo 0600. La
vista dry-run (`displayCommand`) sigue mostrando `printf %s 'ana:<contraseña>' | ...`.

### Correcciones al plan para ejecución real

- `cryptsetup luksFormat/open`: sin `--batch-mode` pedía "YES" y la frase de forma interactiva;
  ahora `--batch-mode --key-file=-` con la contraseña por stdin.
- `archlinux-keyring` se actualiza en el live para TODO flavor (`pacman -Sy --noconfirm archlinux-keyring`)
  antes de iniciar/poblar el keyring, importar keys del flavor o instalar nada.
- `pacman.conf`: el `pacman -U` del bootstrap de CachyOS/EndeavourOS puede pisar `/etc/pacman.conf`.
  Antes del primer `pacman -U` se guarda `/etc/pacman.conf.oarpy-base` (solo si no existe, para que un
  rerun no guarde un conf ya editado); justo después del último se restaura y se borra
  `/etc/pacman.conf.pacnew`; recién ahí se aplican nuestras ediciones. Cada edición se verifica con
  un paso propio que corta con un mensaje claro: `grep -q '^Include = .../oarpy-repos.conf$'` tras
  colocar el drop-in, `grep -q '^Architecture = <arch>'` tras ajustarla, y antes de `-Syy`
  `pacman-conf --repo-list` debe contener los repos esperados en orden (antes de `core` para
  `before-core`; después de `core`/`extra` para `end`). Los tests ejecutan esos snippets con bash
  contra archivos falsos para probar que fallan cuando la edición no se aplicó.
- GRUB se instala dos veces: con `--bootloader-id=GRUB` (entrada NVRAM; si falla solo avisa) y con
  `--removable` (`EFI/BOOT/BOOTX64.EFI`), para que arranque con NVRAM no persistente.
- Faltaba `partprobe && udevadm settle` entre `sgdisk` y `mkfs`; se agregó (y `wipefs -af`).
- `reflector` puede fallar o tardar (y choca con `reflector.service` del live): se frena el
  servicio y, si falla, queda la mirrorlist del live en vez de abortar.
- `bootstrapCommand`: un `grep` sin coincidencias con `pipefail` fallaba en silencio; ahora corta
  con `No se encontró <paquete> en <mirror>` (testeado con un `curl` falso).
- El `pacman.conf`, `oarpy-repos.conf` y mirrorlists del flavor se copian a `/mnt/etc` justo
  después de `pacstrap` (antes de genfstab/locale/etc.): `pacstrap -C` no los copiaba.
- Keyring del flavor en el destino: Omarchy no lo instalaba (`omarchy-keyring` no estaba en
  `extraPackages`); ahora `requiredPackages` agrega `keyring.packages` de todo flavor con repos
  propios, y `arch-chroot /mnt pacman-key --populate` (todos los keyrings instalados) corre
  después de `pacstrap`. Antes de copiar `gnupg` al destino se cierran gpg-agent/dirmngr y se
  borran los sockets `S.*`.
- `hwclock --systohc` no aborta si la VM no tiene RTC; la zona horaria y el locale se verifican
  (antes `ln -sf` o `sed` fallaban en silencio).
- ESP montada con `umask=0077`; `mkdir -p /mnt/boot/loader/entries` antes de escribir la entrada.
- El microcode solo se carga si su paquete está en la lista de `pacstrap` (mismo criterio por
  vendor que `requiredPackages`, vía `ucodePackage`).
- `kernelParams` en la entrada de arranque (y en GRUB).

### Arranque con curl (`install.sh`)

`install.sh` (raíz del repo) permite arrancar con un solo comando, sin clonar nada:

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash -s -- --real --headless --answers <archivo.json>
```

Qué hace, en orden:

1. Descarga el tarball de `OARPY_REF` desde `codeload.github.com` (por defecto `main`), lo
   verifica si hay `OARPY_SHA256`, imprime el commit (leído del encabezado pax del tarball) y lo
   extrae en un directorio temporal.
2. Si falta Node >= 24 o npm, los instala con `pacman -Sy --noconfirm --needed nodejs npm`
   **solo** dentro del ISO live de Arch y como root; en cualquier otro entorno aborta con
   instrucciones y no toca el sistema.
3. Corre `npm ci --omit=dev`.
4. Lanza `node app.ts` con los argumentos recibidos. Con `--headless` no usa terminal; si no, la
   TUI lee de `/dev/tty` cuando el script llega por pipe (si no hay `/dev/tty`, falla y sugiere
   `bash <(curl ...)`).
5. Al salir borra el temporal (salvo `OARPY_KEEP=1`) y propaga el código de salida.

El script nunca es destructivo por sí mismo: no particiona ni toca discos. El modo real sigue
gobernado por las cinco puertas de seguridad de la app.

Variables de entorno:

| Variable | Efecto |
| --- | --- |
| `OARPY_REF` | rama, tag o commit a descargar (default `main`) |
| `OARPY_DIR` | directorio de trabajo; si se define, no se borra |
| `OARPY_SRC` | checkout local con `app.ts`: no descarga nada |
| `OARPY_KEEP=1` | conserva el temporal |
| `OARPY_SHA256` | sha256 esperado del tarball; si no coincide, aborta |
| `OARPY_SKIP_NPM=1` | omite `npm ci` |

Riesgos:

- Con `main` sin fijar se ejecuta lo que haya en la rama en ese momento, como root en el live.
- `raw.githubusercontent.com` cachea unos 5 minutos: el `install.sh` servido puede no ser el último.
- `pacman -Sy` en el live es una actualización parcial (refresca las bases sin actualizar el
  resto); aceptable en un ISO efímero, no en un sistema instalado.
- `npm ci` y el tarball usan el espacio en RAM/cow del ISO live; con poca RAM puede fallar.

Recomendación: fijar `OARPY_REF` a un tag o commit y `OARPY_SHA256` al hash del tarball
correspondiente.

## 13. Pruebas

Tres capas, de la más barata a la más real. Resultados al 2026-12-10/11.

| Capa | Comando | Necesita | Qué prueba |
| --- | --- | --- | --- |
| Unitarias | `npm test` | nada | lógica pura, plan, puertas, ejecutor con runner falso, TUI |
| Repos | `npm run repo-check` | red, sin root | repos/keys/mirrorlists reales de cada flavor |
| VM | `node vm/run.ts <caso>` | QEMU/KVM, OVMF | instalación real + arranque del sistema instalado |

### `npm test`

`node --test` sobre `test/*.test.ts`: **123 tests, 122 pasan, 1 omitido** (shellcheck no está instalado; corrida del 2026-12-10).
No usa red ni toca el host; los snippets de bash del plan se ejecutan contra archivos falsos.

### `npm run repo-check`

Sin root y con red (solo GET a los mirrors). Toma los comandos de repos de `generatePlan`,
los reescribe a una raíz temporal bajo `tmp/repo-check/<caso>/` y los ejecuta ahí; luego usa
`pacman`/`pacman-conf` con `--config`/`--dbpath` propios. No toca `/etc`, `/var/lib/pacman` ni
el keyring del host. Casos: `arch`, `cachyos-v3`, `cachyos-v4`, `cachyos-znver4`, `omarchy`,
`endeavouros`. Comprueba: edición de `pacman.conf`, orden de `pacman-conf --repo-list`,
mirrorlists resueltas y descargadas del listado, `pacman -Sy` con `SigLevel` real (con keyring
vacío y con la key importada) y la firma de paquetes con `-Sw`. Encontró la key equivocada de
EndeavourOS (ahora `0F20FADC…`, sección 11).

### VM (`vm/`, ver `vm/README.md`)

ISO oficial de Arch verificada (sha256 + firma PGP), QEMU/KVM con OVMF (UEFI). Fase 1: el
instalador corre headless en el live (`node app.ts --real --headless --answers ...`) y apaga.
Fase 2: arranca el disco instalado y chequea por consola serie (kernel, hostname,
`systemctl is-system-running`, archivo marcador de `chrootCommand`, repos, `pacman -Sy`, red,
NetworkManager, `/boot`, `console=ttyS0`, y según el caso LUKS, GRUB, nivel de CPU).

Resultados (fuente: `vm/logs/matrix-summary.txt`, `vm/logs/summary.txt` y los logs por caso;
"—" = no figura en los logs):

| Caso | Resultado | Kernel | Repos | Nivel de CPU detectado | Duración |
| --- | --- | --- | --- | --- | --- |
| `arch` | PASS 11/11 | `7.3.8-arch1-1` | `core extra` | znver4 | 3m32s |
| `cachyos` | PASS 10/10 | `7.3.8-1-cachyos` | `cachyos-znver4 cachyos-core-znver4 cachyos-extra-znver4 cachyos core extra` | znver4 | 3m54s |
| `omarchy` | PASS 10/10 | `7.3.8-arch1-1` | `core extra omarchy` | znver4 | 3m49s |
| `endeavouros` | PASS 10/10 | `7.3.8-arch1-1` | `core extra endeavouros` | znver4 | 3m34s |
| `arch-luks` | PASS 13/13 | `7.3.8-arch1-1` | `core extra` | znver4 | 3m15s |
| `arch-grub` | PASS 13/13 | `7.3.8-arch1-1` | `core extra` | znver4 | 3m41s |
| `cachyos-luks-grub` | PASS 16/16 | `7.3.8-1-cachyos` | `cachyos-znver4 cachyos-core-znver4 cachyos-extra-znver4 cachyos core extra` | znver4 | 4m26s |
| `cachyos-v3` (Haswell) | PASS 14/14 | `7.3.8-1-cachyos` | `cachyos-v3 cachyos-core-v3 cachyos-extra-v3 cachyos core extra` | v3 | 4m19s |
| `cachyos-v4` (Skylake-Server) | PASS 14/14 | `7.3.8-1-cachyos` | `cachyos-v4 cachyos-core-v4 cachyos-extra-v4 cachyos core extra` | v4 | 4m12s |
| `cachyos-v2-blocked` (Nehalem) | PASS 6/6: el instalador se niega (exit 2) y el disco queda intacto | — | — | v2 | 0m29s |
| `curl-arch` | PASS 11/11 | `7.3.8-arch1-1` | `core extra` | — | 4m05s |

El caso `curl-arch` corre `cat install.sh | bash -s -- --real --headless …` dentro del ISO live, sin Node preinstalado, y descarga el código publicado desde GitHub (no el checkout local).

Los casos base se corrieron primero con un conjunto de 10 chequeos (el chequeo de `cmdline` se agregó después); `arch` se volvió a correr tras la matriz con 11 chequeos. La columna de nivel de CPU de los flavors que no son CachyOS es lo que detectó el instalador (solo afecta a los repos de CachyOS).

La detección de nivel de CPU del instalador (`src/detect.ts`) coincidió con el método oficial
de `ld.so --help` (los niveles `x86-64-v*` soportados) en todos los casos de la matriz.

### Bugs que solo aparecieron ejecutando de verdad

Los tests unitarios no detectaron ninguno; todos están corregidos y descritos en la sección 12
("Correcciones al plan para ejecución real"):

- `cryptsetup luksFormat/open` interactivo (faltaba `--batch-mode --key-file=-`).
- Faltaba `partprobe` + `udevadm settle` entre `sgdisk` y `mkfs`.
- `pacstrap -C` no copiaba `pacman.conf`, `oarpy-repos.conf` ni las mirrorlists al destino.
- Omarchy sin `omarchy-keyring` instalado en el destino.
- El `pacman -U` de CachyOS pisaba `pacman.conf`: ahora se guarda y restaura, con aserciones.
- Refresco de `archlinux-keyring` en el live para todos los flavors.
- Puertas que fallan cerradas (disco, ISO, montajes, swap) y limpieza ante cualquier fallo.
