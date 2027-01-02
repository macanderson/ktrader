/** Two places where the journal loses or refuses books that the shared store could keep. */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { CONTRACT, DOLLAR } from "@ktrader/core"
import { openAccount } from "@ktrader/core/risk/account"
import { startOrder } from "@ktrader/core/risk/order-machine"
import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { type DocumentStore, memoryStore } from "./blob"
import { NO_SIGNALS } from "./bot-signals"
import {
  type BotSaved,
  type LeaseAnswer,
  readBotState,
  replaceBotState,
  takeBotLease,
} from "./bot-state"
import { journalFiles } from "./journal-files"
import { type JournalOptions, journalStore } from "./journal-store"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const NOW = 1_800_000_000_000
const LEASE_MS = 90_000
const HOUR = 3_600_000

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "journal-faults-"))
})
// A save that still runs can put a file into the folder while it goes: ENOTEMPTY. Node then tries again.
afterEach(() =>
  rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })
)

const fresh = (): Omit<BotSaved, "lease"> => ({
  version: 1,
  mode: "paper",
  shelved: {},
  run: null,
  account: openAccount(1_000 * DOLLAR),
  ledger: {},
  booked: {},
  fills: {},
  rules: {},
  markets: {},
  results: {},
  signals: { head: NO_SIGNALS, outbox: [], watching: [], refused: {} },
  unsaved: { orders: [], fills: [] },
})
const shift = (holder: string) => ({ holder, startedTs: NOW, endsTs: null })

/** Lets the copies to the shared store run. */
const settle = async (): Promise<void> => {
  for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done))
}

/** The books with one order more, as they are saved right before it leaves. */
function withOrder(saved: BotSaved, now: number): BotSaved {
  const request = {
    clientId: "r1-T-1",
    ticker: "KXBTC15M-27JAN051215-15",
    book: "bid" as const,
    price: 5_000,
    qty: CONTRACT,
    tif: "gtc" as const,
    postOnly: false,
    reduceOnly: false,
    expiresTs: now + 3_000,
    reason: "A test.",
  }
  const ledger = startOrder(saved.ledger, { request, until: null }, now)
  if (!ledger) throw new Error("The order could not be started.")
  const lease = { ...saved.lease, leaseUntil: now + LEASE_MS }
  return { ...saved, ledger, lease }
}

const taken = (
  answer: LeaseAnswer
): Extract<LeaseAnswer, { kind: "taken" }> => {
  if (answer.kind !== "taken") throw new Error(`The lease: ${answer.kind}`)
  return answer
}

describe("a lease that is taken before its end, because its holder is known to be gone", () => {
  /** A process sends an order while the shared store is away, and dies. `ahead`: how far its clock ran ahead. */
  async function deadHolder(ahead: number) {
    const base = memoryStore()
    let isDown = false
    const remote: DocumentStore = {
      ...base,
      compareAndSwap: (name, body, expected) =>
        isDown
          ? Promise.reject(new Error("No answer."))
          : base.compareAndSwap(name, body, expected),
    }
    const now = NOW + ahead
    const store = journalStore({ remote, folder, now: () => now, retryMs: 1 })
    const first = taken(
      await takeBotLease(store, owner, shift("a"), now, LEASE_MS, fresh)
    )
    await settle()
    isDown = true
    const etag = await replaceBotState(
      store,
      owner,
      withOrder(first.saved, now),
      first.etag
    )
    expect(etag).not.toBeNull()
    return { base, lease: first.saved.lease }
  }

  /** The next process, a second after the crash. It asks as the trader does, again and again. */
  async function nextOne(
    dead: Awaited<ReturnType<typeof deadHolder>>,
    options: Partial<JournalOptions> = {}
  ): Promise<string[]> {
    const now = NOW + 1_000
    const store = journalStore({
      remote: dead.base,
      folder,
      now: () => now,
      retryMs: 1,
      ...options,
    })
    for (let tries = 1; tries <= 3; tries++) {
      const { base: _, lease } = dead
      const me = shift("b")
      const answer = await takeBotLease(
        store,
        owner,
        me,
        now,
        LEASE_MS,
        fresh,
        lease
      )
      if (answer.kind === "taken") return Object.keys(answer.saved.ledger)
    }
    throw new Error("The lease was never taken.")
  }

  it.each([
    ["with the end that it should have", 0],
    ["with an end that a wrong clock dated an hour ahead", HOUR],
  ])("%s: the next process knows the last order", async (_name, ahead) => {
    expect(await nextOne(await deadHolder(ahead))).toEqual(["r1-T-1"])
  })

  it("asks for the lost orders first when the disk is another one", async () => {
    const dead = await deadHolder(0)
    let asked = 0
    const orders = await nextOne(dead, {
      folder: join(folder, "another disk"),
      recover: (text) => {
        asked += 1
        const books = withOrder(JSON.parse(text) as BotSaved, NOW)
        return Promise.resolve(JSON.stringify(books))
      },
    })
    expect({ asked, orders }).toEqual({ asked: 1, orders: ["r1-T-1"] })
  })

  it("asks for the lost orders when the disk does not give the file back, and does not wait for it", async () => {
    const dead = await deadHolder(0)
    const broken = Object.assign(new Error("EIO: i/o error, read"), {
      code: "EIO",
    })
    const orders = await nextOne(dead, {
      files: { ...journalFiles(folder), read: () => Promise.reject(broken) },
      recover: (text) => {
        const books = withOrder(JSON.parse(text) as BotSaved, NOW)
        return Promise.resolve(JSON.stringify(books))
      },
    })
    expect(orders).toEqual(["r1-T-1"])
  })
})

describe("a disk that is full", () => {
  it("does not keep the bot from saving in the shared store, which works", async () => {
    const remote = memoryStore()
    const files = journalFiles(folder)
    let isFull = false
    const store = journalStore({
      remote,
      folder,
      now: () => NOW,
      retryMs: 1,
      files: {
        ...files,
        write: (name, text) =>
          isFull
            ? Promise.reject(new Error("ENOSPC: no space left on device"))
            : files.write(name, text),
      },
    })
    const { saved, etag } = taken(
      await takeBotLease(store, owner, shift("a"), NOW, LEASE_MS, fresh)
    )
    isFull = true
    const answer = await replaceBotState(
      store,
      owner,
      withOrder(saved, NOW),
      etag
    ).catch((error: unknown) => error)
    expect(answer).toEqual(expect.any(String))
    // Once the save is done, the shared store has it.
    const { saved: copy } = await readBotState(remote, owner)
    expect(Object.keys(copy?.ledger ?? {})).toEqual(["r1-T-1"])
  })
})
