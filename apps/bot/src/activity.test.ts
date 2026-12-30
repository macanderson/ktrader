import type { DocumentStore } from "@ktrader/db"
import { memoryStore, readBotActivity } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { ActivityLog, SAVE_EVERY_MS } from "./activity"
import { OWNER } from "./testing/bench"

const open = (store: DocumentStore, holder = "a") => {
  const log = new ActivityLog({ store, viewer: OWNER, holder })
  const say = (text: string, ts: number): void => {
    log.add({ ts, level: "info", kind: "bot", ticker: null, text })
  }
  return { log, say }
}

const texts = async (store: DocumentStore): Promise<string[]> => {
  const found = await readBotActivity(store, OWNER)
  return found.state === "ready" ? found.lines.map(({ text }) => text) : []
}

describe("saving the live log", () => {
  it("saves at most once every 15 seconds, and only when there is something new", async () => {
    const store = memoryStore()
    let saves = 0
    const swap = store.compareAndSwap.bind(store)
    store.compareAndSwap = (...args) => {
      saves += 1
      return swap(...args)
    }
    const { log, say } = open(store)
    say("One", 1)
    await log.flush(1_000)
    say("Two", 2)
    await log.flush(2_000)
    expect(await texts(store)).toEqual(["One"])
    await log.flush(1_000 + SAVE_EVERY_MS)
    await log.flush(1_000 + 2 * SAVE_EVERY_MS)
    expect(await texts(store)).toEqual(["One", "Two"])
    expect(saves).toBe(2)
  })

  it("goes on saving after the clock was set back", async () => {
    const store = memoryStore()
    const { log, say } = open(store)
    say("One", 1)
    await log.flush(600_000)
    say("Two", 2)
    await log.flush(1_000)
    expect(await texts(store)).toEqual(["One", "Two"])
  })

  it("saves what is left when the process ends", async () => {
    const store = memoryStore()
    const { log, say } = open(store)
    say("One", 1)
    void log.flush(1_000)
    say("Two", 2)
    await log.close()
    expect(await texts(store)).toEqual(["One", "Two"])
  })

  it("goes on with the lines of the process before it, and of one beside it", async () => {
    const store = memoryStore()
    const first = open(store, "a")
    const second = open(store, "b")
    first.say("One", 1)
    await first.log.close()
    second.say("Two", 2)
    await second.log.close()
    first.say("Three", 3)
    await first.log.close()
    expect(await texts(store)).toEqual(["One", "Two", "Three"])
  })

  it("never fails, and keeps its lines for the next try, without listing one twice", async () => {
    const store = memoryStore()
    const swap = store.compareAndSwap.bind(store)
    const { log, say } = open(store)
    say("One", 1)
    // The save arrives, and its answer gets lost.
    store.compareAndSwap = async (...args) => {
      await swap(...args)
      throw new Error("no answer")
    }
    await log.flush(0)
    store.compareAndSwap = swap
    say("Two", 2)
    await log.flush(SAVE_EVERY_MS)
    expect(await texts(store)).toEqual(["One", "Two"])
  })
})

describe("what a line may show", () => {
  it("leaves out logins, tokens and keys, and what is too long", async () => {
    const store = memoryStore()
    const { log, say } = open(store)
    say(
      [
        "Could not reach postgresql://owner:made-up@db.example.com/main now.",
        "Token vercel_blob_rw_madeUp_123 is refused.",
        "-----BEGIN PRIVATE KEY-----\nmadeup\n-----END PRIVATE KEY-----",
      ].join(" "),
      1
    )
    say("Prices arrive live from Kalshi.", 2)
    say("a".repeat(1_000), 3)
    await log.close()
    const [secret, plain, long] = await texts(store)
    expect(secret).not.toMatch(/made-?up/i)
    expect(secret).toContain("Could not reach [an address was here] now.")
    expect(plain).toBe("Prices arrive live from Kalshi.")
    expect(long).toHaveLength(600)
  })
})
