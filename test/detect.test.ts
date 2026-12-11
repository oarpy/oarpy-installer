import assert from "node:assert/strict"
import { test } from "node:test"
import { cpuLevelFromCpuinfo, cpuLevelFromFlags, levelSupported, parseCpuinfo, parseLsblk, ucodePackage } from "../src/detect.ts"

const V2 = "fpu sse sse2 cx16 lahf_lm popcnt sse4_1 sse4_2 ssse3"
const V3 = `${V2} avx avx2 bmi1 bmi2 f16c fma abm movbe xsave`
const V4 = `${V3} avx512f avx512bw avx512cd avx512dq avx512vl`

test("nivel de CPU a partir de flags", () => {
  assert.equal(cpuLevelFromFlags("fpu sse sse2"), "v1")
  assert.equal(cpuLevelFromFlags(V2), "v2")
  assert.equal(cpuLevelFromFlags(V3), "v3")
  assert.equal(cpuLevelFromFlags(V4), "v4")
  assert.equal(cpuLevelFromFlags(V4.split(" ")), "v4")
})

test("v3 exige todos los flags: sin movbe sigue siendo v2", () => {
  assert.equal(cpuLevelFromFlags(V3.replace(" movbe", "")), "v2")
  assert.equal(cpuLevelFromFlags(V4.replace(" avx512vl", "")), "v3")
})

test("znver4 solo para AMD Zen 4/5 con avx512_bf16", () => {
  const zen4 = `${V4} avx512_bf16`
  assert.equal(cpuLevelFromFlags(zen4, { vendor: "AuthenticAMD", family: 25 }), "znver4")
  assert.equal(cpuLevelFromFlags(zen4, { vendor: "AuthenticAMD", family: 26 }), "znver4")
  assert.equal(cpuLevelFromFlags(zen4, { vendor: "GenuineIntel", family: 6 }), "v4")
  assert.equal(cpuLevelFromFlags(V4, { vendor: "AuthenticAMD", family: 25 }), "v4")
  assert.equal(cpuLevelFromFlags(V3, { vendor: "AuthenticAMD", family: 23 }), "v3")
})

test("parseCpuinfo y deteccion desde texto de /proc/cpuinfo", () => {
  const text = `processor\t: 0\nvendor_id\t: AuthenticAMD\ncpu family\t: 25\nmodel\t\t: 97\nmodel name\t: AMD Ryzen 7 7700X\nflags\t\t: ${V4} avx512_bf16\n`
  const info = parseCpuinfo(text)
  assert.equal(info.vendor, "AuthenticAMD")
  assert.equal(info.family, 25)
  assert.equal(cpuLevelFromCpuinfo(text).level, "znver4")
  assert.equal(ucodePackage(info.vendor), "amd-ucode")
  assert.equal(ucodePackage("GenuineIntel"), "intel-ucode")
})

test("un nivel elegido solo es seguro si la CPU lo cumple", () => {
  assert.equal(levelSupported("v3", "v4"), true)
  assert.equal(levelSupported("v4", "v3"), false)
  assert.equal(levelSupported("znver4", "v4"), false)
  assert.equal(levelSupported("v1", "v1"), true)
})

test("parseLsblk deja solo discos", () => {
  const json = JSON.stringify({
    blockdevices: [
      { name: "sda", size: "100G", model: "Disco  ", type: "disk" },
      { name: "loop0", size: "1G", model: null, type: "loop" },
      { name: "sr0", size: "1G", model: "DVD", type: "rom" },
    ],
  })
  assert.deepEqual(parseLsblk(json), [{ name: "sda", path: "/dev/sda", size: "100G", model: "Disco" }])
})
