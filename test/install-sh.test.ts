import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { copyFileSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

const ROOT = fileURLToPath(new URL("..", import.meta.url))
const SCRIPT = join(ROOT, "install.sh")

// Sin red: OARPY_SRC usa este checkout y OARPY_SKIP_NPM evita npm ci (node_modules ya existe).
function run(args: string[], cwd: string) {
  return spawnSync("bash", [SCRIPT, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, OARPY_SRC: ROOT, OARPY_SKIP_NPM: "1" },
  })
}

test("install.sh: sintaxis valida", () => {
  const r = spawnSync("bash", ["-n", SCRIPT], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stderr)
})

test("install.sh: shellcheck limpio (si esta instalado)", (t) => {
  if (spawnSync("shellcheck", ["--version"]).error) return t.skip("shellcheck no instalado")
  const r = spawnSync("shellcheck", [SCRIPT], { encoding: "utf8" })
  assert.equal(r.status, 0, r.stdout)
})

test("install.sh: dry-run headless desde otro cwd con ruta relativa", () => {
  const cwd = mkdtempSync(join(tmpdir(), "oarpy-cwd-"))
  try {
    copyFileSync(join(ROOT, "vm/answers/arch.json"), join(cwd, "a.json"))
    const r = run(["--headless", "--answers", "a.json"], cwd)
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /^\[oarpy\] /m)
    assert.ok(r.stdout.length > 0, "debe imprimir el plan")
    assert.match(r.stdout, /pacstrap/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("install.sh: --real fuera del ISO live se rechaza (puerta 1, salida 2)", () => {
  const cwd = mkdtempSync(join(tmpdir(), "oarpy-cwd-"))
  try {
    copyFileSync(join(ROOT, "vm/answers/arch.json"), join(cwd, "a.json"))
    const r = run(["--real", "--headless", "--answers", "a.json"], cwd)
    assert.equal(r.status, 2)
    assert.match(r.stderr + r.stdout, /PUERTA DE SEGURIDAD 1/)
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

test("install.sh: OARPY_SRC invalido falla con 1", () => {
  const r = spawnSync("bash", [SCRIPT], {
    encoding: "utf8",
    env: { ...process.env, OARPY_SRC: "/nonexistent-oarpy" },
  })
  assert.equal(r.status, 1)
  assert.match(r.stderr, /OARPY_SRC/)
})
