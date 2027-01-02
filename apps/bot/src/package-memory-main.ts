/**
 * The thread that makes and keeps the memory of the packages' models: `package-keeper.ts`.
 * The first thread starts it when a model wants its memory (`package-thread.ts`), so it does
 * not exist while no strategy goes by a package whose model remembers something.
 *
 * It runs the code of the packages on weeks of data, for seconds at a time. Here that holds
 * up neither a trade nor the odds. Of the bot's settings it gets those of the document store
 * and the names of the packages, and no key for Kalshi: what it asks there is public.
 */
import { workerData } from "node:worker_threads"

import { loadContracts, packageNames } from "@ktrader/contracts/load"
import { systemClock } from "@ktrader/live/clock"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import { memorySource } from "@ktrader/live/memory-source"

import { openLastingDocuments } from "./lasting-documents"
import { jsonLog } from "./log"
import { keepMemories } from "./package-keeper"
import type { MemoryNews, WantsMemory } from "./package-memory"
import { MEMORY_WIRE, packageWire } from "./package-thread"
import { yieldThread } from "./thread-priority"

yieldThread()

/** What was wanted before this thread could hear it. */
const { wanted } = workerData as { wanted: readonly WantsMemory[] }
const wire = packageWire<MemoryNews>(MEMORY_WIRE, { keepsAlive: true })
// What is said while the packages are being loaded is said again a minute later.
const registry = await loadContracts(
  packageNames(process.env.CONTRACT_PACKAGES)
)
const store = openLastingDocuments(process.env)
const clock = systemClock
const keeper = keepMemories({
  ...{ registry, wire, store, clock },
  source: memorySource({ store, clock, rest: quickRest() }),
  log: jsonLog(
    () => clock.now(),
    () => null
  ),
})
wire.onNews(keeper.hear)
wanted.forEach(keeper.hear)
