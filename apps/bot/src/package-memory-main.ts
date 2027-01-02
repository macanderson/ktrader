/**
 * The process that makes and keeps the memory of the packages' models: `package-keeper.ts`.
 * The first thread of the bot starts it when a model wants its memory (`package-process.ts`),
 * so it does not exist while no strategy goes by a package whose model remembers something.
 *
 * It runs the code of the packages on weeks of data, for seconds at a time. Here that holds
 * up neither a trade nor the odds. Of the bot's settings it gets those of the document store
 * and the names of the packages, and no key for Kalshi: what it asks there is public.
 */
import { loadContracts, packageNames } from "@ktrader/contracts/load"
import { systemClock } from "@ktrader/live/clock"
import { steadyBulkRest } from "@ktrader/live/jobs/kalshi"
import { memorySource } from "@ktrader/live/memory-source"

import { openLastingDocuments } from "./lasting-documents"
import { jsonLog } from "./log"
import { MAKING_WIRE } from "./package-bridge"
import { keepMemories } from "./package-keeper"
import type { MemoryNews } from "./package-memory"
import { MEMORY_WIRE } from "./package-odds"
import { botWire, tellBot } from "./package-pipe"

const wire = botWire<MemoryNews>(MEMORY_WIRE)
// What the bot says while the packages are being loaded waits in the pipe, what was wanted before this process too.
const registry = await loadContracts(
  packageNames(process.env.CONTRACT_PACKAGES)
)
const store = openLastingDocuments(process.env)
const clock = systemClock
const keeper = keepMemories({
  ...{ registry, wire, store, clock },
  async making(contractTypeId) {
    await tellBot(MAKING_WIRE, { contractTypeId, isDone: false })
    return () => void tellBot(MAKING_WIRE, { contractTypeId, isDone: true })
  },
  // A first memory reads weeks of charts. `quickRest` is too slow for them (`MAKE_MS`).
  source: memorySource({ store, clock, rest: steadyBulkRest() }),
  log: jsonLog(
    () => clock.now(),
    () => null
  ),
})
wire.onNews(keeper.hear)
