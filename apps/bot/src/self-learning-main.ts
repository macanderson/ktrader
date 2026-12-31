/**
 * The process that learns once in place of the web app and ends. `self-learning-process.ts`
 * starts it with an order and reads the one line that it writes: a `SelfLearningReport`,
 * and beside it what the turn has used, for the server's log.
 *
 * It has no key for Kalshi. The file store's token is the only secret it is given.
 */
import { openDocuments } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"
import type { Clock } from "@ktrader/live/clock"
import {
  runSelfLearning,
  selfLearningReaders,
} from "@ktrader/live/jobs/self-learning"
import type { SelfLearningOrder } from "@ktrader/live/jobs/self-learning"

/** From the bot of this very version. */
const order = JSON.parse(process.argv[2] ?? "") as SelfLearningOrder

/** Kalshi's time, which came with the order. This computer's clock may be wrong. */
const clock: Clock = {
  ...systemClock,
  now: () => Math.round(order.now + performance.now()),
}

const stop = new AbortController()
const { signal } = stop
const end = (): void => stop.abort()
process.on("SIGTERM", end)
process.on("SIGINT", end)
// Nobody writes here. It closes when the bot is gone, whatever ended it.
process.stdin.on("close", end).resume()

const store = openDocuments(process.env)
const report = await runSelfLearning({
  store,
  clock,
  order,
  signal,
  ...selfLearningReaders(store, clock, signal),
})

const { maxRSS, userCPUTime, systemCPUTime } = process.resourceUsage()
const used = {
  seconds: Math.round(performance.now() / 1_000),
  processorSeconds: Math.round((userCPUTime + systemCPUTime) / 1e5) / 10,
  memoryMb: Math.round(maxRSS / 1_024),
}
process.stdout.write(`${JSON.stringify({ ...report, used })}\n`, () =>
  process.exit(0)
)
