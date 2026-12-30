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
  changesBetween,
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

describe("the changes between two moments", () => {
  const SECOND = 1_000
  const between = async (from: number, to: number): Promise<string[]> =>
    (
      await changesBetween(store, OWNER, NOW + from * SECOND, NOW + to * SECOND)
    ).map(({ id }) => id)

  it("are found on the list and on every page, oldest first", async () => {
    await make(0, 5 * FILED_AT_ONCE)
    for (let n = 0; n < 5; n++) await fileOld(store, OWNER, NOW)
    expect(await pages()).toHaveLength(4)
    expect(await between(0, 1_000)).toEqual(numbers(0, 5 * FILED_AT_ONCE))
    expect(await between(12, 27)).toEqual(numbers(12, 16))
    expect(await between(19, 20)).toEqual(numbers(19, 2))
    expect(await between(1_000, 2_000)).toEqual([])
  })

  it("are found without a look at the pages before and after them, however many there are", async () => {
    // Ten changes an hour, for three days.
    const hour = 3_600
    for (let n = 0; n < 72; n++) {
      await make(n * hour, FILED_AT_ONCE)
      await fileOld(store, OWNER, NOW)
    }
    expect(await pages()).toHaveLength(71)
    const read = vi.spyOn(store, "read")
    expect(await between(30 * hour, 31 * hour - 1)).toEqual(
      numbers(30 * hour, FILED_AT_ONCE)
    )
    // The list, their page, and those of the hour after it, where an unfinished one would be.
    expect(read.mock.calls.length).toBeLessThan(5)
  })

  it("hold one that nobody finished, though it is filed behind later ones", async () => {
    await changeApprovals(store, OWNER, (saved) =>
      take(
        ask(saved, {
          id: "stuck",
          capability: "bot_stop",
          input: {},
          summary: "Stops a bot.",
          details: [],
          via: "shepherd",
          conversation: "wake-1",
          askedTs: NOW,
        }),
        "stuck",
        { claim: "stuck", now: NOW }
      )
    )
    await make(1, 2 * FILED_AT_ONCE)
    await fileOld(store, OWNER, NOW + 60 * SECOND)
    expect(await pages()).toHaveLength(1)
    await make(100, 2 * FILED_AT_ONCE)
    await fileOld(store, OWNER, NOW + 2 * 3_600 * SECOND)
    expect(
      (await readApprovals(store, OWNER)).map(({ id }) => id)
    ).not.toContain("stuck")
    expect(await between(0, 0)).toEqual(["stuck"])
  })
})
