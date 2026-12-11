# oarpy-installer: arquitectura

Instalador de Arch Linux y derivados escrito en **Bash con gum** (al estilo del configurador de
Omarchy), pensado para correr desde la ISO live oficial de Arch. **Instala de verdad**: no hay modo
simulación. Lo que el usuario confirma en el Resumen se borra y se instala; fuera de la ISO live las
puertas de seguridad (sección 12) frenan antes de tocar nada.

```
./oarpy                                       # TUI (solo en la ISO live)
./oarpy --headless --answers <archivo.json>   # sin TUI
test/run.sh                                   # tests unitarios
```

Dependencias: `bash` >= 5 y `jq` (los dos vienen en la ISO live) y `gum` para la TUI
(`pacman -Sy gum`; `install.sh` lo instala). Sin Node, npm ni paso de build.

## 1. Fases del producto

1. **Preguntas estilo Calamares**: idioma, teclado, zona horaria, destino (disco entero o particiones
   existentes, `/home` aparte, LUKS, bootloader), usuario/contraseña/hostname.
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

| Pantallas | Ejecución (`lib/plan.sh`) |
| --- | --- |
| Idioma y teclado, Zona horaria | (se aplican dentro del chroot) |
| Disco y particiones | 1. particionar (solo "borrar disco"), cifrar, formatear y montar en `/mnt` (y `/mnt/home`) |
| Usuario | |
| Flavor, Repositorios | 2. configurar repos **en el live** |
| Paquetes base | 3. `pacstrap` |
| Resumen (confirmación escrita) | 4. fstab, locale, hostname, usuario y bootloader en chroot |
| (terminal) | 5. shell en el chroot (`arch-chroot /mnt`) |
| (terminal) | 6. cierre: `umount -R /mnt`, `cryptsetup close` (LUKS), reiniciar si el usuario quiere |

Por qué no coinciden:

- **Los repos deben existir antes de `pacstrap`.** `pacstrap` usa el `pacman.conf` y el
  keyring del *live*, no los del destino. Si el flavor no se configura antes, el kernel
  `linux-cachyos` no se encuentra o falla la verificación de firmas.
- **El flavor se pregunta después de los datos del usuario** porque es la decisión menos
  universal, pero su efecto (repos, kernel, paquetes) se necesita antes que casi todo lo demás.
- **El particionado va primero en ejecución** porque `/mnt` tiene que estar montado para que
  `pacstrap` escriba ahí; las preguntas de disco solo *recogen* datos, nada se toca hasta
  después de la confirmación del Resumen.

La confirmación llega en el **Resumen**: muestra lo elegido, el plan completo (en un pager) y lo que se
va a borrar; para instalar hay que escribir el destino (el disco, o la partición raíz en modo manual).
Después la TUI se cierra y el ejecutor corre el plan en la terminal normal.

### Destino: disco entero o particiones

| Modo (`S_PARTITION_MODE`) | Qué se borra | ESP | Raíz | `/home` (opcional, `S_HOME`) |
| --- | --- | --- | --- | --- |
| `wipe` | el disco elegido entero (`wipefs` + `sgdisk`) | partición 1, 1 GiB, FAT32 | partición 2, ext4 | otra partición de **otro** disco |
| `manual` | solo las particiones que se formatean | partición elegida; se formatea o se **reusa** (arranque dual) | partición elegida, se formatea en ext4 | otra partición distinta de la ESP y la raíz |

`/home` en otra partición se formatea en ext4 o **se conserva** con sus datos (`S_FORMAT_HOME=0`: el plan
verifica que tenga un sistema de archivos y, tras `useradd`, deja `/home/<usuario>` a nombre del
usuario si ya existía). `genfstab` toma todos los montajes. Con LUKS se cifra solo la raíz: un `/home`
en otra partición queda sin cifrar (la TUI y el Resumen lo dicen). En modo manual la TUI muestra la
tabla de `lsblk` y puede abrir `cfdisk` (interactivo, tras la puerta 4 del disco) para crear o editar
particiones antes de elegirlas.

## 3. Perfiles de flavor (`flavors/*.json`)

Un archivo JSON por flavor. `lib/flavors.sh` los valida con `jq` y los carga en variables `F_*`; un
perfil roto falla con un error que nombra el archivo.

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
- Ningún texto puede tener saltos de línea ni tabs (se interpolan en comandos y se leen por líneas).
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

`lib/detect.sh` lee `/proc/cpuinfo` (solo lectura, con `read`, sin procesos) y calcula el nivel de
forma acumulativa:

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
  (`cpu_level_supported`) y bloquea el avance de la pantalla Repositorios.
- El script oficial pone `Architecture = auto` para todos los niveles; el perfil lo declara
  (`"architecture": "auto"`) y el plan lo escribe en `pacman.conf`.
- **Detección**: el script oficial de CachyOS (`cachyos-repo.sh`) mide el nivel con
  `/lib/ld-linux-x86-64.so.2 --help` (líneas `(supported, searched)`) y el znver con
  `gcc -march=native` (`znver4|znver5`, o sea Zen 4 y Zen 5, y además exige v4). Aquí se
  sigue leyendo `/proc/cpuinfo`; AMD familia 25 y 26 (Zen 4 y Zen 5) con `avx512_bf16` se mapean a `znver4`.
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
obligatorios (calculados en `lib/packages.sh`, no se pueden desmarcar):

`base`, kernel del flavor, `linux-firmware`, `networkmanager`, `sudo`, `git`, `nano`, el
microcódigo (`amd-ucode` / `intel-ucode`), `grub` + `efibootmgr` si se eligió GRUB (systemd-boot
viene con `systemd`), `cryptsetup` con LUKS, y los `extraPackages` del flavor.

Opcionales: `base-devel` y headers del kernel (marcados por defecto), `vim`, `neovim`,
`openssh`, `htop`, `man-db`, `reflector`.

## 7. Shell en el chroot (en lugar de un handoff automático)

La instalación no ejecuta ningún repo de UI. Al terminar el plan base, el ejecutor imprime unos
comandos de ejemplo y abre `arch-chroot /mnt` con la terminal heredada: una shell root interactiva en
el sistema nuevo. Ahí el usuario hace lo que quiera, por ejemplo `su - <usuario>`,
`git clone <tu-repo>`, `cd <repo> && ./install.sh`, y `exit` para volver.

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

Al salir de la shell sigue el cierre y `gum confirm` pregunta si reiniciar (por defecto, no).

## 8. Omarchy: solo el repo

Omarchy es en gran medida una capa de configuración de Hyprland sobre Arch. Si se instala su
meta-paquete o su instalador, trae su propio `~/.config/hypr` y compite con el repo de UI que instale el usuario.
Por eso el perfil toma **únicamente el repo de paquetes** (más su keyring) y:

- kernel `linux` de Arch (el repo también ofrece `linux-omarchy`, opcional), sin `extraPackages` de escritorio;
- nunca instalar los meta-paquetes `omarchy` ni `omarchy-settings`;
- `[omarchy]` va al final de `pacman.conf`;
- nunca se ejecuta el instalador de Omarchy ni se copian sus dotfiles;
- la UI final siempre es la del repo que el usuario instala a mano.

De Omarchy sí se toma el estilo del instalador: su configurador (`omacom/omarchy-iso`,
`configs/airootfs/root/configurator`) es Bash con `gum`, y este instalador sigue esa forma.

## 9. Módulos

| Archivo | Rol |
| --- | --- |
| `oarpy` | entrada: carga `lib/*.sh` y llama a `oarpy_main` |
| `lib/common.sh` | rutas, `sh_quote`, `join_by`, `contains`, `unique_lines` |
| `lib/flavors.sh` | valida (`jq`) y carga `flavors/*.json` en `F_*`; repos efectivos por nivel de CPU |
| `lib/detect.sh` | nivel de CPU (`/proc/cpuinfo`), discos y particiones (`lsblk`, solo lectura) |
| `lib/state.sh` | estado `S_*`, pasos, destino (`state_targets`, `state_wipe_targets`) y validación |
| `lib/packages.sh` | paquetes obligatorios y opcionales |
| `lib/plan.sh` | **puro**: estado → `PLAN_PHASE/DESC/CMD/SECRET/STDIN` |
| `lib/describe.sh` | textos de Repositorios y Resumen |
| `lib/answers.sh` | esquema estricto (`jq`) del JSON de `--headless` y su paso al estado |
| `lib/gates.sh` | puertas de seguridad sobre funciones `probe_*` (los tests las reemplazan) |
| `lib/execute.sh` | ejecutor del plan con runner intercambiable y líneas `OARPY-*` |
| `lib/cli.sh` | argumentos, flujos headless e interactivo, `oarpy_main` |
| `lib/logo.sh` | el avatar de GitHub en medios bloques (truecolor, 256 o 16 colores) |
| `lib/ui.sh` | TUI con gum: una función por paso, `ui_run` |
| `assets/avatar-{32,16}.txt` | grillas de colores del avatar (las genera `tools/avatar.sh`) |
| `install.sh` | arranque con `curl` desde la ISO live |
| `test/` | `run.sh` y los tests `*.test.sh` (probe y runner falsos en `test/lib.sh`) |
| `tools/` | `repo-check.sh`, `screenshots.sh` (+ `ansi2html.awk`), `avatar.sh` |
| `vm/` | `run.sh` (harness QEMU), `fetch-iso.sh`, `answers/*.json` |

Notas de la TUI: gum devuelve 0 al elegir, 1 con Esc y 130 con Ctrl+C. Esc vuelve un paso (o un
sub-paso dentro de Disco y particiones), Ctrl+C pregunta si salir. Desde el Resumen se puede editar
cualquier paso y volver. Antes de pedir la confirmación escrita se revalidan todos los pasos y se
corren las puertas del destino, para avisar en la TUI y no después.

## 10. Pendientes

Resueltos:

- ~~**`pacstrap` sin `-K` + copia de `gnupg`**~~, ~~**`Include` de un archivo con secciones antes de
  `[core]`**~~, ~~**Contraseña por stdin**~~ (2026-12-10/11, ver sección 13).
- ~~**Particionado manual**~~: particiones existentes para ESP, raíz y `/home` (también `/home` en otro
  disco con "borrar disco"), con `cfdisk` desde la TUI.
- ~~**Dependencia de Node**~~: reescrito en Bash con gum; en la ISO solo falta `gum`.

Abiertos:

- **Camino interactivo completo en VM**: la instalación real en VM corre por `--headless` (mismo
  plan, mismas puertas, mismo ejecutor). La TUI se prueba con `tools/screenshots.sh` (vista previa
  con entorno y ejecutor falsos); falta automatizar en VM la TUI real hasta la shell del chroot.
- **BIOS/legacy**: el instalador asume UEFI (ESP en `/mnt/boot`).
- Falta: btrfs/subvolúmenes, swap/zram, multilib, cifrar también un `/home` separado (crypttab con
  keyfile), selección real de idioma del live.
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
| Key `0F20FADC599D1C46EB556455AED8858E4B9813F1` es una de las 7 keys de confianza y firma `endeavouros-keyring`/`-mirrorlist` (subclave `A367FB01AE54040E`) | Corregido: antes `497AF5...`, que no firma esos paquetes (hallado con `tools/repo-check.sh`) |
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

## 12. Ejecución, modo headless y puertas de seguridad

El instalador solo existe para correr dentro de la ISO live oficial de Arch: en una máquina real o en
la VM de pruebas (`vm/`). No hay modo simulación.

### CLI

```
./oarpy                                       # TUI: confirmación escrita y ejecución real
./oarpy --headless --answers <archivo.json>   # sin TUI: valida, chequea las puertas, ejecuta
```

Argumentos inválidos (`--headless` sin `--answers`, `--answers` sin `--headless`, opciones
desconocidas, incluida la vieja `--real`) salen con 2.

TUI: las puertas 1-3 se chequean antes de dibujar. En el Resumen, "Instalar" revalida todos los pasos,
corre las puertas 4-5 del destino y pide escribir el destino ("Esto BORRA: … Escribí /dev/nvme0n1p2 (o
nvme0n1p2) para confirmar"): el disco en modo `wipe`, la partición raíz en modo `manual`. Al confirmar,
la TUI se cierra, se re-chequean las cinco puertas y el ejecutor corre el plan en la terminal normal.
El paso "Shell en el chroot" lanza `arch-chroot /mnt` con la terminal heredada; al salir sigue el
cierre y `gum confirm` pregunta si reiniciar.

### Puertas de seguridad (`lib/gates.sh`)

Se chequean ANTES de ejecutar nada; cada falla imprime una razón en español
(`PUERTA DE SEGURIDAD n/5 FALLÓ: ...`) y sale con **2**:

1. ISO live de archiso real: `/proc/cmdline` tiene `archisobasedir=` Y (`/run/archiso/airootfs` o
   `/run/archiso/bootmnt` es un punto de montaje, o existe `/run/archiso` con evidencia de
   `copytoram`: el marcador `/run/archiso/copytoram` o el parámetro `copytoram` en el cmdline).
   Un `mkdir /run/archiso` vacío no pasa;
2. uid 0;
3. existe `/sys/firmware/efi` (el plan es solo UEFI);
4. cada destino (el disco en `wipe`; la ESP, la raíz y `/home` como particiones) se **canoniza con
   `realpath`** (`/dev/disk/by-id/x -> /dev/nvme0n1`; el estado, el plan y las puertas usan solo la
   ruta canónica, que debe ser una ruta `/dev/` simple), existe, es del tipo esperado (`lsblk` TYPE
   `disk` o `part`) y **falla cerrado**: se rechaza si
   - él o cualquier hijo tiene punto de montaje (`lsblk -rno MOUNTPOINTS`) o swap activo (`/proc/swaps`);
   - él o cualquier hijo tiene un sistema `iso9660` (atrapa el medio del ISO aunque con `copytoram` ya
     no esté montado);
   - es (o, si es una partición, está en) el disco del ISO según `findmnt /run/archiso/bootmnt` o según
     `/proc/cmdline` (`archisosearchuuid=`/`archisolabel=` → `blkid -U`/`-L` → disco padre por `PKNAME`);
   - alguna de esas consultas no se pudo hacer: "No se pudo comprobar ...", nunca pasa;
   - en `wipe`, `/home` está en el disco que se borra; en `manual`, dos roles comparten partición;
5. lo que se **borra o formatea** está confirmado: en la TUI, por la confirmación escrita; en
   `--headless`, los dispositivos en discos virtio (`/dev/vd*`, la VM) pasan y cualquier otro tiene que
   estar en `OARPY_I_KNOW_THIS_WIPES` (rutas canónicas separadas por espacios). Lo que se conserva (una
   ESP reusada, un `/home` que no se formatea) no necesita confirmación.

Son funciones sobre `probe_*` (solo lectura: `lsblk`, `findmnt`, `blkid`, `mountpoint`, `realpath`,
`/proc`); los tests las redefinen con un probe falso (`test/lib.sh`) y comprueban que en este host
fallan.

### Respuestas (`lib/answers.sh`)

```json
{ "language": "es_AR.UTF-8", "keymap": "la-latin1", "timezone": "America/Argentina/Buenos_Aires",
  "partitionMode": "manual", "esp": "/dev/nvme0n1p1", "formatEsp": false, "root": "/dev/nvme0n1p2",
  "home": "/dev/sda1", "formatHome": false,
  "luks": false, "bootloader": "systemd-boot",
  "username": "ana", "hostname": "oarpy", "password": "...", "flavor": "cachyos",
  "cpuLevel": "auto", "extraPackages": [], "kernelParams": ["console=ttyS0,115200"],
  "chrootCommand": "touch /root/oarpy-chroot-ok" }
```

Obligatorias: `language keymap timezone username hostname password flavor`, más `disk` con
`partitionMode: "wipe"` (el default) o `esp` y `root` con `"manual"`. Defaults: `luks: false`,
`bootloader: "systemd-boot"`, `formatEsp: true`, `formatHome: true`, `home` ausente (dentro de la raíz),
`cpuLevel: "auto"` (usa `lib/detect.sh`; también `v1 v2 v3 v4 znver4`), `extraPackages: []`,
`kernelParams: []`. **Claves desconocidas = error**, y `disk` no se mezcla con `esp`/`root`. Como los
valores se interpolan en comandos de shell, además de `state_validate` (destino, usuario/hostname/
contraseña, repos/nivel de CPU: los mismos validadores del asistente) hay formatos acotados para idioma,
teclado, zona, rutas, paquetes y parámetros del kernel; la contraseña no puede tener saltos de línea.
En headless solo se instala lo obligatorio más `extraPackages`. `kernelParams` se agrega a la línea
`options` de la entrada de arranque (o a `GRUB_CMDLINE_LINUX`). `chrootCommand` es solo headless: el
paso "Shell en el chroot" corre `arch-chroot /mnt sh -c <chrootCommand>`; sin él se omite. Con LUKS la
frase de paso es la misma contraseña, por stdin y sin salto de línea.

### Ejecutor (`lib/execute.sh`)

Corre los pasos en orden, cada uno con `bash -euo pipefail -c <command>` mediante un runner
intercambiable (`OARPY_RUNNER`; `runner_bash` es el real, los tests usan uno falso). Transmite la
salida a stdout y la agrega a `/var/log/oarpy-installer.log` (modo 0600); justo antes de la fase
Cierre la copia a `/mnt/var/log/oarpy-installer.log`. Líneas para el harness (consola serie):

```
OARPY-STEP <n>/<total> <descripción>        antes de cada paso
OARPY-SKIP <n>/<total> <descripción> (...)  paso omitido (reboot en headless, shell sin chrootCommand)
OARPY-RESULT: OK                            exit 0 (headless nunca reinicia: el harness apaga la VM)
OARPY-RESULT: FAIL <n>/<total> <descripción> exit 1; no corre el Cierre ni el reboot
```

**Limpieza y fallos.** El primer paso de storage es idempotente para reruns:
`umount -R /mnt 2>/dev/null || true; cryptsetup close cryptroot 2>/dev/null || true`. Ante un paso con
código ≠ 0 el ejecutor imprime `OARPY-RESULT: FAIL ...`, copia el log a `/mnt/var/log` solo si ese
directorio existe, y hace `umount -R /mnt` y `cryptsetup close cryptroot` ignorando errores; devuelve 1.

Secretos: los pasos que necesitan la contraseña llevan `PLAN_SECRET=password` (+ `PLAN_STDIN`, p. ej.
`ana:{password}\n` para `chpasswd`) y un comando sin secretos. El ejecutor la escribe con `printf` (un
builtin: nunca aparece en argv ni en el entorno de ningún proceso) por el stdin del hijo; además filtra
(`***`) cualquier aparición en la salida y en el log, línea por línea (la contraseña no tiene saltos de
línea, así que nunca queda partida). La vista del plan (`display_command`) muestra
`printf %s 'ana:<contraseña>' | ...`.

### Correcciones al plan para ejecución real

(Halladas con la implementación anterior en VM y mantenidas en el port a Bash; los tests las cubren.)

- `cryptsetup luksFormat/open` con `--batch-mode --key-file=-` y la contraseña por stdin.
- `archlinux-keyring` se actualiza en el live para TODO flavor antes de importar keys o instalar nada.
- `pacman.conf`: antes del primer `pacman -U` del bootstrap se guarda `/etc/pacman.conf.oarpy-base`
  (solo si no existe); después del último se restaura y se borra el `.pacnew`; cada edición se verifica
  con un paso propio (`grep -q` del `Include` y de `Architecture`, y `pacman-conf --repo-list` en el
  orden esperado antes de `-Syy`).
- GRUB se instala dos veces: con `--bootloader-id=GRUB` (NVRAM; si falla solo avisa) y con `--removable`.
- `partprobe && udevadm settle` entre `sgdisk` y `mkfs` (y `wipefs -af`).
- `reflector` puede fallar: se frena el servicio y, si falla, queda la mirrorlist del live.
- El bootstrap corta con `No se encontró <paquete> en <mirror>` si el listado no tiene el paquete.
- `pacman.conf`, `oarpy-repos.conf` y mirrorlists del flavor se copian a `/mnt/etc` tras `pacstrap`.
- El keyring del flavor se instala en el destino y `pacman-key --populate` corre en el chroot.
- `hwclock --systohc` no aborta sin RTC; zona horaria y locale se verifican.
- ESP montada con `umask=0077`; el microcode solo se carga si su paquete se instala.

### Arranque con curl (`install.sh`)

`install.sh` (raíz del repo) permite arrancar con un solo comando, sin clonar nada:

1. Descarga el tarball de `OARPY_REF` desde `codeload.github.com` (por defecto `main`), lo verifica si
   hay `OARPY_SHA256`, imprime el commit (leído del encabezado pax del tarball) y lo extrae en un
   directorio temporal.
2. Si faltan `jq` o (para la TUI) `gum`, los instala con `pacman -Sy --noconfirm --needed` **solo**
   dentro del ISO live y como root; en cualquier otro entorno aborta con instrucciones.
3. Lanza `oarpy` con los argumentos recibidos. Con `--headless` no usa terminal; si no, la TUI lee de
   `/dev/tty` cuando el script llega por pipe (si no hay `/dev/tty`, falla y sugiere `bash <(curl ...)`).
4. Al salir borra el temporal (salvo `OARPY_KEEP=1`) y propaga el código de salida.

El script no particiona ni toca discos por sí mismo.

| Variable | Efecto |
| --- | --- |
| `OARPY_REF` | rama, tag o commit a descargar (default `main`) |
| `OARPY_DIR` | directorio de trabajo; si se define, no se borra |
| `OARPY_SRC` | checkout local con `oarpy`: no descarga nada |
| `OARPY_KEEP=1` | conserva el temporal |
| `OARPY_SHA256` | sha256 esperado del tarball; si no coincide, aborta |

Riesgos: con `main` sin fijar se ejecuta lo que haya en la rama en ese momento, como root en el live;
`raw.githubusercontent.com` cachea unos 5 minutos; `pacman -Sy` en el live es una actualización
parcial (aceptable en un ISO efímero). Recomendación: fijar `OARPY_REF` a un tag o commit y
`OARPY_SHA256` al hash del tarball correspondiente.

## 13. Pruebas

Tres capas, de la más barata a la más real.

| Capa | Comando | Necesita | Qué prueba |
| --- | --- | --- | --- |
| Unitarias | `test/run.sh` | bash, jq (shellcheck opcional) | plan, puertas con probe falso, ejecutor con runner falso, respuestas, particiones, `install.sh`, logo, shellcheck |
| Repos | `tools/repo-check.sh` | red, sin root; pacman, fakeroot, unshare, bsdtar | repos/keys/mirrorlists reales de cada flavor |
| VM | `vm/run.sh <caso>` | QEMU (KVM o TCG), OVMF | instalación real + arranque del sistema instalado |

### `test/run.sh`

Cada `test/*.test.sh` define funciones `test_*`; cada una corre en su propio subshell con las
librerías cargadas, el probe falso de las puertas y, donde hace falta, el runner falso del ejecutor.
No usa red ni toca el host; los snippets de bash del plan se ejecutan contra archivos falsos
(`pacman-conf`, `curl` y `pacman` falsos en un `PATH` temporal).

Corrida del 2026-12-11: **62 tests, 62 pasan, 0 omitidos (con shellcheck 0.9.0 instalado)**.

### Equivalencia con la implementación anterior (TypeScript)

Antes de borrar el código TypeScript se generaron los planes de las dos implementaciones para todas
las combinaciones de flavor (4) × LUKS × bootloader × vendor de CPU (3) × nivel de CPU (4) × disco
(`vda`, `nvme0n1`) × parámetros del kernel × paquetes opcionales (3), con fase, descripción,
comando, secreto, stdin y vista: **byte a byte idénticos** en modo "borrar disco" (2304 planes) y en el
modo manual viejo (antes del rediseño). La salida de `--headless` también coincidió para todos los
`vm/answers/*.json` y para JSON inválidos (solo cambia el texto del error del parser de JSON).

### `tools/repo-check.sh`

Sin root y con red (solo GET a los mirrors). Toma los comandos de repos de `plan_generate`,
los reescribe a una raíz temporal bajo `tmp/repo-check/<caso>/` y los ejecuta ahí; luego usa
`pacman`/`pacman-conf` con `--config`/`--dbpath` propios. No toca `/etc`, `/var/lib/pacman` ni
el keyring del host. Casos: `arch`, `cachyos-v3`, `cachyos-v4`, `cachyos-znver4`, `omarchy`,
`endeavouros`. Comprueba: edición de `pacman.conf`, orden de `pacman-conf --repo-list`,
mirrorlists resueltas y descargadas del listado, `pacman -Sy` con `SigLevel` real (con keyring
vacío y con la key importada), la firma de paquetes con `-Sw` y que la lista de `pacstrap` resuelva.
Encontró la key equivocada de EndeavourOS (ahora `0F20FADC…`, sección 11).

Corrida del 2026-12-11 en un host Ubuntu 24.04 con `pacman` 6.0.2: `arch`, `cachyos-v4`, `cachyos-znver4`,
`omarchy` y `endeavouros` pasan todos sus chequeos (orden de repos, servers, mirrorlists resueltas del
listado, `pacman -Sy`, paquetes en el repo esperado y la lista de `pacstrap`). `cachyos-v3` pasa todo
salvo "la lista de `pacstrap` resuelve": el `pacman` 6.0.2 de Ubuntu no acepta paquetes
`x86_64_v3` con `Architecture = auto` (`does not have a valid architecture`); el pacman 7 de la ISO sí
(ver los resultados de VM de CachyOS). En ese host `pacman-key --populate archlinux` del keyring
temporal falla (exit 92: el keyring de Arch no está donde lo busca el pacman de Ubuntu), así que las
firmas no se verificaron ahí; en un host Arch se verifican como antes.

### VM (`vm/`, ver `vm/README.md`)

ISO oficial de Arch verificada (sha256 + firma PGP), QEMU con OVMF (UEFI). Fase 1: el instalador
corre headless en el live (`/oarpy/oarpy --headless --answers ...`) y apaga. Fase 2: arranca el disco
instalado y chequea por consola serie (kernel, hostname, `systemctl is-system-running`, archivo
marcador de `chrootCommand`, repos, `pacman -Sy`, red, NetworkManager, `/boot`, `console=ttyS0`, y
según el caso LUKS, GRUB, nivel de CPU o `/home` conservado en otro disco).

Implementación en Bash (2026-12-11): @@VM@@

Implementación anterior en TypeScript (2026-12-10/11; mismo plan, ver "Equivalencia"):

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

El caso `curl-arch` corría `cat install.sh | bash -s -- --real --headless …` dentro del ISO live y bajaba el código publicado desde GitHub.

Los casos base se corrieron primero con un conjunto de 10 chequeos (el chequeo de `cmdline` se agregó después); `arch` se volvió a correr tras la matriz con 11 chequeos. La columna de nivel de CPU de los flavors que no son CachyOS es lo que detectó el instalador (solo afecta a los repos de CachyOS).

La detección de nivel de CPU de esa implementación (`src/detect.ts`, hoy `lib/detect.sh` con las mismas reglas) coincidió con el método oficial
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
