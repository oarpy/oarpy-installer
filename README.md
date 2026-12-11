# oarpy-installer

Instalador de Arch Linux y derivados (CachyOS, Omarchy, EndeavourOS y Arch oficial) escrito en
**Bash con [gum](https://github.com/charmbracelet/gum)**, al estilo del configurador de Omarchy. El logo
es mi avatar de GitHub, dibujado en la terminal. Instala una base mínima que arranca en TTY y, al final,
abre una shell `arch-chroot /mnt` para que instales a mano tu repo de escritorio.

Se puede borrar un disco entero o **elegir particiones existentes**: por ejemplo, la raíz en el NVMe y
`/home` en un HDD, formateándolo o conservando sus datos.

![Bienvenida](screenshots/01-bienvenida.png)

## ⚠ Instala de verdad

- No hay modo simulación: lo que confirmás en el Resumen **se borra y se instala**.
- Solo corre **dentro de la ISO live oficial de Arch**, en UEFI y como root. En cualquier otro lado
  las puertas de seguridad (`lib/gates.sh`) frenan antes de tocar nada y sale con código 2:
  1. la ISO live de archiso es real (no un directorio falso);
  2. se corre como root (uid 0);
  3. el sistema arrancó en UEFI (`/sys/firmware/efi`);
  4. cada destino (disco o partición) existe, no está montado ni en swap, no es `iso9660` y no es
     (ni está en) el medio de la ISO; si algo no se puede comprobar, se rechaza;
  5. lo que se borra está confirmado: en la TUI escribiendo el nombre del destino; en `--headless`,
     los discos virtio (la VM de pruebas) pasan y cualquier otro necesita
     `OARPY_I_KNOW_THIS_WIPES="<ruta> [<ruta>...]"`.
- Probado de punta a punta en VMs QEMU (ver [vm/README.md](vm/README.md)).

## Instalación rápida (desde la ISO live)

`install.sh` descarga el código, instala `gum` con pacman si falta (`bash` y `jq` ya vienen en la ISO) y
lanza el instalador; el script en sí no toca discos. Leelo antes de ejecutarlo:

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | less
```

TUI:

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash
```

Alternativa sin pipe (mantiene la terminal interactiva en stdin):

```
bash <(curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh)
```

Sin TUI, con un archivo de respuestas:

```
curl -fsSL https://raw.githubusercontent.com/oarpy/oarpy-installer/main/install.sh | bash -s -- --headless --answers respuestas.json
```

Variables de entorno: `OARPY_REF` (rama, tag o commit; por defecto `main`, conviene fijar un tag o
commit), `OARPY_SHA256` (verifica el tarball), `OARPY_DIR` (carpeta de descarga), `OARPY_KEEP=1` (no
borrar la descarga), `OARPY_SRC=<dir>` (usa un checkout local, sin descarga).

## Uso

```
./oarpy                                       # TUI (solo en la ISO live)
./oarpy --headless --answers <archivo.json>   # sin TUI (ver ARCHITECTURE.md, sección 12)
test/run.sh                                   # tests unitarios (sin red ni root)
tools/repo-check.sh                           # repos/keys reales de cada flavor (red, sin root)
tools/screenshots.sh                          # regenera screenshots/ (vista previa con entorno falso)
tools/avatar.sh [usuario]                     # regenera el logo desde el avatar de GitHub
vm/run.sh <caso|all|matrix>                   # instalación real en QEMU (ver vm/README.md)
```

Necesita `bash` >= 5, `jq` y `gum` (en la ISO live: `pacman -Sy gum`). No usa Node ni npm.

## Pasos de la TUI

Bienvenida → Idioma y teclado → Zona horaria → **Disco y particiones** → Usuario → Flavor →
Repositorios → Paquetes base → Resumen (confirmación escrita) → instalación en la terminal → shell en
el chroot → desmontar y ofrecer reiniciar.

En **Disco y particiones**:

- **Borrar un disco entero**: GPT con ESP de 1 GiB + raíz ext4.
- **Elegir particiones existentes**: ESP (se puede reusar sin formatear, para arranque dual), raíz
  (se formatea en ext4) y `/home`. Desde ahí se puede abrir `cfdisk` para crear o editar particiones.
- En los dos modos, `/home` puede ir **dentro de la raíz** o en **otra partición de otro disco**, que se
  formatea en ext4 o se conserva con sus datos (si ya existía `/home/<usuario>`, queda a su nombre).
- Opcional: raíz cifrada con LUKS2 (`/home` en otra partición no se cifra) y systemd-boot o GRUB.

| | |
| --- | --- |
| ![Modo](screenshots/04-disco-modo.png) | ![Raíz](screenshots/06-particion-raiz.png) |
| ![/home](screenshots/07-particion-home.png) | ![Confirmar](screenshots/14-confirmar.png) |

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

- `test/run.sh`: tests unitarios en Bash (plan, puertas con probe falso, ejecutor con runner falso,
  respuestas, particiones, `install.sh`, shellcheck).
- `tools/repo-check.sh`: repos, keys y mirrorlists reales de cada flavor.
- `vm/run.sh`: instalación real en QEMU y arranque del sistema instalado.

Resultados y detalle en [ARCHITECTURE.md](ARCHITECTURE.md), sección 13.

## Limitaciones

- Solo UEFI.
- Raíz en ext4; sin btrfs, swap ni multilib.
- Con LUKS se cifra solo la raíz: un `/home` en otra partición queda sin cifrar.
- El camino interactivo completo (TUI → instalación → shell del chroot) se probó en partes: la
  instalación real en VM es la de `--headless`, que usa el mismo plan y el mismo ejecutor.

## Nota sobre las credenciales de prueba

Los archivos `vm/answers/*.json` contienen una contraseña de prueba falsa, usada
solo para la VM descartable.

## Licencia

MIT. Ver [LICENSE](LICENSE).
