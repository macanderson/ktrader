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
import { packageModels } from "./package-models"
import type { PackageAsk, PackageSays } from "./package-odds"
import { PACKAGE_WIRE, packageWire } from "./package-thread"
import { yieldThread } from "./thread-priority"

// The bots go first when the processor is short. Odds that come late are none.
yieldThread()

const wire = packageWire(PACKAGE_WIRE, { keepsAlive: true })
type Answer = (ask: PackageAsk) => PackageSays
const loaded: Promise<Answer> = loadContracts(
  packageNames(process.env.CONTRACT_PACKAGES)
).then(packageModels, (error: unknown) => {
  const problem = `The packages of contract types cannot be used, so a strategy that goes by their odds buys nothing. ${reasonOf(error)}`
  return () => ({ problem })
})
wire.onNews((news) => {
  if (news.kind !== "ask") return
  void loaded.then((answer) => {
    const { from: to, now, minuteTs, spec } = news
    const says = answer(news)
    wire.post({
      ...{ kind: "answer", to, now, minuteTs },
      ...{ ticker: spec.ticker, says },
    })
  })
})
