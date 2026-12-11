import { createTestApp } from "tui"
import type { Disk } from "../src/detect.ts"
import { STEP } from "../src/state.ts"
import { theme } from "../src/theme.ts"
import { createWizard } from "../src/wizard.ts"

export const TEST_DISKS: Disk[] = [
  { name: "nvme0n1", path: "/dev/nvme0n1", size: "476.9G", model: "Samsung SSD 980" },
  { name: "sda", path: "/dev/sda", size: "931.5G", model: "WDC WD10EZEX" },
]

export function makeApp(columns = 80, rows = 24, cpu: "v1" | "v2" | "v3" | "v4" | "znver4" = "v3") {
  const wizard = createWizard({
    disks: TEST_DISKS,
    cpu: { level: cpu, vendor: "AuthenticAMD", detected: true },
  })
  const app = createTestApp({ columns, rows, theme, view: wizard.view, keys: wizard.keys })
  return { app, wizard }
}

export const screenText = (app: { screen: () => string[] }) => app.screen().join("\n")

/** Recorre el asistente eligiendo CachyOS hasta llegar al paso indicado. */
export function walkTo(app: ReturnType<typeof makeApp>["app"], target: number): void {
  const actions: Record<number, () => void> = {
    [STEP.welcome]: () => app.press("right"),
    [STEP.language]: () => app.press("right"),
    // El filtro de texto consume las flechas: ahi avanza Enter.
    [STEP.timezone]: () => app.press("enter"),
    [STEP.disk]: () => app.press("right"),
    [STEP.user]: () => {
      app.type("ana")
      app.press("tab")
      app.press("tab")
      app.type("secreto1")
      app.press("tab")
      app.type("secreto1")
      app.press("enter")
    },
    [STEP.flavor]: () => {
      app.press("down") // CachyOS
      app.press("right")
    },
    [STEP.repos]: () => app.press("right"),
    [STEP.packages]: () => app.press("right"),
  }
  for (let step = 0; step < target; step++) actions[step]?.()
}
