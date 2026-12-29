/**
 * The paper bot as a program of its own, for the browser test of the Bot page.
 * The web app may not use the bot's code, so its test starts this and shares
 * only a folder of documents with it, the way the page and the bot share a store.
 *
 *   node --import tsx src/testing/stand-in.ts <folder> <time>
 *
 * It trades one made-up contract on the bench: no network, no key, no real clock,
 * and no way to trade on anything but paper. It buys, leaves its documents in the
 * folder and says "holding". After a line on its input it reads what the page wrote
 * to `control.json`, goes on for half a minute, leaves its documents again and ends.
 */
import { once } from "node:events"

import type { DocumentStore } from "@ktrader/db"
import { folderStore } from "@ktrader/db"

import { ActivityLog } from "../activity"
import { bench, market, OWNER, ruleWith } from "./bench"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const TICKER = "TEST-1"
const CONTROL = `bot/${OWNER.userId}/control.json`

const [folder, time] = process.argv.slice(2)
const until = Number(time)
if (!folder || !Number.isSafeInteger(until))
  throw new Error("Say which folder and which time to use.")
const shared = folderStore(folder)

/** Copies every document. */
async function copyAll(from: DocumentStore, to: DocumentStore): Promise<void> {
  let next: string | null = null
  do {
    const page = await from.list("", next)
    for (const { name } of page.documents) {
      const found = await from.read(name)
      if (found) await to.write(name, found.body)
    }
    next = page.next
  } while (next !== null)
}

// The page's clock stands still at `until`. All of this happens in the minute before it.
const desk = bench(until - MINUTE)
const activity = new ActivityLog({
  store: desk.store,
  viewer: OWNER,
  holder: "stand-in",
})
desk.trader("stand-in", {
  trace: (line) => activity.add({ ...line, ts: desk.now }),
  log: (level, text) =>
    activity.add({ ts: desk.now, level, kind: "bot", ticker: null, text }),
})
const save = async (): Promise<void> => {
  await activity.close()
  await copyAll(desk.store, shared)
}

desk.list(market({ openTs: until - 8 * MINUTE, closeTs: until + 7 * MINUTE }))
desk.quote(TICKER, 48, 50)
await desk.arm(ruleWith())
await desk.run(15 * SECOND)
if ((await desk.status())?.positions.length !== 1)
  throw new Error("The bot was to hold one contract by now.")
await save()

const told = once(process.stdin, "data")
process.stdout.write("holding\n")
await told
process.stdin.pause()

const control = await shared.read(CONTROL)
if (!control) throw new Error("The page left no commands.")
await desk.store.write(CONTROL, control.body)
desk.quote(TICKER, 47, 49)
await desk.run(30 * SECOND)
await save()
