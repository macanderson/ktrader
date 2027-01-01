/** Documents come back as they were at a moment, from the versions that S3 keeps. */
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import type { SignalHead } from "@ktrader/core"
import { beforeEach, expect, it } from "vitest"

import {
  carryOut,
  KEPT_DAYS,
  type Plan,
  planRestore,
} from "../scripts/restore-documents"
import type { DocumentStore } from "./blob"
import {
  appendSignals,
  chainSignal,
  checkSignalLog,
  NO_SIGNALS,
} from "./bot-signals"
import { s3Documents } from "./s3-documents"
import { type FakeS3, fakeS3 } from "./testing/fake-s3"

const BUCKET = "documents-test"
const START = Date.UTC(2027, 0, 1)
const DAY_MS = 86_400_000

let now: number
let s3: FakeS3
let store: DocumentStore
beforeEach(() => {
  now = START
  // Small pages, so that the versions of one document stand on several.
  s3 = fakeS3(BUCKET, { now: () => now, page: 2 })
  store = s3Documents(BUCKET, "us-east-2", s3.settings)
})

const plan = (at: number, ...prefixes: string[]): Promise<Plan> =>
  planRestore(s3.client, BUCKET, prefixes, at, now)
/** Brings them back as of `at`, an hour from now. */
async function restore(at: number, ...prefixes: string[]): Promise<Plan> {
  now += 3_600_000
  const made = await plan(at, ...prefixes)
  await carryOut(s3.client, BUCKET, made)
  return made
}
const read = async (name: string): Promise<string | null> => {
  const found = await store.read(name)
  return found && new TextDecoder().decode(found.body)
}
const later = (): number => (now += 10_000)

it("brings back what was overwritten and deleted, and removes what came after", async () => {
  await store.write("a/one", "first")
  await store.write("a/two", "second")
  await store.write("a/three", "third")
  await store.write("b/other", "before")
  const at = later()
  later()
  await store.write("a/one", "damaged")
  await store.write("a/one", "damaged more")
  await store.remove(["a/two"])
  await store.write("a/four", "new")
  await store.write("b/other", "after")
  const made = await restore(at, "a/")
  expect(made.back.map(({ name }) => name)).toEqual(["a/one", "a/two"])
  expect(made.gone).toEqual(["a/four"])
  expect(made.same).toBe(1)
  expect(await read("a/one")).toBe("first")
  expect(await read("a/two")).toBe("second")
  expect(await read("a/three")).toBe("third")
  expect(await read("a/four")).toBe(null)
  // Another folder is left alone.
  expect(await read("b/other")).toBe("after")
  // A second time there is nothing left to do.
  expect(await plan(at, "a/")).toEqual({ back: [], gone: [], same: 4 })
})

it("can be taken back, because it only adds versions", async () => {
  await store.write("a/one", "first")
  const at = later()
  later()
  await store.write("a/one", "second")
  const before = later()
  await restore(at, "a/one")
  expect(await read("a/one")).toBe("first")
  await restore(before, "a/one")
  expect(await read("a/one")).toBe("second")
})

it("leaves a document deleted that was deleted at that moment", async () => {
  await store.write("a/one", "first")
  later()
  await store.remove(["a/one"])
  const at = later()
  expect(await plan(at, "a/")).toEqual({ back: [], gone: [], same: 1 })
  later()
  await store.write("a/one", "again")
  expect(await restore(at, "a/")).toMatchObject({ back: [], gone: ["a/one"] })
})

it("refuses a moment that S3 no longer knows, one to come, and nothing named", async () => {
  await expect(plan(now - KEPT_DAYS * DAY_MS - 1, "a/")).rejects.toThrow(
    "for 35 days only"
  )
  await expect(plan(now + 1, "a/")).rejects.toThrow("in the past")
  await expect(plan(NaN, "a/")).rejects.toThrow("in the past")
  await expect(plan(now)).rejects.toThrow("Name the documents")
  await expect(plan(now, "")).rejects.toThrow("Name the documents")
})

it("goes by the days that the bucket keeps old versions", () => {
  const terraform = readFileSync(
    fileURLToPath(
      new URL("../../../terraform/live/data/buckets.tf", import.meta.url)
    ),
    "utf8"
  )
  expect(/noncurrent_days = (\d+)/.exec(terraform)?.[1]).toBe(String(KEPT_DAYS))
})

it("brings a bot's books and its signal log back together, and the log adds up", async () => {
  const owner = { userId: "owner", role: "owner" } as const
  let head: SignalHead = NO_SIGNALS
  const add = async (count: number): Promise<void> => {
    for (let n = 0; n < count; n++) {
      const entry = chainSignal(head, {
        kind: "stop",
        ts: now,
        runId: "run-1",
        reason: "drawdown",
        note: "",
      })
      head = { seq: entry.seq, hash: entry.hash }
      await store.write("bot/owner/state.json", JSON.stringify({ head }))
      await appendSignals(store, owner, [entry])
    }
  }
  await add(203)
  const [at, then] = [later(), head]
  later()
  await add(3)
  await store.write("bot/owner/state.json", "{}")
  await restore(at, "bot/owner/state.json", "bot/owner/signals/")
  expect(await read("bot/owner/state.json")).toBe(
    JSON.stringify({ head: then })
  )
  expect(await checkSignalLog(store, owner, then)).toMatchObject({
    ok: true,
    count: 203,
  })
})
