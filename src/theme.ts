import { defaultTheme, type StyleInput, type Theme } from "tui"

export const ACCENT = "#1793d1"

export const colors = {
  background: "#0e1218",
  raised: "#161c25",
  field: "#222b37",
  text: "#c9d1d9",
  muted: "#8b949e",
  success: "#3fb950",
  danger: "#f85149",
  warning: "#d29922",
}

const onRaised = (style: StyleInput): StyleInput => ({ bg: colors.raised, ...style })

/** Estilos para dibujar texto en cada superficie (un texto reemplaza el fondo, asi que lo llevan). */
export const surface = {
  background: { bg: colors.background, fg: colors.text } satisfies StyleInput,
  raised: { bg: colors.raised, fg: colors.text } satisfies StyleInput,
}

export const style = {
  title: { bg: colors.background, fg: ACCENT, bold: true } satisfies StyleInput,
  barText: { bg: colors.background, fg: colors.muted } satisfies StyleInput,
  barKey: { bg: colors.background, fg: ACCENT, bold: true } satisfies StyleInput,
  sideText: { bg: colors.raised, fg: colors.muted } satisfies StyleInput,
  sideCurrent: { bg: ACCENT, fg: "#0b0f14", bold: true } satisfies StyleInput,
  sideDone: { bg: colors.raised, fg: colors.success } satisfies StyleInput,
  heading: { bg: colors.raised, fg: colors.text, bold: true } satisfies StyleInput,
  text: { bg: colors.raised, fg: colors.text } satisfies StyleInput,
  muted: { bg: colors.raised, fg: colors.muted } satisfies StyleInput,
  accent: { bg: colors.raised, fg: ACCENT, bold: true } satisfies StyleInput,
  success: { bg: colors.raised, fg: colors.success, bold: true } satisfies StyleInput,
  danger: { bg: colors.raised, fg: colors.danger, bold: true } satisfies StyleInput,
  warning: { bg: colors.raised, fg: colors.warning, bold: true } satisfies StyleInput,
  overlay: { bg: "#21262d", fg: "#f0f6fc" } satisfies StyleInput,
}

export const theme: Theme = {
  ...defaultTheme,
  primary: onRaised({ fg: ACCENT, bold: true }),
  success: onRaised({ fg: colors.success, bold: true }),
  destructive: onRaised({ fg: colors.danger, bold: true }),
  muted: onRaised({ fg: colors.muted }),
  highlight: { bg: ACCENT, fg: "#0b0f14", bold: true },
  selected: onRaised({ fg: ACCENT, bold: true }),
  heading: onRaised({ fg: colors.text, bold: true }),
  border: onRaised({ fg: "#30363d" }),
  focusBorder: onRaised({ fg: ACCENT }),
  surface: { bg: colors.field },
}
