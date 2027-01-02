/**
 * The thread that loads the packages of contract types and answers for their odds. What it
 * is for is at the top of `package-odds.ts`, and who starts it is in `package-thread.ts`.
 * It trades nothing and holds no key: of the bot's settings it gets CONTRACT_PACKAGES alone.
 *
 * In the image it is a file of its own (`deploy/bundle.mjs`), so that the threads which
 * trade hold nothing of it. An error that nobody hears ends it, and it is started again.
 */
import { loadContracts, packageNames } from "@ktrader/contracts/load"

import { reasonOf } from "./log"
import type { MemoryNews } from "./package-memory"
import { packageModels } from "./package-models"
import type { PackageModels } from "./package-models"
import { MEMORY_WIRE, PACKAGE_WIRE, packageWire } from "./package-thread"
import { yieldThread } from "./thread-priority"

// The bots go first when the processor is short. Odds that come late are none.
yieldThread()

const wire = packageWire(PACKAGE_WIRE, { keepsAlive: true })
const memories = packageWire<MemoryNews>(MEMORY_WIRE, { keepsAlive: true })
const unusable = (error: unknown): PackageModels => {
  const problem = `The packages of contract types cannot be used, so a strategy that goes by their odds buys nothing. ${reasonOf(error)}`
  return {
    answer: () => ({ problem }),
    hear: () => undefined,
    remember: () => undefined,
  }
}
const loaded = loadContracts(packageNames(process.env.CONTRACT_PACKAGES)).then(
  (registry) =>
    packageModels(registry, (news) => {
      memories.post(news)
      // Nobody may be there yet to hear it. The first thread starts whoever keeps the memories.
      if (news.kind === "wants") wire.post(news)
    }),
  unusable
)

memories.onNews((news) => {
  if (news.kind === "memory")
    void loaded.then(({ remember }) => {
      remember(news)
    })
})
wire.onNews((news) => {
  if (news.kind === "answer" || news.kind === "wants") return
  void loaded.then((models) => {
    if (news.kind === "heard") {
      models.hear(news.index, news.index.at(-1)?.tick.ts ?? 0)
      return
    }
    const { from: to, now, minuteTs, spec } = news
    const says = models.answer(news)
    wire.post({
      ...{ kind: "answer", to, now, minuteTs },
      ...{ ticker: spec.ticker, says },
    })
  })
})
