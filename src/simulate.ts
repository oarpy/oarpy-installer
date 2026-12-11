// Instalacion SIMULADA: avanza por el plan con un reloj y llena un log. No ejecuta nada.
import { displayCommand, PHASE_LABELS, type PlanStep } from "./plan.ts"

export const SIM_STEP_MS = 250

export interface Simulation {
  plan: PlanStep[]
  completed: number
  carryMs: number
  log: string[]
  done: boolean
}

export function createSimulation(plan: PlanStep[]): Simulation {
  return {
    plan,
    completed: 0,
    carryMs: 0,
    log: ["Modo simulación: no se ejecuta ningún comando."],
    done: plan.length === 0,
  }
}

/** Avanza el reloj; cada SIM_STEP_MS completa un paso del plan. */
export function advanceSimulation(sim: Simulation, deltaMs: number): void {
  if (sim.done) return
  sim.carryMs += deltaMs
  while (sim.carryMs >= SIM_STEP_MS && !sim.done) {
    sim.carryMs -= SIM_STEP_MS
    completeStep(sim)
  }
}

export function completeStep(sim: Simulation): void {
  const step = sim.plan[sim.completed]
  if (!step) {
    sim.done = true
    return
  }
  const previous = sim.plan[sim.completed - 1]
  if (!previous || previous.phase !== step.phase) {
    sim.log.push(`== ${PHASE_LABELS[step.phase]} ==`)
  }
  sim.completed++
  sim.log.push(`[${sim.completed}/${sim.plan.length}] ${step.description}`)
  sim.log.push(`  $ ${displayCommand(step)}`)
  if (sim.completed >= sim.plan.length) {
    sim.done = true
    sim.log.push("Simulación terminada. No se tocó ningún disco.")
  }
}

export function progressOf(sim: Simulation): number {
  return sim.plan.length === 0 ? 1 : sim.completed / sim.plan.length
}
