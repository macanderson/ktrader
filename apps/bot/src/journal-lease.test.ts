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
  ["90 seconds, renewed every 30", 90_000, 30_000],
  ["60 seconds, renewed every 10", 60_000, 10_000],
])(
  "buys with a lease of %s",
  async (_name, leaseMs, heartbeatMs) => {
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
    expect(refused).toEqual([])
    expect(desk.held(A)).toBeGreaterThan(0)
  },
  30_000
)
