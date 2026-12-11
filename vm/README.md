# vm/ - pruebas de instalacion en QEMU

Instala cada flavor (`arch`, `cachyos`, `omarchy`, `endeavouros`) dentro de la ISO
live oficial de Arch, corriendo `node /oarpy/app.ts --real --headless --answers ...`,
y despues arranca el disco instalado y verifica el sistema por consola serie.

## Que hace
1. `fetch-iso.sh` baja la ISO de `geo.mirror.pkgbuild.com` a `vm/cache/` y verifica
   sha256 y firma PGP (clave de Pierre Schmitz por WKD, con un `GNUPGHOME`
   temporal en `vm/cache/gnupg`; nunca toca tu keyring).
2. `run.ts` crea un disco nuevo de 30G por caso (`vm/disks/<caso>.qcow2`, o
   `.img` raw esparcido si falta `qemu-img`) y una copia nueva de OVMF_VARS.
3. Fase 1 (instalacion): arranque directo de kernel bajo OVMF (UEFI) con KVM,
   login root por serie, monta el proyecto por 9p (solo lectura) en `/oarpy`,
   espera red, `pacman -Sy nodejs` y corre el instalador. Termina con
   `OARPY-RESULT: OK` y apaga.
4. Fase 2 (arranque): bootea solo el disco (mismo OVMF_VARS), entra como el usuario
   de prueba y chequea kernel, hostname, `systemctl is-system-running`, comando
   chroot (archivo marcador), repos de pacman, `pacman -Sy`, red/NetworkManager,
   `/boot` y `console=ttyS0` en el cmdline, mas los chequeos propios de cada caso.
5. Imprime una tabla por caso y escribe `vm/logs/summary.txt` (`matrix-summary.txt`
   con `matrix`). Sale con codigo distinto de 0 si algo falla.

## Requisitos
`qemu-system-x86_64` con KVM (`/dev/kvm`), firmware OVMF en
`/usr/share/edk2/x64/`, `bsdtar`, `curl`, `gpg`, Node >= 24. Opcional: `qemu-img`
(paquete `qemu-img` en Arch). Todo corre como usuario normal, sin sudo.

## Casos
Definidos en la tabla `CASES` de `run.ts`. Todos usan las respuestas
`vm/answers/<caso>.json`. "host" = `-cpu host` (en esta maquina, znver4).

| Caso | CPU de QEMU | Que prueba |
| --- | --- | --- |
| `arch` | host | Arch, systemd-boot, sin LUKS |
| `cachyos` | host | CachyOS (nivel znver4 detectado), kernel `linux-cachyos` |
| `omarchy` | host | Arch + repo `[omarchy]` al final |
| `endeavouros` | host | Arch + repo `[endeavouros]` al final |
| `arch-luks` | host | LUKS + systemd-boot |
| `arch-grub` | host | GRUB sin LUKS |
| `cachyos-luks-grub` | host | CachyOS con LUKS + GRUB, nivel znver4 |
| `cachyos-v3` | Haswell | repos `cachyos-v3*`, mirrorlist v3 (no v4), `pacman -Si` desde `[cachyos-v3]` |
| `cachyos-v4` | Skylake-Server | repos `cachyos-v4*`, mirrorlist v4 (no v3), `pacman -Si` desde `[cachyos-v4]` |
| `cachyos-v2-blocked` | Nehalem | el instalador debe negarse (sin fase 2) |
| `curl-arch` | host | como `arch`, pero la fase 1 corre `cat /oarpy/install.sh \| bash -s -- --real --headless --answers ...` con `OARPY_REF=main` y sin `OARPY_SRC`: el script instala nodejs+npm, baja el codigo publicado de GitHub (`main`), corre `npm ci` y la instalacion real (necesita red) |

QEMU 11 no trae modelos nombrados `x86-64-v2/v3/v4`: se usan modelos reales con
exactamente esos niveles (Nehalem = v2, Haswell = v3, Skylake-Server = v4, sin
`avx512_bf16`, para no confundirlo con znver4).

`matrix` corre en serie: `arch-luks`, `arch-grub`, `cachyos-luks-grub`, `cachyos-v3`,
`cachyos-v4`, `cachyos-v2-blocked`. `all` corre los cuatro flavors base (`arch`,
`cachyos`, `omarchy`, `endeavouros`).

### Chequeos especificos
- **Nivel de CPU**: en el live se captura el modelo, el nivel que detecta el
  instalador y los niveles que reporta `ld.so --help`; con `level` en el caso se
  exige que el detectado coincida (`nivel de CPU detectado = ...`).
- **LUKS** (`arch-luks`, `cachyos-luks-grub`): al arrancar, la VM pide la passphrase
  por la consola serie; el harness la detecta y la envia (redactada en los logs). Si el
  prompt vuelve a aparecer, o nunca aparece, falla. Luego verifica que `vda2` sea
  `crypto_LUKS`, que `/` este en `/dev/mapper/cryptroot` y `cryptdevice=` en el cmdline.
- **GRUB** (`arch-grub`, `cachyos-luks-grub`): existe `/boot/grub/grub.cfg` y
  el fallback `/boot/EFI/BOOT/BOOTX64.EFI`.
- **CachyOS v3/v4**: `pacman-conf --repo-list` exacto, mirrorlist del nivel incluida y la
  del otro nivel ausente, y `pacman -Si` de un paquete real desde el repo del nivel.
- **`cachyos-v2-blocked`**: el instalador sale con codigo != 0, imprime
  "Tu CPU no soporta x86-64-v3", no ejecuta ningun paso (sin `OARPY-STEP`) y el disco
  queda intacto (`wipefs -n` sin firmas, `lsblk` sin particiones). No hay fase 2.

## Comandos
```
vm/fetch-iso.sh              # descarga y verifica la ISO (~1.3 GB)
node vm/run.ts --smoke       # prueba la plomeria sin instalador (~1 min)
node vm/run.ts <caso>        # un caso de la tabla (ej. arch-luks, cachyos-v3)
node vm/run.ts matrix        # los 6 casos de la matriz, en serie (~20 min)
node vm/run.ts all           # los cuatro flavors base, en serie
node vm/run.ts clean         # borra vm/disks/* (la cache de la ISO se conserva)
```
Un caso desconocido imprime el uso y sale con 2.

## Logs
`vm/logs/<caso>-install.log` (serie completa de la fase 1),
`vm/logs/<caso>-boot.log` (fase 2), `vm/logs/smoke.log`, `vm/logs/summary.txt` y
`vm/logs/matrix-summary.txt` (la matriz).
En pantalla se ven las lineas `OARPY-STEP` / `OARPY-RESULT`.

## Seguridad
Nunca toca discos del host: el unico disco que ve la VM es la imagen bajo
`vm/disks/`. El proyecto se comparte en solo lectura. Si algo falla o expira,
QEMU se mata y la imagen queda para depurar.

## Credenciales de prueba (descartables)
Usuario `ana`, password `oarpy-test-123` (en `vm/answers/*.json`). Solo para esta VM.

## Tiempos y espacio
- ISO: ~1.4 GB en `vm/cache/` (ISO + kernel/initramfs extraidos); `clean` no la borra.
- Cada disco es una imagen esparcida (raw `.img` sin `qemu-img`, `.qcow2` con el): maximo
  30 GB virtuales, ocupa solo lo instalado (unos 3-8 GB). `node vm/run.ts clean` los libera.
- Smoke ~1 min; instalacion + boot ~4 min por caso (3m15s a 4m26s en la matriz, 0m29s el
  bloqueado v2), mas si la red es lenta (timeout de 45 min de instalacion y 10 min de
  arranque). La matriz completa tarda ~20 min. La VM usa 4 vCPU y 6 GB de RAM.

## Casos (tabla `CASES` en run.ts)
`arch-luks`, `arch-grub`, `cachyos-luks-grub`, `cachyos-v3`, `cachyos-v4`, `cachyos-v2-blocked`
(respuestas en `vm/answers/<caso>.json`). Cada uno fija el `-cpu` de QEMU: QEMU no trae modelos
`x86-64-v2/v3/v4`, asi que se usan Nehalem (v2), Haswell (v3) y Skylake-Server (v4, sin
avx512_bf16); KVM pasa el vendor del host, pero la familia queda en 6 y no se confunde con znver4.
- LUKS: el arranque espera el prompt de passphrase por serie y manda la password (redactada en logs).
- GRUB: se envia Enter solo si el menu de GRUB aparece por serie; si no, arranca por timeout.
- `cachyos-v2-blocked`: el instalador debe negarse (exit != 0, mensaje de CPU) sin tocar el disco; no hay fase 2.
