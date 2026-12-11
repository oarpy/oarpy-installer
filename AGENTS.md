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

- El modo por defecto es **simulación** (dry-run). Nunca ejecutar `--real` fuera de la
  VM de pruebas.
- Nunca debilitar ni saltear las puertas de `src/real/gates.ts`. Ante un falso positivo
  dentro de la VM, corregir la detección puntual y agregar un test.
- La contraseña viaja solo por stdin (`stdinSecret`): nunca en comandos, logs ni salida.
- `src/plan.ts` solo construye strings; no ejecuta nada.
- En modo simulación el único proceso permitido es `lsblk`, de solo lectura.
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
| Cualquiera | `npm test` |
| Flavors o plan de repos | `npm run repo-check` (red, sin root) |
| Plan de instalación | `node vm/run.ts matrix` y los casos base (`node vm/run.ts all`); al terminar, `node vm/run.ts clean` |
| UI | `npm run screenshots` |
| `install.sh` | `npm test` (`test/install-sh.test.ts`, sin red) y `node vm/run.ts curl-arch` |

Las pruebas de VM necesitan QEMU/KVM y la ISO (`vm/fetch-iso.sh`); ver `vm/README.md`.

## Convenciones de código

- TypeScript ejecutado directo por Node >= 24, con `"type": "module"`. Sin paso de build.
- Textos de UI y docs en español; identificadores en inglés.
- Reglas de `tui`:
  - el estado vive fuera de `view`;
  - las props controladas (`value`) se actualizan en `onValueChange`;
  - llamar a `redraw` tras cambios asíncronos (timers, promesas, `onSubmit`);
  - usar `widthOf`/`truncate`/`wrap` en vez de `.length` para anchos;
  - `id` estables: un componente que se deja de dibujar pierde su estado.
- La lógica pura debe ser testeable con dependencias inyectadas: en los tests se usan
  probes y runners falsos (ver `GateProbe` y el ejecutor), nunca el host real.

## Repositorio

- No commitear `node_modules/`, `tmp/`, `vm/cache/`, `vm/disks/` ni `vm/logs/` (ya están
  en `.gitignore`).
- Mantener al día ARCHITECTURE.md (pendientes, sección 11, sección 13) y los README con
  cada cambio.
- La contraseña de `vm/answers/*.json` es falsa y solo sirve para la VM descartable. No
  agregar secretos reales.
