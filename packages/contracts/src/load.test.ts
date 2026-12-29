import { describe, expect, it } from "vitest"

import { loadContracts, packageNames } from "./load"
import type { ImportModule } from "./load"
import { contracts as sample } from "./sample"

const PRIVATE = "@someone/contracts"

const missing = (name: string): Error =>
  Object.assign(
    new Error(`Cannot find package '${name}' imported from /app/load.ts`),
    { code: "ERR_MODULE_NOT_FOUND" }
  )
const fails =
  (error: Error): ImportModule =>
  () =>
    Promise.reject(error)

describe("packageNames", () => {
  it("reads a list and names each package once", () => {
    expect(packageNames(" @a/b, @c/d ,,@a/b")).toEqual(["@a/b", "@c/d"])
    expect(packageNames("")).toEqual([])
    expect(packageNames(undefined)).toEqual([])
  })
})

describe("loadContracts", () => {
  it("loads the sample by its name, like the engine and the bot do", async () => {
    const registry = await loadContracts(["@ktrader/contracts/sample"])
    expect(registry.contractTypes.map(({ id }) => id)).toEqual([
      "sample-btc-15m",
    ])
    expect(registry.strategiesOf("sample-btc-15m")).toHaveLength(1)
  })

  it("does not start without a package", async () => {
    await expect(loadContracts([])).rejects.toThrow(
      "CONTRACT_PACKAGES is not set."
    )
  })

  it("names every package that is missing", async () => {
    const load = loadContracts(["@a/one", PRIVATE], (name) =>
      Promise.reject(missing(name))
    )
    await expect(load).rejects.toMatchObject({
      problems: [
        "CONTRACT_PACKAGES names @a/one, which is not installed here.",
        `CONTRACT_PACKAGES names ${PRIVATE}, which is not installed here.`,
      ],
    })
  })

  it("does not call a package missing when only something inside it is", async () => {
    await expect(
      loadContracts([PRIVATE], fails(missing("something-else")))
    ).rejects.toThrow(`The package ${PRIVATE} could not be loaded.`)
    await expect(
      loadContracts([PRIVATE], fails(new Error("It broke.")))
    ).rejects.toThrow(`The package ${PRIVATE} could not be loaded. It broke.`)
  })

  it("refuses a package with another shape", async () => {
    await expect(
      loadContracts([PRIVATE], () => Promise.resolve({ default: sample }))
    ).rejects.toThrow(
      `The package ${PRIVATE} cannot be used. It has no export named "contracts".`
    )
  })

  it("refuses two packages with the same contract type", async () => {
    await expect(
      loadContracts([PRIVATE, "@a/one"], () =>
        Promise.resolve({ contracts: sample })
      )
    ).rejects.toThrow("Two contract types have the id sample-btc-15m.")
  })

  it.each([
    "./file.js",
    "/etc/file.js",
    "node:fs",
    "data:text/javascript,1",
    "fs",
    "@a/../b",
  ])("never loads %s", async (name) => {
    await expect(
      loadContracts([name], () => Promise.resolve({ contracts: sample }))
    ).rejects.toThrow("which is not the name of a package")
  })
})
