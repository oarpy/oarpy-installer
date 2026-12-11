// Capturas PNG a color de la TUI sin terminal real: celdas del test app -> SVG -> PNG (magick).
import { execFileSync } from "node:child_process"
import { mkdirSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { STEP } from "../src/state.ts"
import { makeApp, walkTo } from "./helpers.ts"

const COLS = 120
const ROWS = 36
const CW = 9.6
const CH = 20
const PAD = 16
const FONT = "JetBrainsMono Nerd Font Mono"
const FONT_SIZE = 16

// Tokyo Night: fg/bg y los 16 colores ANSI.
const FG = "#c0caf5"
const TERM_BG = "#1a1b26"
const ANSI16 = [
  "#15161e", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#a9b1d6",
  "#414868", "#f7768e", "#9ece6a", "#e0af68", "#7aa2f7", "#bb9af7", "#7dcfff", "#c0caf5",
]

function paletteColor(index: number): string {
  if (index < 16) return ANSI16[index]!
  if (index >= 232) {
    const v = 8 + (index - 232) * 10
    return `rgb(${v},${v},${v})`
  }
  const n = index - 16
  const lv = (c: number) => (c === 0 ? 0 : 55 + c * 40)
  return `rgb(${lv(Math.floor(n / 36))},${lv(Math.floor(n / 6) % 6)},${lv(n % 6)})`
}

const resolve = (c: string | number, fallback: string): string =>
  c === "default" ? fallback : typeof c === "number" ? paletteColor(c) : c

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")

type App = ReturnType<typeof makeApp>["app"]

function toSvg(app: App): string {
  // La ventana usa el fondo que pinta la app (celda 0,0): el margen no desentona.
  const BG = resolve(app.cell(0, 0).bg, TERM_BG)
  const W = COLS * CW + PAD * 2
  const H = ROWS * CH + PAD * 2
  const bgs: string[] = []
  const texts: string[] = []
  for (let y = 0; y < ROWS; y++) {
    let run: { x: number; w: number; bg: string } | null = null
    const flush = () => {
      if (run && run.bg !== BG) {
        bgs.push(`<rect x="${(PAD + run.x * CW).toFixed(2)}" y="${PAD + y * CH}" width="${(run.w * CW).toFixed(2)}" height="${CH}" fill="${run.bg}"/>`)
      }
      run = null
    }
    // Texto: una corrida por mismo estilo; cada glifo va en su columna exacta (textLength por corrida).
    let tr: { x: number; cols: number; chars: string; fg: string; bold: boolean; italic: boolean; under: boolean; dim: boolean } | null = null
    const flushT = () => {
      if (tr && tr.chars.trim() !== "") {
        const attrs = [
          `fill="${tr.fg}"`,
          tr.bold ? 'font-weight="bold"' : "",
          tr.italic ? 'font-style="italic"' : "",
          tr.under ? 'text-decoration="underline"' : "",
          tr.dim ? 'opacity="0.6"' : "",
        ].filter(Boolean).join(" ")
        texts.push(`<text x="${(PAD + tr.x * CW).toFixed(2)}" y="${PAD + y * CH + 15}" ${attrs} textLength="${(tr.cols * CW).toFixed(2)}" lengthAdjust="spacing" xml:space="preserve">${esc(tr.chars)}</text>`)
      }
      tr = null
    }
    for (let x = 0; x < COLS; x++) {
      const c = app.cell(x, y)
      let fg = resolve(c.fg, FG)
      let bg = resolve(c.bg, BG)
      if (c.inverse) [fg, bg] = [bg, fg]
      if (run && run.bg === bg) run.w++
      else {
        flush()
        run = { x, w: 1, bg }
      }
      if (c.text === "") {
        if (tr) tr.cols++ // mitad derecha de un caracter ancho
        continue
      }
      const ch = c.text
      // Los glifos de caja/bloque se dibujan solos en su celda; el resto se agrupa por estilo.
      if (tr && tr.fg === fg && tr.bold === c.bold && tr.italic === c.italic && tr.under === c.underline && tr.dim === c.dim) {
        // Un caracter ancho rompe el textLength por corrida: se aísla.
        if (ch.length > 0 && [...ch].length === 1 && !isWide(ch) && !tr.chars.includes("\u0000")) {
          tr.chars += ch
          tr.cols++
          continue
        }
      }
      flushT()
      tr = { x, cols: 1, chars: ch, fg, bold: c.bold, italic: c.italic, under: c.underline, dim: c.dim }
      if (isWide(ch)) {
        flushT()
        continue
      }
    }
    flush()
    flushT()
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
<style>text{font-family:'${FONT}',monospace;font-size:${FONT_SIZE}px;white-space:pre}</style>
<rect width="${W}" height="${H}" rx="10" fill="${BG}"/>
${bgs.join("\n")}
${texts.join("\n")}
</svg>`
}

// Ancho 2 aproximado (CJK, emoji): el resto de lo que dibuja la app es de 1 columna.
function isWide(ch: string): boolean {
  const cp = ch.codePointAt(0)!
  return (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf) || (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0x1f300 && cp <= 0x1faff)
}

const here = dirname(fileURLToPath(import.meta.url))
const out = join(here, "..", "screenshots")
mkdirSync(join(out, "svg"), { recursive: true })

function save(name: string, app: App): void {
  const svgPath = join(out, "svg", `${name}.svg`)
  writeFileSync(svgPath, toSvg(app))
  execFileSync("magick", ["-density", "192", "-background", "none", svgPath, join(out, `${name}.png`)])
  console.log(`screenshots/${name}.png`)
}

const fresh = () => makeApp(COLS, ROWS)

function userFields(app: App, confirm: string): void {
  app.type("ana")
  app.press("tab")
  app.press("tab")
  app.type("secreto1")
  app.press("tab")
  app.type(confirm)
}

{
  const { app } = fresh()
  walkTo(app, STEP.welcome)
  save("01-bienvenida", app)
}
{
  const { app } = fresh()
  walkTo(app, STEP.disk)
  save("02-disco", app)
}
{
  const { app } = fresh()
  walkTo(app, STEP.user)
  userFields(app, "secreto1")
  save("03-usuario", app)
}
{
  const { app } = fresh()
  walkTo(app, STEP.user)
  userFields(app, "otra")
  app.press("enter")
  save("04-usuario-error", app)
}
{
  const { app } = fresh()
  walkTo(app, STEP.flavor)
  app.press("down") // CachyOS
  save("05-flavor", app)
}
for (const [n, name, step] of [
  ["06", "repositorios", STEP.repos],
  ["07", "paquetes", STEP.packages],
  ["08", "resumen", STEP.summary],
] as const) {
  const { app } = fresh()
  walkTo(app, step)
  save(`${n}-${name}`, app)
}
{
  // El final del plan: shell en el chroot y cierre.
  const { app } = fresh()
  walkTo(app, STEP.summary)
  app.press("end")
  save("09-resumen-final", app)
}
{
  const { app, wizard } = fresh()
  walkTo(app, STEP.summary)
  app.press("enter")
  const sim = wizard.state.sim!
  const half = Math.floor(sim.plan.length / 2)
  while (sim.completed < half) app.advance(100)
  save("10-instalacion", app)
  while (!sim.done) app.advance(100)
  app.press("enter")
  save("11-listo", app)
}
