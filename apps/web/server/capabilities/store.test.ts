import {
  ask,
  type Approvals,
  FILED_AT_ONCE,
  settle,
  take,
} from "@ktrader/capabilities/approval"
import { type DocumentStore, memoryStore } from "@ktrader/db"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { NOW, OWNER } from "../testing/tools"

import {
  changeApprovals,
  type ChangesPage,
  fileOld,
  readApprovals,
  readChanges,
} from "./store"

const LIST = "agent/owner/approvals.json"
const RECORD = "agent/owner/changes/"

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})

/** Adds changes that an agent made, one a second, from `from` on. */
async function make(from: number, count: number): Promise<void> {
  await changeApprovals(store, OWNER, (saved) => {
    let list: Approvals = saved
    for (let n = from; n < from + count; n++) {
      const id = `change-${String(n)}`
      const now = NOW + n * 1_000
      list = ask(list, {
        id,
        capability: "bot_stop",
        input: { side: "paper" },
        summary: `Change ${String(n)}.`,
        details: [],
        via: "cli",
        conversation: null,
        askedTs: now,
      })
      list = take(list, id, { claim: id, now }) ?? []
      list = settle(list, id, { claim: id, ok: true, outcome: "Done." })
    }
    return list
  })
}
const numbers = (from: number, count: number): string[] =>
  Array.from({ length: count }, (_, n) => `change-${String(from + n)}`)
const onList = async (): Promise<string[]> =>
  (await readApprovals(store, OWNER)).map(({ id }) => id)
const pages = async (): Promise<string[]> =>
  (await store.list(RECORD)).documents.map(({ name }) => name)

/** What a reader calls the page that is stored as `document`. */
const nameOf = (document: string): string =>
  document.slice(RECORD.length).replace(/\.json$/, "")

/** Walks from the list back to the first page, as a reader does. */
async function readAll(): Promise<string[][]> {
  const read: string[][] = []
  let page: string | null = null
  do {
    const found: ChangesPage | null = await readChanges(store, OWNER, page)
    if (found === null) throw new Error(`There is no page ${String(page)}.`)
    read.push(found.approvals.map(({ id }) => id))
    page = found.older
  } while (page !== null)
  return read
}

describe("the record of older changes", () => {
  it("takes the oldest from the list, and is read back from there, newest page first", async () => {
    const count = 4 * FILED_AT_ONCE
    await make(0, count)
    for (let n = 0; n < 5; n++) await fileOld(store, OWNER, NOW)
    const ten = (page: number) => numbers(page * FILED_AT_ONCE, FILED_AT_ONCE)
    expect(await onList()).toEqual(ten(3))
    expect(await readAll()).toEqual([ten(3), ten(2), ten(1), ten(0)])
  })

  it("leaves a list alone that is not long", async () => {
    await make(0, 2 * FILED_AT_ONCE - 1)
    const before = await store.read(LIST)
    await fileOld(store, OWNER, NOW)
    expect(await pages()).toEqual([])
    expect((await store.read(LIST))?.etag).toBe(before?.etag)
    await fileOld(memoryStore(), OWNER, NOW)
  })

  it("has an entry in both places, never in none, when it stops half-way", async () => {
    await make(0, 2 * FILED_AT_ONCE)
    const swap = store.compareAndSwap.bind(store)
    const broken = vi
      .spyOn(store, "compareAndSwap")
      .mockImplementation((...sent) =>
        sent[0] === LIST
          ? Promise.reject(new Error("the process died"))
          : swap(...sent)
      )
    await expect(fileOld(store, OWNER, NOW)).rejects.toThrow("died")
    broken.mockRestore()
    expect(await onList()).toEqual(numbers(0, 2 * FILED_AT_ONCE))
    expect(await pages()).toHaveLength(1)
    // The next one goes on with the page that is there.
    await fileOld(store, OWNER, NOW)
    expect(await pages()).toHaveLength(1)
    expect((await readAll()).flat().sort()).toEqual(
      numbers(0, 2 * FILED_AT_ONCE).sort()
    )
  })

  it("keeps everything on the list when the page cannot be written", async () => {
    await make(0, 2 * FILED_AT_ONCE)
    vi.spyOn(store, "compareAndSwap").mockRejectedValue(new Error("no answer"))
    await expect(fileOld(store, OWNER, NOW)).rejects.toThrow("no answer")
    expect(await onList()).toEqual(numbers(0, 2 * FILED_AT_ONCE))
  })

  it("loses nothing and shows nothing twice when several do it at once", async () => {
    await make(0, 3 * FILED_AT_ONCE)
    await Promise.all(
      Array.from({ length: 6 }, () => fileOld(store, OWNER, NOW))
    )
    expect((await readAll()).flat().sort()).toEqual(
      numbers(0, 3 * FILED_AT_ONCE).sort()
    )
  })

  it("never writes a page again, and takes from the list only what is on it", async () => {
    await make(0, 2 * FILED_AT_ONCE)
    const list = (await store.read(LIST))?.body ?? ""
    await fileOld(store, OWNER, NOW)
    const [page = ""] = await pages()
    // As if another call had written this page with three entries and then died.
    const three = (await readChanges(store, OWNER, nameOf(page)))?.approvals
    const version = await store.write(page, JSON.stringify(three?.slice(0, 3)))
    await store.write(LIST, list)
    await fileOld(store, OWNER, NOW)
    expect((await store.read(page))?.etag).toBe(version)
    expect(await onList()).toEqual(numbers(3, 2 * FILED_AT_ONCE - 3))
  })

  it("opens no document outside of the record, and says when a page is not there", async () => {
    await make(0, 2 * FILED_AT_ONCE)
    await fileOld(store, OWNER, NOW)
    for (const page of [
      "",
      "../approvals",
      "approvals",
      "000000000000000-x/../../approvals",
      "000000000000000-x.json",
      "000000000000000-gone",
    ])
      expect(await readChanges(store, OWNER, page), page).toBeNull()
  })

  it("is one for each account", async () => {
    await make(0, 2 * FILED_AT_ONCE)
    await fileOld(store, OWNER, NOW)
    const other = { ...OWNER, userId: "someone" }
    expect(await readChanges(store, other, null)).toEqual({
      approvals: [],
      older: null,
    })
    const [page = ""] = await pages()
    expect(await readChanges(store, other, nameOf(page))).toBeNull()
  })

  it("says which document is damaged", async () => {
    await make(0, 2 * FILED_AT_ONCE)
    await fileOld(store, OWNER, NOW)
    const [page = ""] = await pages()
    await store.write(page, "not json")
    await expect(readChanges(store, OWNER, nameOf(page))).rejects.toThrow(
      `Repair ${page} in file storage`
    )
  })
})
