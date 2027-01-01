import { describe, expect, it } from "vitest"

import { ruleWith } from "../sim/testing"
import { toBody } from "./body"
import { contentHash } from "./canonical"
import { CONTRACT_TYPES, STRATEGIES } from "./catalog"
import {
  type StrategyVersionRecord,
  versionRecord,
  type VersionWish,
} from "./record"

const STRATEGY = { id: "sample-strategy", contractTypeId: "test-15m" }
const body = toBody(ruleWith(), "test-15m")
const wish = (changes: Partial<VersionWish> = {}): VersionWish => ({
  body,
  name: "First",
  note: "Buys always.",
  parentVersionId: null,
  by: "tester",
  ...changes,
})

describe("versionRecord", () => {
  it("makes the first version out of a body, and the next one out of another", () => {
    const first = versionRecord(STRATEGY, null, wish())
    expect(first).toEqual({
      ok: true,
      version: {
        id: "sample-strategy@1",
        strategyId: "sample-strategy",
        n: 1,
        schemaVersion: 1,
        contentHash: contentHash(body),
        contractTypeId: "test-15m",
        minEngineVersion: 1,
        publishedTs: null,
        withdrawnTs: null,
        body,
        name: "First",
        note: "Buys always.",
        parentVersionId: null,
        by: "tester",
      },
    })
    if (!first.ok) throw new Error("no first version")
    expect(
      versionRecord(
        STRATEGY,
        first.version,
        wish({
          body: toBody(ruleWith({ cooldown: 30 }), "test-15m"),
          parentVersionId: "sample-strategy@1",
        })
      )
    ).toMatchObject({
      ok: true,
      version: {
        id: "sample-strategy@2",
        n: 2,
        parentVersionId: "sample-strategy@1",
      },
    })
    // The same body is no new version.
    expect(versionRecord(STRATEGY, first.version, wish())).toMatchObject({
      ok: false,
    })
  })

  it("numbers each version after the newest one, whatever it was made from", () => {
    let previous: StrategyVersionRecord | null = null
    for (const n of [1, 2, 3, 4]) {
      const made = versionRecord(
        STRATEGY,
        previous,
        wish({
          body: toBody(ruleWith({ cooldown: n }), "test-15m"),
          parentVersionId: n === 1 ? null : "sample-strategy@1",
        })
      )
      if (!made.ok) throw new Error(`no version ${String(n)}`)
      expect(made.version).toMatchObject({
        id: `sample-strategy@${String(n)}`,
        n,
      })
      previous = made.version
    }
  })

  it("refuses a body that is not one, that has a size or that trades something else", () => {
    const fields = (input: unknown) => {
      const made = versionRecord(STRATEGY, null, wish({ body: input }))
      return made.ok ? [] : made.problems.map(({ field }) => field)
    }
    expect(fields(body)).toEqual([])
    expect(fields("text")).toEqual([""])
    expect(fields({ ...body, schemaVersion: 99 })).toEqual(["schemaVersion"])
    expect(
      fields({ ...body, size: { kind: "contracts", contracts: 1 } })
    ).toEqual(["size"])
    expect(fields({ ...body, contractTypeId: "test-1h" })).toEqual([
      "contractTypeId",
    ])
  })

  it("takes every version of the catalog, with the id and the hash that it has", () => {
    for (const { id, versions } of STRATEGIES)
      for (const { rule, hash, n } of versions) {
        const contractTypeId = CONTRACT_TYPES[rule.market]
        const made = versionRecord(
          { id, contractTypeId },
          null,
          wish({ body: toBody(rule, contractTypeId) })
        )
        expect(made, `${id}@${n}`).toMatchObject({
          ok: true,
          version: { strategyId: id, contentHash: hash },
        })
      }
  })
})
