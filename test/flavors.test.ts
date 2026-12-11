import assert from "node:assert/strict"
import { test } from "node:test"
import { effectiveRepos, findFlavor, loadFlavors, parseFlavor, usesOfficialFallback, validateFlavor } from "../src/flavors.ts"

test("todos los perfiles de flavors/ cargan y validan", () => {
  const flavors = loadFlavors()
  assert.deepEqual(
    flavors.map((f) => f.id),
    ["arch", "cachyos", "omarchy", "endeavouros"],
  )
  for (const flavor of flavors) {
    assert.deepEqual(validateFlavor(flavor), [], flavor.id)
  }
})

test("Arch no tiene repos propios y es el respaldo", () => {
  const flavors = loadFlavors()
  assert.equal(usesOfficialFallback(findFlavor(flavors, "arch")), true)
  assert.equal(findFlavor(flavors, "no-existe").id, "arch")
})

test("CachyOS filtra repos por nivel de CPU", () => {
  const cachy = findFlavor(loadFlavors(), "cachyos")
  assert.equal(cachy.kernel.package, "linux-cachyos")
  const names = (level: string) => effectiveRepos(cachy, level).map((r) => r.name)
  assert.deepEqual(names("v3"), ["cachyos-v3", "cachyos-core-v3", "cachyos-extra-v3", "cachyos"])
  assert.deepEqual(names("v4"), ["cachyos-v4", "cachyos-core-v4", "cachyos-extra-v4", "cachyos"])
  assert.deepEqual(names("v1"), [])
  assert.deepEqual(names("v2"), [])
  assert.equal(cachy.cpuLevels?.v1, undefined)
  assert.equal(cachy.architecture, "auto")
  assert.equal(cachy.placement, "before-core")
})

test("placement por flavor y campos nuevos", () => {
  const flavors = loadFlavors()
  const by = (id: string) => findFlavor(flavors, id)
  assert.equal(by("omarchy").placement, "end")
  assert.equal(by("endeavouros").placement, "end")
  assert.equal(by("endeavouros").repos[0]!.sigLevel, "PackageRequired")
  assert.equal(by("omarchy").archMirrorOverride?.enabled, false)
  assert.ok(by("omarchy").channels?.edge.includes("/edge/"))
  assert.ok(by("cachyos").bootstrap?.packages.includes("pacman"))
})

test("la validacion exige placement y revisa bootstrap y architecture", () => {
  const base = JSON.parse(JSON.stringify(findFlavor(loadFlavors(), "cachyos")))
  delete base.placement
  assert.match(validateFlavor(base).join(), /placement/)
  base.placement = "end"
  base.bootstrap = { mirrorDir: "x", packages: [] }
  assert.match(validateFlavor(base).join(), /https/)
  base.bootstrap = { packages: ["a"] }
  assert.match(validateFlavor(base).join(), /bootstrap/)
  base.bootstrap = undefined
  base.architecture = { v3: "x86_64" }
  assert.match(validateFlavor(base).join(), /architecture/)
})

test("la validacion detecta perfiles rotos", () => {
  assert.ok(validateFlavor({}).length > 0)
  assert.ok(validateFlavor(null).length > 0)
  const base = JSON.parse(JSON.stringify(findFlavor(loadFlavors(), "cachyos")))
  base.cpuLevels.v3 = ["no-existe"]
  assert.match(validateFlavor(base).join(), /repo inexistente/)
  base.repos[0] = { name: "x" }
  assert.match(validateFlavor(base).join(), /include|server/)
  assert.throws(() => parseFlavor("{no json", "roto.json"), /roto\.json/)
})
