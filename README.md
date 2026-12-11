# oarpy-installer

Instalador estilo Calamares para Arch Linux y derivados (CachyOS, Omarchy,
EndeavourOS y Arch oficial), en una TUI escrita en TypeScript con la librería
`tui` (Node >= 24). Instala una base mínima que arranca en TTY y, al final, abre
una shell `arch-chroot /mnt` para que instales a mano tu repo de escritorio.

![Selección de flavor](screenshots/05-flavor.png)

## ⚠ Estado: prototipo

- Por defecto es una **simulación (dry-run)**: recorre todo el flujo y genera el
  plan de comandos, pero no toca nada.
- El modo real (`--real`) **BORRA el disco elegido** y solo corre dentro de la
  ISO live oficial de Arch. Antes de ejecutar nada se chequean 5 puertas de
  seguridad; si una falla, sale con código 2:
  1. la ISO live de archiso es real (no un directorio falso);
  2. se corre como root (uid 0);
  3. el sistema arrancó en UEFI (`/sys/firmware/efi`);
  4. el disco es un disco entero, sin montajes ni swap, sin `iso9660` y no es el
     disco del propio ISO (si no se puede comprobar, se rechaza);
  5. si el disco no es virtio, hace falta `OARPY_I_KNOW_THIS_WIPES=<ruta exacta>`.
- Probado de punta a punta solo en VMs QEMU.

## Instalación rápida

> **⚠ Prototipo.** El modo real (`--real`) **BORRA el disco elegido** y solo corre dentro
> de la ISO live oficial de Arch. Por defecto todo es una simulación (dry-run).

`install.sh` solo descarga el código, instala Node >= 24 si estás en la ISO live de Arch y
lanza la app; no particiona ni toca discos. Los argumentos después de `--` se pasan a
`node app.ts`. Leé el script antes de ejecutarlo:

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | less
```

Simulación (dry-run, no ejecuta nada):

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash
```

Instalación real, **solo dentro de la ISO live de Arch (borra el disco elegido)**:

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash -s -- --real
```

Alternativa sin pipe (mantiene la terminal interactiva en stdin):

```
bash <(curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh)
bash <(curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh) --real
```

Con `curl | bash` la TUI toma el teclado de `/dev/tty`; si no existe, usá la forma `bash <(curl ...)`.

Variables de entorno: `OARPY_REF` (rama, tag o commit; por defecto `main`, conviene fijar un
tag o commit), `OARPY_SHA256` (verifica el tarball), `OARPY_DIR` (carpeta de descarga),
`OARPY_KEEP=1` (no borrar la descarga), `OARPY_SRC=<dir>` (usa un checkout local, sin descarga),
`OARPY_SKIP_NPM=1`.

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | OARPY_REF=<tag-o-commit> bash
```

Fuera de la ISO live el script no instala nada: si falta Node >= 24 te dice cómo instalarlo
y sale con 1. `--real` fuera de la ISO live sigue rechazado por la puerta de seguridad 1.

## Uso

```
npm install
npm run dev                                    # TUI simulada (necesita una terminal real)
node app.ts --headless --answers <json>        # imprime el plan, sin ejecutar nada
npm test                                       # tests unitarios (node --test)
npm run screenshots                            # regenera las capturas en screenshots/
npm run repo-check                             # comprueba repos/keys reales de cada flavor (red, sin root)
```

Modo real, **solo dentro de la ISO live oficial de Arch y borra el disco elegido**:

```
node app.ts --real                             # TUI, pide confirmar el nombre del disco
node app.ts --real --headless --answers <json> # sin TUI
```

Pruebas en VM (QEMU/KVM): ver [vm/README.md](vm/README.md).

## Flavors

Cada flavor es un JSON en `flavors/`; agregar una distro compatible es agregar un archivo.

| Flavor | Repos | Ubicación en `pacman.conf` | Kernel |
| --- | --- | --- | --- |
| Arch (oficial) | `core`, `extra` | sin repos propios | `linux` |
| CachyOS | `cachyos` más los de tu nivel de CPU (`cachyos-v3`, `cachyos-v4` o `cachyos-znver4`, con `-core-` y `-extra-`) | antes de `core` | `linux-cachyos` |
| Omarchy | `omarchy` | al final | `linux` |
| EndeavourOS | `endeavouros` | al final | `linux` |

CachyOS exige una CPU x86-64-v3 o superior; en v2 el instalador se niega a continuar.
Detalle y fuentes de cada repo: [ARCHITECTURE.md](ARCHITECTURE.md), sección 11.

## Pruebas

- `npm test`: tests unitarios (plan, puertas de seguridad, ejecutor con runner falso, TUI).
- `npm run repo-check`: repos, keys y mirrorlists reales de cada flavor.
- VM: 10 casos con instalación real y arranque del sistema instalado: los 4 flavors,
  LUKS, GRUB, CachyOS v3/v4/znver4 y el bloqueo en v2.

Resultados y detalle en [ARCHITECTURE.md](ARCHITECTURE.md), sección 13.

## Limitaciones

- Solo UEFI.
- Sin btrfs, swap ni multilib.
- Sin particionado manual guiado.
- El modo real con pantalla (TUI) está sin probar; lo probado es el modo `--headless`.

## Nota sobre las credenciales de prueba

Los archivos `vm/answers/*.json` contienen una contraseña de prueba falsa, usada
solo para la VM descartable.

## Licencia

MIT. Ver [LICENSE](LICENSE).
