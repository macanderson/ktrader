import type { SignalHead, SignalLine } from "@ktrader/core"
import { type ListedBot, OLD_BOTS } from "@ktrader/core/bots/list"
import {
  appendSignals,
  type BotOwner,
  chainSignal,
  checkSignalLog,
  getViewer,
  memoryStore,
  NO_SIGNALS,
} from "@ktrader/db"
import { describe, expect, it } from "vitest"

import { checkWholeLog } from "./check-log"

const [REAL, PAPER] = OLD_BOTS as [ListedBot, ListedBot]

/** Writes a log of 2,300 lines, enough for a checkpoint. */
async function written() {
  const store = memoryStore()
  const owner: BotOwner = { ...(await getViewer()), side: "real" }
  let head: SignalHead = NO_SIGNALS
  const entries = Array.from({ length: 2_300 }, (_, n) => {
    const line: SignalLine = {
      kind: "stop",
      ts: n,
      runId: "run-1",
      reason: "drawdown",
      note: `Line ${n + 1}`,
    }
    const entry = chainSignal(head, line)
    head = { seq: entry.seq, hash: entry.hash }
    return entry
  })
  await appendSignals(store, owner, entries)
  return { store, owner, head }
}

describe("the check of the whole signal log on the server", () => {
  it("says how much it read and where the log ends", async () => {
    const { store, head } = await written()
    expect(await checkWholeLog(store, REAL)).toEqual({
      ok: true,
      words: `Real money: All 2300 lines were read, and none was changed. The last one is line 2300 with the hash ${head.hash}. There is no status to compare the end of the log with.`,
    })
    expect(await checkWholeLog(store, PAPER)).toMatchObject({ ok: true })
  })

  it("finds a line that was changed before the newest checkpoint", async () => {
    const { store, owner } = await written()
    await checkSignalLog(store, owner)
    const { documents } = await store.list("bot/", null)
    const name = documents.find((one) => one.name.endsWith("0001.jsonl"))?.name
    const body = (await store.read(name ?? ""))?.body
    const text = new TextDecoder().decode(body)
    await store.write(name ?? "", text.replace("Line 12", "Line 0"))
    // The checks that run by themselves begin after it.
    expect((await checkSignalLog(store, owner)).ok).toBe(true)
    const { ok, words } = await checkWholeLog(store, REAL)
    expect(ok).toBe(false)
    expect(words).toContain("Line 12 was changed after it was written.")
  })
})
