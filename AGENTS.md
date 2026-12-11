# AGENTS.md

Guía para agentes de código y colaboradores de `oarpy/oarpy-installer`. Antes de
cambiar algo, leé [README.md](README.md), [ARCHITECTURE.md](ARCHITECTURE.md) y
[vm/README.md](vm/README.md).

## Commits y PRs (regla obligatoria)

- No mencionar a Claude, Anthropic ni ninguna IA o herramienta de IA en commits,
  mensajes de PR, código o docs.
- Sin trailers `Co-Authored-By` de IA ni leyendas tipo "Generated with ...".
- El autor de los commits es la identidad git del mantenedor; no inventar autores.
- Mensajes de commit en español, en imperativo, primera línea de hasta 72 caracteres.

## Seguridad (no negociable)

- El instalador **instala de verdad**: no hay modo simulación. Nunca ejecutar `./oarpy` fuera de la
  ISO live; para probar se usa la VM (`vm/run.sh`), que solo ve las imágenes de `vm/disks`.
- Nunca debilitar ni saltear las puertas de `lib/gates.sh`. Ante un falso positivo dentro de la VM,
  corregir la detección puntual y agregar un test. Nada de variables de entorno ni flags que las
  apaguen: la vista previa de `tools/screenshots.sh` las reemplaza solo en un lanzador temporal de
  prueba, con un ejecutor que no ejecuta nada.
- La puerta 5 (confirmar lo que se borra) la cumple el usuario escribiendo el destino en la TUI, o
  `OARPY_I_KNOW_THIS_WIPES` en `--headless` (los discos virtio de la VM pasan).
- La contraseña viaja solo por stdin (`PLAN_SECRET`): nunca en comandos, argv, logs ni salida.
- `lib/plan.sh` solo construye strings; no ejecuta nada.
- No usar sudo en el host y no tocar discos del host: la VM solo ve `vm/disks`.

## Flavors y repos

- Cada dato de repos, claves y mirrors debe venir de una fuente oficial, citada en
  `notes` del JSON del flavor (`flavors/*.json`) y en ARCHITECTURE.md sección 11.
- Lo no confirmado se marca "No confirmado". Nunca inventar URLs ni fingerprints.
- No hardcodear versiones de paquetes de bootstrap: se resuelven desde el listado del
  mirror.
- Omarchy: solo su repo; nunca `omarchy` ni `omarchy-settings` como paquetes.

## Cómo verificar un cambio

No declarar que algo funciona sin evidencia (salida real de los comandos).

| Cambio | Verificación |
| --- | --- |
| Cualquiera | `test/run.sh` (incluye shellcheck de todo el proyecto) |
| Flavors o plan de repos | `tools/repo-check.sh` (red, sin root) |
| Plan de instalación o particiones | `vm/run.sh matrix` y los casos base (`vm/run.sh all`); al terminar, `vm/run.sh clean` |
| TUI | `tools/screenshots.sh` y mirar las capturas |
| `install.sh` | `test/run.sh install-sh` y `vm/run.sh curl-arch` |
| Logo | `tools/avatar.sh` y `tools/screenshots.sh` |

Las pruebas de VM necesitan QEMU (con KVM, o TCG mucho más lento) y la ISO (`vm/fetch-iso.sh`); ver
`vm/README.md`.

## Convenciones de código

- Bash >= 5, `jq` y `gum`. Sin Node, npm ni paso de build. Todo pasa `shellcheck` (`.shellcheckrc`).
- Textos de UI y docs en español; identificadores en inglés.
- `lib/*.sh` solo definen funciones y constantes; cargarlos no ejecuta nada.
- El estado vive en variables `S_*` (`lib/state.sh`); el flavor cargado en `F_*`; el plan en `PLAN_*`.
  La TUI (`lib/ui.sh`) solo pregunta, valida con `state_validate` y actualiza el estado.
- Funciones que devuelven listas: una línea por elemento; campos con `\x1f` (no tabs: `read` colapsa
  tabs seguidos y un campo vacío correría a los demás).
- Sin subshells innecesarios en caminos calientes (`$(...)` dentro de bucles grandes).
- La lógica debe ser testeable con dependencias inyectadas: en los tests se redefinen las funciones
  `probe_*` (probe falso) y se usa `OARPY_RUNNER` con un runner falso, nunca el host real.

## Repositorio

- No commitear `tmp/`, `vm/cache/`, `vm/disks/` ni `vm/logs/` (ya están en `.gitignore`).
- Mantener al día ARCHITECTURE.md (pendientes, sección 11, sección 13) y los README con
  cada cambio.
- La contraseña de `vm/answers/*.json` es falsa y solo sirve para la VM descartable. No
  agregar secretos reales.
