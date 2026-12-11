# vm/ - pruebas de instalacion en QEMU

Instala cada caso dentro de la ISO live oficial de Arch, corriendo
`/oarpy/oarpy --headless --answers ...` (instalacion real sobre los discos virtuales de la VM), y
despues arranca el disco instalado y verifica el sistema por consola serie. Todo en Bash, sin Node.

## Que hace
1. `fetch-iso.sh` baja la ISO de `geo.mirror.pkgbuild.com` a `vm/cache/` y verifica
   sha256 y firma PGP (clave de Pierre Schmitz por WKD, con un `GNUPGHOME`
   temporal en `vm/cache/gnupg`; nunca toca tu keyring).
2. `run.sh` crea discos nuevos por caso (`vm/disks/<caso>.qcow2` de 30G, y `<caso>-home` de 10G en los
   casos con `/home` aparte; `.img` raw esparcido si falta `qemu-img`) y una copia nueva de OVMF_VARS.
3. Fase 1 (instalacion): arranque directo de kernel bajo OVMF (UEFI), login root por serie, monta el
   proyecto por 9p (solo lectura) en `/oarpy`, espera red y el keyring del live, prepara particiones si
   el caso lo pide y corre el instalador. La ISO ya trae `bash` y `jq`: el modo headless no necesita
   instalar nada. Termina con `OARPY-RESULT: OK` y apaga.
4. Fase 2 (arranque): bootea solo los discos (mismo OVMF_VARS), entra como el usuario de prueba y
   chequea kernel, hostname, `systemctl is-system-running`, comando chroot (archivo marcador), repos
   de pacman, `pacman -Sy`, red/NetworkManager, `/boot` y `console=ttyS0` en el cmdline, mas los
   chequeos propios de cada caso.
5. Imprime una tabla por caso y escribe `vm/logs/summary.txt` (`matrix-summary.txt` con `matrix`).
   Sale con codigo distinto de 0 si algo falla.

La consola serie va por dos FIFOs de QEMU (`-chardev pipe`): se lee en segundo plano a un log crudo y
las esperas buscan patrones en ese log sin secuencias ANSI.

## Requisitos
`qemu-system-x86_64`, firmware OVMF (`/usr/share/edk2/x64/` en Arch, `/usr/share/OVMF/` en
Debian/Ubuntu; o `OVMF_CODE`/`OVMF_VARS`), `bsdtar`, `curl`, `gpg`, `jq`, `sed`, `awk`. Opcional:
`qemu-img`. Todo corre como usuario normal, sin sudo.

Con `/dev/kvm` usa KVM (`-cpu host`). Sin KVM usa TCG (emulado, `-cpu max`) y multiplica los timeouts
por `OARPY_VM_SLOW` (6 por defecto): funciona, pero una instalacion tarda mucho mas.

Hosts que solo salen a internet por un proxy local (por ejemplo, un CI): `OARPY_VM_PROXY=http://10.0.2.2:<puerto>`
(10.0.2.2 es el host visto desde la VM) y, si el proxy usa su propia CA para TLS,
`OARPY_VM_CA_FILE=<ca.pem>` (se copia a `vm/cache/extra-ca.crt` y la VM la agrega con `trust anchor`).
`pacman-key --recv-keys` (dirmngr) no usa ese proxy: con proxy solo funcionan los flavors sin keys
extra (Arch).

## Casos
Definidos en `case_def` de `run.sh`. Usan las respuestas `vm/answers/<caso>.json`.
"host" = `-cpu host` con KVM (`max` con TCG).

| Caso | CPU de QEMU | Que prueba |
| --- | --- | --- |
| `arch` | host | Arch, systemd-boot, sin LUKS |
| `cachyos` | host | CachyOS (nivel detectado), kernel `linux-cachyos` |
| `omarchy` | host | Arch + repo `[omarchy]` al final |
| `endeavouros` | host | Arch + repo `[endeavouros]` al final |
| `arch-luks` | host | LUKS + systemd-boot |
| `arch-grub` | host | GRUB sin LUKS |
| `cachyos-luks-grub` | host | CachyOS con LUKS + GRUB, nivel znver4 |
| `cachyos-v3` | Haswell | repos `cachyos-v3*`, mirrorlist v3 (no v4), `pacman -Si` desde `[cachyos-v3]` |
| `cachyos-v4` | Skylake-Server | repos `cachyos-v4*`, mirrorlist v4 (no v3), `pacman -Si` desde `[cachyos-v4]` |
| `cachyos-v2-blocked` | Nehalem | el instalador debe negarse (sin fase 2) |
| `arch-manual-home` | host | particiones hechas de antemano: ESP FAT32 reusada sin formatear y raiz en `vda`, `/home` ext4 **con datos** en un segundo disco (`vdb1`) que se conserva |
| `curl-arch` | host | como `arch`, pero la fase 1 corre `cat /oarpy/install.sh \| bash -s -- --headless --answers ...` con `OARPY_REF=main` y sin `OARPY_SRC`: baja el codigo publicado de GitHub (necesita red) |

QEMU no trae modelos nombrados `x86-64-v2/v3/v4`: se usan modelos reales con exactamente esos
niveles (Nehalem = v2, Haswell = v3, Skylake-Server = v4, sin `avx512_bf16`, para no confundirlo
con znver4).

`matrix` corre en serie: `arch-luks`, `arch-grub`, `cachyos-luks-grub`, `cachyos-v3`, `cachyos-v4`,
`cachyos-v2-blocked`, `arch-manual-home`. `all` corre los cuatro flavors base.

### Chequeos especificos
- **Nivel de CPU**: en el live se captura el modelo, el nivel que detecta el instalador
  (`lib/detect.sh`) y los niveles que reporta `ld.so --help`; con nivel en el caso se exige que el
  detectado coincida.
- **LUKS** (`arch-luks`, `cachyos-luks-grub`): al arrancar, la VM pide la passphrase por la consola
  serie; el harness la detecta y la envia (redactada en los logs). Si el prompt vuelve a aparecer, o
  nunca aparece, falla. Luego verifica que `vda2` sea `crypto_LUKS` y que `/` este en
  `/dev/mapper/cryptroot`.
- **GRUB** (`arch-grub`, `cachyos-luks-grub`): existe `/boot/grub/grub.cfg` y el fallback
  `/boot/EFI/BOOT/BOOTX64.EFI`.
- **CachyOS v3/v4**: `pacman-conf --repo-list` exacto, mirrorlist del nivel incluida y la del otro
  nivel ausente, y `pacman -Si` de un paquete real desde el repo del nivel.
- **`cachyos-v2-blocked`**: el instalador sale con codigo != 0, imprime "Tu CPU no soporta x86-64-v3",
  no ejecuta ningun paso (sin `OARPY-STEP`) y el disco queda intacto. No hay fase 2.
- **`arch-manual-home`**: `/home` montado desde `/dev/vdb1`, el archivo que habia antes
  (`/home/ana/keep.txt`) sigue intacto, `/home/ana` paso a ser del usuario y `/home` esta en `fstab`.

## Comandos
```
vm/fetch-iso.sh              # descarga y verifica la ISO (~1.3 GB)
vm/run.sh --smoke            # prueba la plomeria sin instalador (~1 min con KVM)
vm/run.sh <caso>             # un caso de la tabla (ej. arch-luks, arch-manual-home)
vm/run.sh matrix             # los casos de la matriz, en serie
vm/run.sh all                # los cuatro flavors base, en serie
vm/run.sh clean              # borra vm/disks/* (la cache de la ISO se conserva)
```
Un caso desconocido imprime el uso y sale con 2.

## Logs
`vm/logs/<caso>-install.log` (serie completa de la fase 1, sin ANSI),
`vm/logs/<caso>-boot.log` (fase 2), `vm/logs/smoke.log`, `vm/logs/summary.txt` y
`vm/logs/matrix-summary.txt`. En pantalla se ven las lineas `OARPY-STEP` / `OARPY-RESULT`.

## Seguridad
Nunca toca discos del host: los unicos discos que ve la VM son las imagenes bajo `vm/disks/`. El
proyecto se comparte en solo lectura. Si algo falla o expira, QEMU se mata y la imagen queda para
depurar.

## Credenciales de prueba (descartables)
Usuario `ana`, password `oarpy-test-123` (en `vm/answers/*.json`). Solo para esta VM; se redacta en
los logs.

## Tiempos y espacio
- ISO: ~1.4 GB en `vm/cache/` (ISO + kernel/initramfs extraidos); `clean` no la borra.
- Cada disco es una imagen esparcida: maximo 30 GB virtuales, ocupa solo lo instalado (3-8 GB).
- Con KVM: smoke ~1 min; instalacion + boot ~4 min por caso. Con TCG, bastante mas (ver
  ARCHITECTURE.md, seccion 13).
