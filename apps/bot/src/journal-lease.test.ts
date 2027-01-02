/** Which leases the journal can live with: the real trader, the journal, and the stand-in exchange. */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { journalStore } from "@ktrader/db"
import { afterEach, beforeEach, expect, it } from "vitest"

import { guarded } from "./journal"
import { A, setUp, stopAll, TAKE } from "./testing/exchange-desk"

let folder: string
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "journal-lease-"))
})
afterEach(async () => {
  await stopAll()
  // A save that still runs can put a file into the folder while it goes: ENOTEMPTY. Node then tries again.
  await rm(folder, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 20,
  })
})

it.each([
  ["buys with a lease of 90 seconds, renewed every 30", 90_000, 30_000, true],
  ["buys with a lease of 60 seconds, renewed every 10", 60_000, 10_000, true],
  // It never holds for as long as an order can be on its way to Kalshi. Why `TIMING` in trader.ts is no shorter.
  [
    "buys nothing with a lease of 30 seconds, renewed every 10",
    30_000,
    10_000,
    false,
  ],
])(
  "%s",
  async (_name, leaseMs, heartbeatMs, buys) => {
    const desk = await setUp("real")
    desk.show(A, 45, 85)
    const journal = journalStore({
      remote: desk.store,
      folder,
      now: desk.clock.now,
      retryMs: 5,
    })
    const open = desk.openFor("a")
    desk.trader("a", {
      store: journal,
      timing: {
        controlMs: 20,
        storeWaitMs: 1,
        heartbeatMs,
        leaseMs,
        leaseRetryMs: 30,
        doubtMs: 1e9,
        venueRetryMs: 50,
      },
      open: (...about) =>
        guarded(open(...about), {
          mayOpen: () => journal.mayOpen(desk.owner),
          mayClose: () => journal.mayClose(desk.owner),
          now: desk.clock.now,
        }),
    })
    await desk.arm(TAKE)
    await desk.until(async () => {
      expect((await desk.status())?.state).toBe("running")
    })
    desk.show(A, 45, 47)
    await desk.pass(1_500)
    const refused = (await desk.signals()).flatMap((line) =>
      line.kind === "order" && line.status === "rejected" ? [line.error] : []
    )
    expect(refused.length > 0).toBe(!buys)
    expect(desk.held(A) > 0).toBe(buys)
  },
  30_000
)
