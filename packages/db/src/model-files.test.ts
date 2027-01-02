import { createHash } from "node:crypto"

import { canonicalModelText, modelHash } from "@ktrader/core/models/model"
import type { VariableModel } from "@ktrader/core/models/model"
import { EXAMPLE } from "@ktrader/core/models/testing"
import { describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import { listModelFiles, readModelFile, saveModelFile } from "./model-files"

const HASH = modelHash(EXAMPLE)
const NAME = `variables/models/${HASH}.json`
const STAMP = `variables/model-stamps/${HASH}.json`
const NOW = Date.UTC(2027, 0, 2)
const other: VariableModel = { ...EXAMPLE, asset: "KXOTHER15M" }

const textOf = async (store: DocumentStore, name: string) => {
  const found = await store.read(name)
  return found && new TextDecoder().decode(found.body)
}
const sha = (text: string) => createHash("sha256").update(text).digest("hex")
const etags = async (store: DocumentStore) => (await store.list("")).documents

describe("saveModelFile", () => {
  it("writes the canonical text under the hash", async () => {
    const store = memoryStore()
    expect(await saveModelFile(store, EXAMPLE, NOW)).toEqual({
      saved: true,
      hash: HASH,
      added: true,
    })
    expect(await textOf(store, NAME)).toBe(canonicalModelText(EXAMPLE))
    expect(await readModelFile(store, HASH)).toEqual({
      ok: true,
      model: EXAMPLE,
    })
  })

  it("changes nothing for the same model again", async () => {
    const store = memoryStore()
    await saveModelFile(store, EXAMPLE, NOW)
    const before = await etags(store)
    expect(await saveModelFile(store, { ...EXAMPLE }, NOW + 1)).toEqual({
      saved: true,
      hash: HASH,
      added: false,
    })
    expect(await etags(store)).toEqual(before)
    expect(await textOf(store, STAMP)).toBe(`{"savedTs":${NOW}}`)
  })

  it("refuses and leaves alone something else under the name", async () => {
    const store = memoryStore()
    await store.write(NAME, canonicalModelText(other))
    const before = await etags(store)
    expect(await saveModelFile(store, EXAMPLE, NOW)).toEqual({
      saved: false,
      hash: HASH,
    })
    expect(await etags(store)).toEqual(before)
  })

  it("writes the time that an earlier save did not come to", async () => {
    const store = memoryStore()
    await store.write(NAME, canonicalModelText(EXAMPLE))
    await saveModelFile(store, EXAMPLE, NOW)
    expect(await textOf(store, STAMP)).toBe(`{"savedTs":${NOW}}`)
  })
})

describe("readModelFile tells what is wrong", () => {
  const read = async (name: string, body: string, hash: string) => {
    const store = memoryStore()
    await store.write(name, body)
    return readModelFile(store, hash)
  }

  it("missing: nothing under the hash, and no name but a hash is asked", async () => {
    const store = memoryStore()
    await store.write("variables/x.json", "{}")
    for (const hash of [HASH, "../x"])
      expect(await readModelFile(store, hash)).toEqual({
        ok: false,
        problem: "missing",
        message: `There is no model saved with the hash ${hash}.`,
      })
  })

  it.each([
    ["another model", canonicalModelText(other)],
    ["a cut text", canonicalModelText(EXAMPLE).slice(0, 40)],
    ["JSON that is no model", "{}"],
  ])("damaged: %s", async (_, body) => {
    expect(await read(NAME, body, HASH)).toMatchObject({
      problem: "damaged",
      message: expect.stringContaining("does not have this hash") as string,
    })
  })

  it.each([
    ["no JSON", "{"],
    ["not the canonical text", JSON.stringify(EXAMPLE, null, 2)],
  ])("damaged, although named by its bytes: %s", async (_, body) => {
    const hash = sha(body)
    expect(
      await read(`variables/models/${hash}.json`, body, hash)
    ).toMatchObject({ problem: "damaged" })
  })

  it("unreadable: whole, and this code takes no such model", async () => {
    const body = JSON.stringify({ schemaVersion: 2 })
    const hash = sha(body)
    expect(
      await read(`variables/models/${hash}.json`, body, hash)
    ).toMatchObject({
      problem: "unreadable",
      message: expect.stringContaining("schemaVersion: Has to be 1") as string,
    })
  })
})

describe("listModelFiles", () => {
  it("lists by prefix what is saved, page by page, with its time", async () => {
    const store = memoryStore()
    await saveModelFile(store, EXAMPLE, NOW)
    await saveModelFile(store, other, NOW + 1)
    // Beside them, and none of them.
    await store.write("variables/models/notes.json", "{}")
    await store.write("variables/tallies/a.json", "{}")
    const [low, high] = [HASH, modelHash(other)].sort()
    const first = await listModelFiles(store, { most: 1 })
    expect(first).toMatchObject({ total: 2, next: low })
    const second = await listModelFiles(store, { most: 1, after: low })
    expect(second).toMatchObject({ total: 2, next: null })
    expect([...first.models, ...second.models].map(({ hash }) => hash)).toEqual(
      [low, high]
    )
    expect(
      [...first.models, ...second.models].find(({ hash }) => hash === HASH)
    ).toEqual({
      hash: HASH,
      savedTs: NOW,
      asset: EXAMPLE.asset,
      base: EXAMPLE.base,
      inputs: EXAMPLE.form.inputs.length,
    })
  })

  it("shows a damaged one with its problem, and no time as null", async () => {
    const store = memoryStore()
    await store.write(NAME, "{}")
    expect((await listModelFiles(store, { most: 5 })).models).toMatchObject([
      { hash: HASH, savedTs: null, problem: "damaged" },
    ])
  })

  it("goes through every page of names", async () => {
    const whole = memoryStore()
    await saveModelFile(whole, EXAMPLE, NOW)
    await saveModelFile(whole, other, NOW)
    // A store that gives one name a page.
    const store: DocumentStore = {
      ...whole,
      async list(prefix, next) {
        const { documents } = await whole.list(prefix, null)
        const at = Number(next ?? 0)
        return {
          documents: documents.slice(at, at + 1),
          next: at + 1 < documents.length ? String(at + 1) : null,
        }
      },
    }
    expect(await listModelFiles(store, { most: 5 })).toMatchObject({ total: 2 })
  })

  it.each([
    ["no JSON", "not"],
    ["no number", '{"savedTs":"then"}'],
  ])("lists one whose stamp holds %s, with no time", async (_, body) => {
    const store = memoryStore()
    await saveModelFile(store, EXAMPLE, NOW)
    const [stamp] = (await store.list("variables/model-stamps/")).documents
    await store.write(stamp?.name ?? "", body)
    expect((await listModelFiles(store, { most: 5 })).models).toMatchObject([
      { hash: HASH, savedTs: null, asset: EXAMPLE.asset },
    ])
  })
})
