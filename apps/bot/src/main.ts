/**
 * The bot's process. It joins the live stream, runs the engine and hands both
 * to the trader. It trades on paper unless its own environment allows the demo
 * exchange. Real money is not connected: see `venues.ts`.
 *
 * This file only names the real clients. What the process does with them is in
 * `start.ts`, where a test can run it.
 */
import { getDb, openDocuments } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"
import { createMinuteHistory } from "@ktrader/live/history"
import { quickRest } from "@ktrader/live/jobs/kalshi"
import { readNewsDocument } from "@ktrader/live/jobs/news"
import { openHub, parseKey } from "@ktrader/live/open-hub"
import type { ReadKey } from "@ktrader/live/open-hub"
import { readLearned } from "@ktrader/live/trust"

import { ActivityLog } from "./activity"
import { ConfigError, readConfig } from "./config"
import { inputNews, learnedNews } from "./inputs"
import { clockNews, jsonLog, priceNews, reasonOf, sentence } from "./log"
import type { Log } from "./log"
import { Trader } from "./trader"
import type { TraceLine } from "./trader"
import { venueOpener } from "./venues"

const LOOK_EVERY_MS = 250
const MINUTE = 60_000
/** A look that takes longer than this is worth a line: the store or the exchange is slow. */
const SLOW_LOOK_MS = 5_000
const LAST_LINES_MS = 5_000

/** Whose bot this is. Known once the process knows for whom it trades. */
let botId: string | null = null
const toOutput = jsonLog(Date.now, () => botId)
/** The same lines for the Bot page. Null until the process knows whose bot this is. */
let activity: ActivityLog | null = null

const log: Log = (level, message, about) => {
  toOutput(level, message, about)
  activity?.add({
    ts: Date.now(),
    level,
    kind: "bot",
    ticker: null,
    text: message,
  })
}

const trace = (line: TraceLine, runId: string | null): void => {
  const about = line.ticker === null ? "" : `${line.ticker}: `
  const event = line.kind === "minute" ? "rule_turn" : "order_news"
  toOutput(line.level, about + line.text, { event, runId })
  activity?.add({ ...line, ts: Date.now() })
}

import { runBot } from "./start"

const rest = quickRest()

process.exit(
  await runBot(process.env, {
    openDocuments,
    getDb,
    openHub,
    rest,
    readMinutes: createMinuteHistory(rest),
    clock: systemClock,
    signals: process,
  })

  const engine = createEngine({
    closes: [],
    learned: {},
    events: [],
    // The engine sizes hand trades with these. The bot's sizes come from its rule and its limits.
    settings: { bankroll: config.paperCash, risk: "standard" },
  })
  // Public reads of the real exchange: Bitcoin's last hours, and results that the stream no longer shows.
  const rest = quickRest()
  const history = createMinuteHistory(rest)
  const learnedProblem = learnedNews()
  const tellOfInputs = {
    closes: inputNews(log, "Bitcoin's last hours"),
    learned: inputNews(log, "What the app has learned"),
    news: inputNews(log, "The news calendar"),
  }
  const refresh = async (): Promise<void> => {
    const now = Date.now()
    const read = async (
      tell: (problem: string | null, now: number) => void,
      part: Promise<string | null>
    ): Promise<void> => {
      tell(await part.catch((error: unknown) => sentence(reasonOf(error))), now)
    }
    await Promise.all([
      read(
        tellOfInputs.closes,
        history(now).then(({ closes }) => {
          if (closes.length > 0) engine.update({ closes })
          return null
        })
      ),
      read(
        tellOfInputs.learned,
        readLearned(store).then((learned) => {
          engine.update({ learned })
          return learnedProblem(learned)
        })
      ),
      read(
        tellOfInputs.news,
        readNewsDocument(store).then((news) => {
          engine.update({ events: news?.events ?? [] })
          return null
        })
      ),
    ])
  }

  const findResult = async (spec: MarketSpec): Promise<Side | null> => {
    const event = await rest.event(spec.eventTicker)
    const found = event.markets.find((row) => row.spec.ticker === spec.ticker)
    return found?.spec.result ?? null
  }
  const saveHistory = async (history: BotHistory): Promise<void> => {
    const db = await getDb()
    if (db) await saveBotHistory(db, viewer, history)
  }

  const trader = new Trader({
    store,
    viewer,
    holder,
    switches,
    ceilings: config.ceilings,
    paperCash: config.paperCash,
    shiftEndsTs: config.shiftMs === null ? null : startedTs + config.shiftMs,
    engine,
    open: venueOpener({
      switches,
      holder,
      demoKey: switches.allowDemo ? key.credentials : null,
    }),
    // The demo exchange settles its own markets. The public read above asks the real one.
    findResult: switches.allowDemo ? undefined : findResult,
    saveHistory: process.env.DATABASE_URL ? saveHistory : undefined,
    log,
    trace,
  })

  log(
    "info",
    `The bot ${holder} starts. It may trade on paper${switches.allowDemo ? " and on the demo exchange" : ""}. Paper money: $${config.paperCash / DOLLAR}.${config.shiftMs === null ? "" : ` Its shift lasts ${config.shiftMs / MINUTE} minutes.`}`,
    { event: "bot_started" }
  )
  if (switches.allowLive)
    log(
      "warn",
      "BOT_ALLOW_LIVE is set, but this version of the bot does not trade with real money.",
      { event: "settings" }
    )

  const tellOfPrices = priceNews(log)
  const tellOfClock = clockNews(log)
  const hear = (event: LiveEvent): void => {
    tellOfPrices(event)
    tellOfClock(event)
    trader.hear(event, Date.now())
  }
  hub.snapshot().forEach(hear)
  const leave = hub.on(hear)
  hub.start()
  await refresh()
  const refreshing = setInterval(() => void refresh(), MINUTE)

  for (const signal of ["SIGTERM", "SIGINT"] as const)
    process.on(signal, () => {
      log("info", `Told to stop with ${signal}. Handing over.`, {
        event: "bot_told_to_stop",
      })
      trader.leave()
    })
  process.on("unhandledRejection", (error) => {
    log(
      "error",
      `Something failed that nobody handled: ${sentence(reasonOf(error))}`,
      { event: "unhandled" }
    )
  })

  // One look after the other. A look never throws: what goes wrong is in the status.
  while (!trader.isGone) {
    const started = Date.now()
    await trader.look(started)
    // Not waited for: the page's log must never hold up a trade.
    void activity.flush(started)
    const took = Date.now() - started
    if (took > SLOW_LOOK_MS)
      log("warn", `One look took ${Math.round(took / 1_000)} seconds.`, {
        event: "look_slow",
        runId: trader.state?.run?.id,
      })
    await new Promise((done) =>
      setTimeout(done, Math.max(0, LOOK_EVERY_MS - took))
    )
  }
  clearInterval(refreshing)
  leave()
  hub.stop()
  return 0
}

/** The last lines say why the process ended, so they are waited for, but not for long. */
const saveLastLines = (): Promise<unknown> =>
  Promise.race([
    activity?.close(),
    new Promise((done) => setTimeout(done, LAST_LINES_MS)),
  ])

main().then(
  async (code) => {
    await saveLastLines()
    process.exit(code)
  },
  async (error: unknown) => {
    log(
      "error",
      error instanceof ConfigError
        ? error.message
        : `The bot could not start: ${sentence(reasonOf(error))}`,
      { event: "bot_not_started" }
    )
    await saveLastLines()
    // 78 is "configuration error" to systemd, which then does not start it again and again.
    process.exit(error instanceof ConfigError ? 78 : 1)
  }
)
