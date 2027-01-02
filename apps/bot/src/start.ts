/**
 * What the bot's process decides from its start to its end: whether it may run
 * at all, what it reads and where it trades, and how it goes when it is told to.
 * `process.ts` gives it the real environment and the real clients.
 *
 * It runs the bots of the list (`crew.ts`): those that a thread is given, and by itself
 * all of them. One that is added to the list begins within seconds, and one that is put
 * away ends, without a stop for the others.
 *
 * Commands come from the control documents only. The process ends cleanly on
 * SIGTERM, on SIGINT, or when its shift is over: it stops placing orders,
 * cancels what waits and gives the lease up before it goes.
 */
import { randomUUID } from "node:crypto"

import type { LiveEvent } from "@ktrader/core"
import { DEFAULT_MONEY } from "@ktrader/core"
import { cashPeers, sharersOf } from "@ktrader/core/bots/capital"
import type { Allotment } from "@ktrader/core/bots/capital"
import { OLD_BOTS } from "@ktrader/core/bots/list"
import type { ListedBot } from "@ktrader/core/bots/list"
import type { TradedLeg } from "@ktrader/core/plan-legs"
import type { Numbers } from "@ktrader/core/pricing/nightly"
import {
  environmentVault,
  getViewer,
  listDeletedRuns,
  ownerOfBot,
  readBotList,
  saveBotHistory,
} from "@ktrader/db"
import type {
  AccountViewer,
  BotHistory,
  BotOwner,
  Db,
  DocumentStore,
  KeyPurpose,
  Viewer,
} from "@ktrader/db"
import { watchExchanges } from "@ktrader/feeds/exchanges/watch"
import type { MarketEvent } from "@ktrader/core/variables/events"
import { seriesOf, upDownOf, upDownOfTicker } from "@ktrader/kalshi/coins"
import type { Coin } from "@ktrader/kalshi/coins"
import { DEMO_HOSTS, LIVE_HOSTS } from "@ktrader/kalshi/hosts"
import type { IndexListOptions } from "@ktrader/kalshi/index-list"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import type { KalshiRest } from "@ktrader/kalshi/rest"
import type { Clock } from "@ktrader/live/clock"
import { indexesSent } from "@ktrader/live/health"
import type { MinuteHistory } from "@ktrader/live/history"
import type { Hub } from "@ktrader/live/hub"
import type { SelfLearningOrder } from "@ktrader/live/jobs/self-learning"
import { createDesk } from "@ktrader/live/live-desk"
import { createNightlyReader } from "@ktrader/live/nightly-numbers"
import type { NightlyReading } from "@ktrader/live/nightly-numbers"
import { hubBudget, parseKey } from "@ktrader/live/open-hub"
import type { OpenHubOptions, ReadKey } from "@ktrader/live/open-hub"
import { readLearning } from "@ktrader/live/trust"
import type { Learning } from "@ktrader/live/trust"

import { ActivityLog } from "./activity"
import { ThreadAges } from "./age-log"
import { ChangeMeter, threadLoad } from "./change-meter"
import { kalshiClock } from "./clock"
import { ConfigError, readConfig } from "./config"
import type { Env } from "./config"
import { Crew, FIRST_THREAD } from "./crew"
import { legsTraded, seriesFollower, seriesNeeded } from "./follow"
import { FrameTimes } from "./frame-times"
import {
  createNewsReader,
  hoursNews,
  inputNews,
  learnedNews,
  seriesLearned,
  seriesOnNight,
} from "./inputs"
import { guarded, openJournal } from "./journal"
import { bookRecovery, kalshiBookkeeper } from "./journal-recovery"
import { BEAT_MS, LateMessages } from "./late-messages"
import { openLastingDocuments } from "./lasting-documents"
import { isOrderOf, legsOfRun } from "./legs"
import {
  calmly,
  clockNews,
  jsonLog,
  priceNews,
  reasonOf,
  sentence,
} from "./log"
import type { Log } from "./log"
import { LiveInputs, tickerOf } from "./live-inputs"
import { FollowedMarkets, lookLoop, seriesAtChanges } from "./look-loop"
import { nightNews } from "./nights"
import { OrderNotes } from "./order-notes"
import { OrderTimes, timesWords } from "./order-times"
import type { OrderClock } from "./order-times"
import { PackageOdds } from "./package-odds"
import type { PackageWire } from "./package-odds"
import { openRestartPlace } from "./restart-place"
import { resultFinder } from "./result"
import { kalshiAccountOf } from "./saved"
import type { Books } from "./saved"
import {
  createSelfLearning,
  learnedSoFar,
  namesLearned,
  standInFromOf,
} from "./self-learning"
import type { SelfLearningProcess } from "./self-learning-process"
import { openShared, wordOf } from "./shared-capital"
import type { SharedOnly } from "./shared-only"
import { predictionLogOf } from "./prediction-log"
import type { PredictionLog } from "./prediction-log"
import { StudyLog } from "./study-log"
import { TurnLog } from "./turn-log"
import { Trader } from "./trader"
import type { TraceLine, TraderOptions } from "./trader"
import { UnderlyingSeconds } from "./underlying-seconds"
import { venueOpener } from "./venues"
import type { TradeKey } from "./venues"

const MINUTE = 60_000
/** A look that takes longer than this is worth a line: the store or the exchange is slow. */
const SLOW_LOOK_MS = 5_000
const LAST_LINES_MS = 5_000
/** With a journal a look waits for nothing in the Blob store. What the store says later still counts. */
const STORE_WAIT_MS = 1
/** How long the first look waits for Kalshi's time. The connection knows it with its first message, so mostly before the learning has been read. */
const CLOCK_WAIT_MS = 5_000
/** Between two reads of the list of bots, and of the commands of a bot that has new ones. */
const LIST_MS = 5_000
/** How long the check of the settings waits for the list of bots, whose pages say what is wrong. */
const FIRST_LIST_MS = 5_000
/** Between two tries to read the list at the start. */
const LIST_RETRY_MS = 1_000
/** How long after the start Kalshi is asked which official indexes it sends. The prices get their lines first. */
const ASK_INDEXES_MS = 10_000

/** How the process ends. 78 is "configuration error" to systemd, which then does not start it again and again. */
export const EXIT = { done: 0, failed: 1, wrongSettings: 78 } as const

/** Real money is the other bot's: two of them on one account would stop each other. */
const PAPER_BOT: TradeKey = {
  credentials: null,
  why: "This is the paper bot. Real money is traded by the real-money bot, which you start on its own.",
}

/** A member's key is nowhere that this process can open, and the owner's is for the owner alone. */
const MEMBER_BOT: TradeKey = {
  credentials: null,
  why: "This bot works for a user of the owner's, on paper only. It has no key for real money.",
}
/** A member's process asks Kalshi for no more than one part in so many, and leaves the rest to the owner's bots. */
const MEMBER_PARTS = 10

/** Everything outside this process that the bot talks to. */
export interface BotClients {
  openDocuments(env: Env): DocumentStore
  /** Asked only when the environment names a database. */
  getDb(): Promise<Db | null>
  openHub(options: OpenHubOptions): Hub
  /** Of which indexes Kalshi sends the readings to a key. Null when it does not say. Never rejects. */
  askIndexList(
    options: Pick<IndexListOptions, "credentials" | "url" | "now">
  ): Promise<readonly string[] | null>
  /** Public reads of the real exchange, for results that the stream no longer shows. */
  rest: Pick<KalshiRest, "event" | "markets">
  /** The last hours of a coin. Bitcoin's unless another coin is named. */
  readMinutes(
    now: number,
    coin?: Coin
  ): Promise<Pick<MinuteHistory, "closes" | "statuses">>
  /** The computer's clock. The process goes by Kalshi's time as soon as that is known: see `clock.ts`. */
  clock: Clock
  /** `timePassed()`. Left out, nobody ever sets `clock`. */
  passed?: () => number
  /** Where the signals to stop arrive: the process itself. */
  signals: Pick<NodeJS.EventEmitter, "on">
  /** Starts a process that learns once in place of the web app: see `self-learning.ts`. The first thread calls it for all. Without it no bot of this process ever learns. */
  startSelfLearning?: (order: SelfLearningOrder) => SelfLearningProcess
  /** Opens the way to the process with the packages of contract types: see `package-odds.ts`. Called once a rule of this thread wants their odds, and never before. Left out, such a rule has none. */
  packageWire?: () => PackageWire
  /** Public reads of Kalshi's charts, for the live price of an underlying that is no coin: see `underlying-seconds.ts`. Asked once a rule that goes by a package asks about one, and never before. Left out, no package hears such a price. */
  underlyingCharts?: Pick<KalshiRest, "read">
  /** Takes one line of the log. Standard output unless told otherwise. */
  write?: (line: string) => void
}

/** Where one thread is among those of the process: `threads.ts`. */
export interface ThreadPlace {
  crew: Crew
  /** Names the process. All its threads have the same. */
  holder: string
  /** When the process began. */
  startedTs: number
  /** The first thread notes the start of the process and reads the list of bots for all. */
  isFirst: boolean
  /** Which bots of the list this thread runs. */
  runs: (bot: ListedBot) => boolean
  /** Which try this is to run the thread. One after the first follows a thread that died. */
  attempt?: number
  /** Called once the settings are right and the bots begin. The other threads wait for it. */
  onBegin?: (about: {
    shiftEndsTs: number | null
    /** False on the demo exchange, where one paper bot trades and nobody else. */
    hasOthers: boolean
  }) => void
}

/** For a process that works for one member and not for the owner: `member-process.ts`. */
export interface ForMember {
  viewer: AccountViewer
  /** The bots of that tenant that it runs. On paper, each of them. */
  runs: readonly ListedBot[]
  sharedOnly: Pick<SharedOnly, "problem">
}

/** A bot that this thread runs. */
interface RunningBot {
  trader: Trader
  wake: () => void
  /** `LookLoop.wouldLook`. */
  wouldLook: (begins: () => void) => void
  isAbout: (event: LiveEvent) => boolean
  /** Whether a change of the market of this series is worth a look by itself: a rule of its run follows every change there. */
  followsChangesOf: (series: string) => boolean
  meter: ChangeMeter
  /** Resolves when it has handed over. */
  ended: Promise<void>
}

/** How the lines about a bot begin in the log of the process, where all bots write. */
const prefixOf = ({ id, name }: ListedBot): string =>
  id === "paper" ? "" : id === "real" ? "Real money: " : `${name}: `

async function findKey(
  env: Env,
  viewer: Viewer,
  purpose: KeyPurpose
): Promise<ReadKey> {
  const vault = environmentVault(env)
  const handle = await vault.find(viewer, purpose)
  return handle ? vault.open(handle, parseKey) : parseKey(null)
}

/** The key for real money: one of its own when there is one, and otherwise the key that reads the prices. */
export async function findTradeKey(
  env: Env,
  viewer: Viewer
): Promise<TradeKey> {
  const vault = environmentVault(env)
  const own = await vault.find(viewer, "trade")
  const handle = own ?? (await vault.find(viewer, "read"))
  const names = own
    ? "KALSHI_TRADE_API_KEY_ID and KALSHI_TRADE_PRIVATE_KEY"
    : "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY"
  const { credentials } = handle
    ? await vault.open(handle, parseKey)
    : parseKey(null)
  if (credentials) return { credentials }
  return {
    credentials: null,
    why: handle
      ? `The key for real money cannot be used. Copy its ID and the private key again, into ${names} in the bot's environment.`
      : `Real money needs a Kalshi key that may trade. Set ${names} in the bot's environment.`,
  }
}

/** The place of a thread that is the whole process. */
const alone = (now: number): ThreadPlace => ({
  crew: new Crew(),
  holder: newHolder(now),
  startedTs: now,
  isFirst: true,
  runs: () => true,
})

/** Names a process. A new one for every start. */
export const newHolder = (now: number): string =>
  `${now.toString(36)}-${randomUUID().slice(0, 8)}`

/**
 * Runs the bots until they have handed over, or says why it cannot start. Never rejects:
 * the answer is the exit code.
 *
 * @param place Left out, this thread is the whole process and runs every bot of the list.
 * @param member Left out, the bots are the owner's. That is every process but those of `member-process.ts`.
 */
export async function runBot(
  env: Env,
  clients: BotClients,
  place?: ThreadPlace,
  member?: ForMember
): Promise<number> {
  const clock = kalshiClock(clients.clock, clients.passed)
  /** Whose bots these are. Known once the process knows for whom it trades. */
  let botId: string | null = null
  const toOutput = jsonLog(
    () => clock.now(),
    () => botId,
    clients.write
  )
  /** The same lines for the Bot page, one log for each bot. Empty until the process knows whose bots these are. */
  const activities: ActivityLog[] = []
  /** What became of every turn of the bots that are at work, by their ids. */
  const turnLogs = new Map<string, TurnLog>()
  /** What studies of fills read later, by the ids of the bots that are at work. */
  const studyLogs = new Map<string, StudyLog>()
  /** What the decisions of the paper bots at work were made from, by their ids. */
  const predictionLogs = new Map<string, PredictionLog>()
  /** How old the events are when this thread hears them. Null for a member's bot and on the demo exchange. */
  let threadAges: ThreadAges | null = null
  let momentsOf: OrderClock["momentsOf"] = () => null
  const orderNotes = new OrderNotes({
    clock,
    momentsOf: (clientId) => momentsOf(clientId),
  })

  /** Writes a line to the output and to the pages of these bots. */
  const logTo =
    (pages: readonly ActivityLog[], prefix = ""): Log =>
    (level, message, about) => {
      toOutput(level, prefix + message, about)
      for (const page of pages)
        page.add({
          ts: clock.now(),
          level,
          kind: "bot",
          ticker: null,
          text: message,
        })
    }
  /** What concerns the whole process is on the page of every bot. */
  const log = logTo(activities)

  const traceTo =
    (page: ActivityLog, prefix: string) =>
    (line: TraceLine, runId: string | null): void => {
      const about = line.ticker === null ? "" : `${line.ticker}: `
      const event = line.kind === "minute" ? "rule_turn" : "order_news"
      toOutput(line.level, prefix + about + line.text, { event, runId })
      page.add({ ...line, ts: clock.now() })
    }

  /** The last lines say why the process ended, so they are waited for, but not for long. */
  const saveLastLines = (): Promise<unknown> => {
    orderNotes.close()
    const logs = [
      ...[...activities, ...turnLogs.values()],
      ...[...studyLogs.values(), ...predictionLogs.values()],
    ]
    return Promise.race([
      Promise.all([...logs.map((kept) => kept.close()), threadAges?.close()]),
      new Promise<void>((done) => clock.after(LAST_LINES_MS, done)),
    ])
  }

  const run = async (): Promise<number> => {
    const config = readConfig(env)
    const { switches } = config
    const shared = openLastingDocuments(env, (settings) =>
      clients.openDocuments(settings)
    )
    const viewer = member?.viewer ?? (await getViewer())
    botId = viewer.userId
    const tradeKey = member ? MEMBER_BOT : await findTradeKey(env, viewer)
    const journal = await openJournal(env, {
      remote: shared,
      now: () => clock.now(),
      log: toOutput,
      recover: bookRecovery({
        log: toOutput,
        async bookkeeper(mode, books) {
          const now = (): number => clock.now()
          if (mode === "demo") {
            const { credentials } = await findKey(env, viewer, "demo")
            return credentials
              ? kalshiBookkeeper(credentials, DEMO_HOSTS, now, undefined)
              : "There is no key for the demo exchange."
          }
          return tradeKey.credentials
            ? kalshiBookkeeper(
                tradeKey.credentials,
                LIVE_HOSTS,
                now,
                kalshiAccountOf(books, switches)
              )
            : tradeKey.why
        },
      }),
    })
    const orderTimes = new OrderTimes(
      () => clock.now(),
      (clientId, times) => {
        const run = [...bots.values()]
          .map(({ trader }) => trader.state?.run?.id)
          .find((id) => id !== undefined && isOrderOf(id, clientId))
        toOutput("info", timesWords(clientId, times), {
          event: "order_times",
          runId: run,
          times,
        })
      }
    )
    momentsOf = (clientId) => orderTimes.momentsOf(clientId)
    const store = orderTimes.watch(journal ?? shared)
    // The demo exchange has times of its own.
    if (!member && !switches.allowDemo)
      threadAges = new ThreadAges({
        ...{ store, viewer },
        now: () => clock.now(),
        tell: (problem) => {
          toOutput("warn", problem, { event: "ages_stopped" })
        },
      })
    const {
      crew,
      startedTs,
      isFirst,
      runs,
      attempt = 1,
      holder: processHolder,
      onBegin,
    } = place ?? alone(clock.now())
    // A thread that follows one that died takes over from it, as a new process does.
    const holder = attempt === 1 ? processHolder : `${processHolder}-${attempt}`
    // Before the first look, which reads the books.
    const restartPlace = await openRestartPlace(
      env,
      processHolder,
      toOutput,
      !isFirst
    )
    const ranBefore = (other: string): boolean =>
      (attempt > 1 &&
        (other === processHolder || other.startsWith(`${processHolder}-`))) ||
      (restartPlace?.ranBefore(other) ?? false)
    const shiftEndsTs =
      config.shiftMs === null ? null : startedTs + config.shiftMs
    // Before the first wait: a stop that comes while the bot still starts must not get lost.
    for (const signal of ["SIGTERM", "SIGINT"] as const)
      clients.signals.on(signal, () => {
        log("info", `Told to stop with ${signal}. Handing over.`, {
          event: "bot_told_to_stop",
        })
        crew.leave()
      })
    clients.signals.on("unhandledRejection", (error) => {
      log(
        "error",
        `Something failed that nobody handled: ${sentence(reasonOf(error))}`,
        { event: "unhandled" }
      )
    })

    const tellOfList = inputNews(log, "The list of your bots")
    const readListNow = async (): Promise<void> => {
      let problem: string | null = null
      try {
        const list = await readBotList(shared, viewer)
        if (list) crew.read(list)
        else {
          problem = "It is damaged, so no bot is added and none is taken away."
          // At a start there is nothing to go on with. The two bots from before the list are always there.
          if (crew.list === null) crew.read({ bots: OLD_BOTS, changed: {} })
        }
      } catch (error) {
        problem = sentence(reasonOf(error))
      }
      tellOfList(problem, clock.now())
    }
    let listRead: Promise<void> | null = null
    /**
     * Reads the list of bots for all threads. A list that cannot be read changes nothing: the bots go on.
     * One read at a time: a slow one that ended after a later one would bring the older list back.
     */
    const readList = (): Promise<void> =>
      (listRead ??= readListNow().finally(() => {
        listRead = null
      }))
    /** Nobody can say which bots there are before the list has been read, and without the store none could trade. */
    const listKnown = async (): Promise<void> => {
      const isWaiting = (): boolean => crew.list === null && !crew.isToldToLeave
      while (isWaiting()) {
        // Every other thread hears it from the first one.
        if (isFirst) await readList()
        if (isWaiting())
          await new Promise<void>((done) => clock.after(LIST_RETRY_MS, done))
      }
    }

    /** The bots of the list that this thread runs. The demo exchange has other prices, so there only the paper bot from before trades. */
    const wanted = (): ListedBot[] =>
      member?.runs.slice() ??
      crew.bots.filter((bot) =>
        switches.allowDemo ? bot.id === "paper" : runs(bot)
      )
    /** Where the lines about a bot go. Its page is there before the bot is, so that it says why nothing starts. */
    const pages = new Map<string, ActivityLog>()
    const pageOf = (bot: ListedBot): ActivityLog => {
      const page =
        pages.get(bot.id) ??
        new ActivityLog({ store, viewer: ownerOfBot(viewer, bot), holder })
      pages.set(bot.id, page)
      if (!activities.includes(page)) activities.push(page)
      return page
    }
    // Wrong settings are said also while the store does not answer, on the pages of the bots that are always there.
    if (isFirst)
      await Promise.race([
        readList(),
        new Promise<void>((done) => clock.after(FIRST_LIST_MS, done)),
      ])
    if (crew.list) wanted().forEach(pageOf)
    else (member?.runs ?? OLD_BOTS.filter(runs)).forEach(pageOf)

    // Prices come from the exchange that is traded on: the demo exchange has books of its own.
    // Prices are the same for everybody, so a member's process reads them with the key of the system.
    const key = await findKey(
      env,
      member ? await getViewer() : viewer,
      switches.allowDemo ? "demo" : "read"
    )
    // On a server nobody reads a warning. A bot without a key would run for weeks and hardly trade.
    if (!key.credentials && env.NODE_ENV === "production")
      throw new ConfigError(
        `On a server the bot does not start without live prices. ${key.whyPolling ?? ""} Set ${switches.allowDemo ? "KALSHI_DEMO_API_KEY_ID and KALSHI_DEMO_PRIVATE_KEY to a key of the demo exchange" : "KALSHI_API_KEY_ID and KALSHI_PRIVATE_KEY to your Kalshi key"}.`
      )
    await listKnown()
    if (crew.isToldToLeave) return EXIT.done
    wanted().forEach(pageOf)
    if (key.whyPolling) log("warn", key.whyPolling, { event: "prices" })
    if (!key.credentials)
      log(
        "warn",
        "Without a key, prices are read once a second. When Kalshi answers slowly they are too old for the limits, and orders are refused.",
        { event: "prices" }
      )
    // One hub and one engine for every series that is followed: Bitcoin's 15-minute
    // contracts, and what `desk.follow` names. All hubs share the key's allowance of requests.
    // Counted once, so a thread that comes later slows down itself and not the others.
    const budget = hubBudget(
      () => clock.now(),
      member
        ? MEMBER_PARTS
        : place === undefined
          ? 1
          : 1 + crew.otherThreads.length
    )
    const lateMessages = new LateMessages({
      now: () => clock.now(),
      steady: () => clock.measure.base(),
      log,
    })
    const frameTimes = new FrameTimes({
      clock,
      steady: () => clock.measure.base(),
      clockGapMs: () => clock.gapMs(),
      bots: () =>
        [...bots].flatMap(([id, { trader, wouldLook }]) =>
          trader.state?.run?.endedTs === null
            ? [{ wouldLook, keep: (one) => turnLogs.get(id)?.addFrame(one) }]
            : []
        ),
    })
    /** What the connections bring beside the prices. Each event changes it in place, so nothing ever queues here. */
    const live = new LiveInputs({
      book: (ticker) => desk.book(ticker),
      indexOf: (ticker) => upDownOfTicker(ticker)?.coin.index ?? null,
    })
    const hearMarket = (event: MarketEvent): void => {
      live.hear(event)
      const ticker = tickerOf(event)
      if (ticker !== null) {
        const series = seriesOf(ticker)
        for (const { followsChangesOf, meter, wake } of bots.values())
          if (followsChangesOf(series)) {
            meter.hear()
            wake()
          }
      }
      // Last, so that nothing that trades waits for it.
      threadAges?.hear(event)
    }
    /** Null while no rule of this thread has asked a package for odds: then nothing of it exists here. */
    let packageOdds: PackageOdds | null = null
    const { packageWire, underlyingCharts } = clients
    /** Does nothing before a rule of this thread has asked a package for odds. */
    const underlyings =
      underlyingCharts &&
      new UnderlyingSeconds({
        ...{ rest: underlyingCharts, clock, log },
        // No hub has these prices. Without them the desk opens nothing there, whatever the odds.
        // `orderTimes` is left out: no order says which of them it went by, and it would go through a whole hour of them for each one.
        onIndex: (event) => {
          desk.hear(event)
          packageOdds?.hear(event)
        },
      })
    const desk = createDesk({
      openHub: (of) =>
        clients.openHub({
          ...key,
          watchExchanges: (asked) =>
            watchExchanges({
              ...asked,
              onQuote(quote) {
                frameTimes.hear()
                asked.onQuote(quote)
              },
            }),
          of,
          budget,
          clock,
          measure: clock.measure,
          ...(switches.allowDemo && { hosts: DEMO_HOSTS }),
          onMarketEvent: hearMarket,
        }),
      onIndex: (event) => {
        orderTimes.hear(event, clock.now())
        packageOdds?.hear(event)
      },
      // Every connection, not only the home coin's that the listeners hear of.
      onHealth: (series, feeds) => {
        lateMessages.hear(series, feeds)
      },
      inputs: {
        learned: {},
        events: [],
        // The engine sizes hand trades with these. The bot's sizes come from its rule and its limits.
        settings: { bankroll: DEFAULT_MONEY.bankroll, risk: "standard" },
      },
    })
    /** How far the trust had learned that the engine has right now. */
    const learnedThrough: Record<"usual" | "nightly", Learning["through"]> = {
      usual: {},
      nightly: {},
    }
    const learnedProblem = learnedNews()
    const readNightly = createNightlyReader(store)
    const readNews = createNewsReader(store, (events) => {
      desk.update({ events })
    })
    const tellOfInputs = {
      learned: inputNews(log, "What the app has learned"),
      nightly: inputNews(log, "The nightly numbers"),
      news: inputNews(log, "The news calendar"),
    }
    /** The strategies of a trader's run, while it is on. */
    const legsOn = (trader: Trader): readonly TradedLeg[] => {
      const run = trader.state?.run
      return run?.endedTs === null ? legsOfRun(run, DEFAULT_SERIES) : []
    }
    /** The books of all bots of this thread, as far as they have been read. */
    const books = (): Books[] =>
      [...bots.values()].flatMap(({ trader }) => trader.state ?? [])
    /** The series that a run is on for right now, by odds that rest on these numbers. */
    const traded = (numbers?: Numbers): string[] =>
      seriesLearned(books().flatMap(legsTraded), numbers)
    /** The same for the strategies that need the night alone. */
    const onNight = (): string[] => seriesOnNight(books().flatMap(legsTraded))
    /** One for each thing that a coin's odds need, so that each says once when it fails and when it is back. */
    const coinNews = new Map<string, ReturnType<typeof inputNews>>()
    const tellOf = (name: string): ReturnType<typeof inputNews> => {
      const known = coinNews.get(name) ?? inputNews(log, name)
      coinNews.set(name, known)
      return known
    }
    // One process at a time for the whole container, whose memory has no room for one beside each thread.
    const startSelfLearning = isFirst ? clients.startSelfLearning : undefined
    const selfLearning =
      startSelfLearning &&
      createSelfLearning({
        clock,
        log,
        start: startSelfLearning,
        onMemory: (outOfMemoryTs) => {
          crew.sayLearner(outOfMemoryTs)
        },
      })
    const refresh = async (): Promise<void> => {
      const now = clock.now()
      const got: { learning?: Learning; nightly?: NightlyReading } = {}
      const read = async (
        tell: (problem: string | null, now: number) => void,
        part: Promise<string | null>
      ): Promise<void> => {
        tell(
          await part.catch((error: unknown) => sentence(reasonOf(error))),
          now
        )
      }
      await Promise.all([
        // Each coin's odds rest on its own last hours, and each series on what was learned about it.
        // Not for a series of `PACKAGE_SERIES`: Kalshi draws no such chart, and no odds of ours rest on one.
        ...desk.followed().flatMap(({ series, coin }) =>
          upDownOf(series) === null
            ? []
            : read(
                tellOf(`${coin.name}'s last hours`),
                clients.readMinutes(now, coin).then((history) => {
                  const { closes } = history
                  if (closes.length > 0) desk.addCloses(series, closes)
                  return hoursNews(history, coin, now)
                })
              )
        ),
        read(
          tellOfInputs.learned,
          readLearning(store).then((learning) => {
            got.learning = learning
            desk.update({ learned: learning.learned })
            learnedThrough.usual = learning.through
            return learnedProblem(learning, traded(), now)
          })
        ),
        // Read for every bot, so that a strategy which goes by them has them at its first look.
        read(
          tellOfInputs.nightly,
          readNightly().then(
            (reading) => {
              got.nightly = reading
              desk.update({ nightly: reading.numbers })
              learnedThrough.nightly = reading.through
              return nightNews(reading, traded("nightly"), now, onNight())
            },
            (error: unknown) => {
              // Nobody misses them while no strategy goes by them.
              if ([...traded("nightly"), ...onNight()].length === 0) return null
              throw error
            }
          )
        ),
        read(tellOfInputs.news, readNews()),
      ])
      // By Kalshi's time only: a computer whose clock is wrong would find everything late.
      if (got.learning && got.nightly && clock.measure.ahead() !== null)
        selfLearning?.look(
          now,
          learnedSoFar(got.learning, got.nightly, [
            namesLearned(books().flatMap(legsTraded)),
            ...crew.learned(),
          ]),
          standInFromOf(got.learning, got.nightly)
        )
      // Nothing is opened on a coin whose official index is away. Bitcoin never has this problem: see the desk.
      for (const { series, coin } of desk.followed())
        tellOf(`${coin.name}'s official index`)(desk.problem(series, now), now)
    }

    /** What Kalshi says about the official indexes, for the page. Null until it has said something. */
    let indexes: string | null = null
    /** News and nothing more: whatever Kalshi says, or does not, the bot trades by the readings that arrive. */
    const askForIndexes = async (): Promise<void> => {
      if (!key.credentials) return
      const ids = await clients.askIndexList({
        credentials: key.credentials,
        now: () => clock.now(),
        ...(switches.allowDemo && { url: DEMO_HOSTS.socket }),
      })
      indexes = indexesSent(ids)
      log(
        "info",
        indexes ??
          "Kalshi did not say which official indexes it sends to this key. The bot sees for itself which ones arrive.",
        { event: "prices" }
      )
    }

    const findResult = resultFinder(clients.rest, (problem) =>
      log("warn", problem, { event: "result_without_value" })
    )
    const saveHistory = async (history: BotHistory): Promise<void> => {
      const db = await clients.getDb()
      if (db) await saveBotHistory(db, viewer, history)
    }
    const deletedRuns = async (): Promise<string[]> => {
      const db = await clients.getDb()
      const rows = db ? await listDeletedRuns(db, viewer) : []
      return rows.map(({ runId }) => runId)
    }

    /**
     * Every order is timed. With a journal the lease is looked at once more before it leaves.
     * A bot with real money sees its part of the account that it shares with the others.
     */
    const openFor = (
      bot: ListedBot,
      owner: BotOwner,
      tell: (allotment: Allotment) => void
    ): TraderOptions["open"] => {
      const own = venueOpener({
        switches,
        holder,
        demoKey: switches.allowDemo ? key.credentials : null,
        tradeKey: owner.side === "real" ? tradeKey : PAPER_BOT,
        gateway: { now: () => clock.now() },
        paperTrace: (step) => orderNotes.hearPaper(step),
      })
      const open = openShared(own, bot, crew, switches, tell)
      return (...about) => {
        const venue = open(...about)
        orderTimes.follow(venue.gateway)
        orderNotes.follow(bot.id, venue.gateway, (note) => {
          const run = bots.get(bot.id)?.trader.state?.run?.id
          const isOwn = run !== undefined && isOrderOf(run, note.clientId)
          studyLogs.get(bot.id)?.add(isOwn ? { ...note, runId: run } : note)
        })
        return journal === null
          ? venue
          : guarded(venue, {
              mayOpen: () => journal.mayOpen(owner),
              mayClose: () => journal.mayClose(owner),
              isLatest: restartPlace?.isLatest,
              now: () => clock.now(),
            })
      }
    }
    /** The bots that this thread runs right now, by their ids. */
    const bots = new Map<string, RunningBot>()
    const traderOf = (
      bot: ListedBot,
      page: ActivityLog,
      meter: ChangeMeter
    ): Trader => {
      const owner = ownerOfBot(viewer, bot)
      const prefix = prefixOf(bot)
      let allotment: Allotment | null = null
      const turns = new TurnLog({ store, viewer: owner })
      turnLogs.set(bot.id, turns)
      const study = new StudyLog({
        store,
        viewer: owner,
        now: () => clock.now(),
      })
      studyLogs.set(bot.id, study)
      const predictions = predictionLogOf(bot, {
        ...{ store, viewer: owner },
        now: () => clock.now(),
      })
      if (predictions) predictionLogs.set(bot.id, predictions)
      return new Trader({
        store,
        ...(journal !== null && { timing: { storeWaitMs: STORE_WAIT_MS } }),
        viewer: owner,
        holder,
        ranBefore,
        switches,
        // What the Bot page shows until the owner sets another account value there.
        paperCash: DEFAULT_MONEY.bankroll,
        shiftEndsTs,
        // The trader sees every contract that is listed, and asks for itself whether it may open anything there: what it holds it sells either way.
        engine: { view: desk.viewDespiteProblem },
        ...(packageWire && {
          packageOdds: (view, modelVersion) => {
            packageOdds ??= new PackageOdds(packageWire(), randomUUID())
            underlyings?.want(view.spec.coin)
            return packageOdds.oddsOf(view, modelVersion, () => {
              bots.get(bot.id)?.wake()
            })
          },
        }),
        learnedThrough: (series, numbers) =>
          learnedThrough[numbers ?? "usual"][series],
        seriesProblem: (series, now, rule) =>
          member?.sharedOnly.problem(rule, now) ??
          crew.seriesTaken(bot, series) ??
          desk.problem(series, now),
        // A plan with one rule stays on Bitcoin, whatever other coins this process follows.
        series: DEFAULT_SERIES,
        open: openFor(bot, owner, (now) => {
          allotment = now
        }),
        // The demo exchange settles its own markets. The public read above asks the real one.
        findResult: switches.allowDemo ? undefined : findResult,
        saveHistory: env.DATABASE_URL ? saveHistory : undefined,
        deletedRuns: env.DATABASE_URL ? deletedRuns : undefined,
        indexes: () => indexes,
        allotment: () => allotment,
        ...(bot.side === "real" && {
          cashPeers: (account) =>
            cashPeers(sharersOf(crew.claims(), bot.id, account), bot.id),
        }),
        // Many paper bots would read their commands all day for nothing. The bots with real money do not rely on the list for a stop.
        ...(owner.botId !== undefined &&
          bot.side === "paper" && {
            hasNewCommands: (revision) => crew.hasNewCommands(bot.id, revision),
          }),
        orderClock: orderTimes,
        learnerOutOfMemoryTs: () => crew.learnerOutOfMemoryTs,
        clockGapMs: () => clock.gapMs(),
        pings: () => ({ sinceTs: startedTs, ...clock.measure.pings }),
        lateMessages: () => {
          const thread = crew.threadOf(bot)
          return { ...lateMessages.report(), ...(thread && { thread }) }
        },
        log: calmly(logTo([page], prefix), () => clock.now()),
        trace: traceTo(page, prefix),
        turns: (turn) => {
          turns.add(turn)
        },
        live,
        meter,
        decisions: (decision) => {
          turns.addDecision(decision)
        },
        study: (note) => {
          study.add(note)
        },
        ...(predictions && {
          predictions: (seen) => {
            predictions.add(seen)
          },
        }),
      })
    }

    const tellOfPrices = priceNews(log)
    const tellOfClock = clockNews(log, () => clock.gapMs())
    const stopBeating = clock.every(BEAT_MS, () => {
      lateMessages.beat()
    })
    const followed = new FollowedMarkets()
    /** One look. It never throws: what goes wrong is in the status. */
    const look = async (
      bot: ListedBot,
      trader: Trader,
      page: ActivityLog,
      now: number
    ): Promise<void> => {
      await trader.look(now)
      // Also of a bot that still waits for the lease: see `booksToHear`.
      followSeries(
        [...bots.values()].flatMap(({ trader }) => {
          const heard = trader.booksToHear
          return heard ? seriesNeeded(heard) : []
        })
      )
      followed.forget(now)
      // Not waited for: the page's log must never hold up a trade.
      void page.flush(now)
      void turnLogs.get(bot.id)?.flush(now)
      void studyLogs.get(bot.id)?.flush(now)
      void predictionLogs.get(bot.id)?.flush(now)
      const took = clock.now() - now
      if (took > SLOW_LOOK_MS)
        logTo([page], prefixOf(bot))(
          "warn",
          `One look took ${Math.round(took / 1_000)} seconds.`,
          { event: "look_slow", runId: trader.state?.run?.id }
        )
    }
    /** Whether nothing is left to wait for once no bot is at work. */
    const isOver = (): boolean =>
      crew.isToldToLeave ||
      !isFirst ||
      (shiftEndsTs !== null && clock.now() >= shiftEndsTs)
    /** A bot has handed over. The last lines of the process still go to the pages of those that were there until the end. */
    const end = (id: string, page: ActivityLog): void => {
      orderNotes.close(id)
      bots.delete(id)
      if (isOver()) return
      pages.delete(id)
      activities.splice(activities.indexOf(page), 1)
      void page.close()
      void turnLogs.get(id)?.close()
      turnLogs.delete(id)
      void studyLogs.get(id)?.close()
      studyLogs.delete(id)
      void predictionLogs.get(id)?.close()
      predictionLogs.delete(id)
    }
    /** Puts a bot to work. It hears everything from now on, and looks for the first time once `ready` resolves. */
    const begin = (bot: ListedBot, ready: Promise<unknown>): void => {
      const page = pageOf(bot)
      const meter = new ChangeMeter({
        steady: () => clock.measure.base(),
        load: threadLoad,
      })
      const trader = traderOf(bot, page, meter)
      threadAges?.begin(bot, crew.threadOf(bot) ?? FIRST_THREAD)
      /** The series whose events are worth a look: see `seriesNeeded`. Worked out once a look, not once an event. */
      let needed = new Set<string>()
      /** The series that a rule of the run follows at every change. Worked out with it. */
      let changing = new Set<string>()
      const loop = lookLoop({
        clock,
        look: async (now) => {
          await look(bot, trader, page, now)
          const { state } = trader
          needed = new Set(state ? seriesNeeded(state) : [])
          changing = seriesAtChanges(legsOn(trader))
          // The first thread knows its own paper bots.
          if (state && (bot.side === "real" || !isFirst))
            crew.say(bot.id, {
              ...wordOf(state, [...needed], switches),
              ...trader.cashPlace,
              learned: namesLearned(legsTraded(state)),
            })
        },
        isOver: () => trader.isGone,
        nextTurn: (ts) => followed.nextTurn(legsOn(trader), ts),
      })
      bots.set(bot.id, {
        trader,
        wake: () => {
          loop.wake()
        },
        wouldLook: (begins) => {
          loop.wouldLook(begins)
        },
        isAbout: (event) => followed.isAbout(event, needed),
        followsChangesOf: (series) => changing.has(series),
        meter,
        ended: ready
          .then(() => loop.run())
          .then(() => {
            end(bot.id, page)
          }),
      })
      const now = clock.now()
      for (const event of desk.snapshot()) trader.hear(event, now)
    }
    /** Begins what is new on the list and ends what is gone from it. */
    const follow = (ready: Promise<unknown>): void => {
      if (crew.isToldToLeave) {
        for (const { trader } of bots.values()) trader.leave()
        selfLearning?.stop()
        return
      }
      const list = wanted()
      const ids = new Set(list.map(({ id }) => id))
      for (const [id, { trader }] of bots) if (!ids.has(id)) trader.leave()
      for (const bot of list) if (!bots.has(bot.id)) begin(bot, ready)
    }
    const hear = (event: LiveEvent): void => {
      const now = clock.now()
      tellOfPrices(event)
      tellOfClock(event)
      followed.hear(event)
      orderTimes.hear(event, now)
      orderNotes.hear(event, now)
      for (const { trader, wake, isAbout, meter } of bots.values()) {
        trader.hear(event, now)
        if (!isAbout(event)) continue
        meter.hear()
        wake()
      }
    }

    let start = (): void => undefined
    /** Resolves once the odds have what they rest on. */
    const ready = new Promise<void>((done) => {
      start = done
    })
    let hearNews = (): void => undefined
    const stopFollowing = crew.onNews(() => {
      follow(ready)
      hearNews()
    })
    follow(ready)
    onBegin?.({ shiftEndsTs, hasOthers: !switches.allowDemo })
    log(
      "info",
      `The bot ${holder} starts. It trades on paper${member ? " alone, for a user of the owner's" : switches.allowDemo ? " or on the demo exchange" : " and with real money, each when you start it"}.${config.shiftMs === null ? "" : ` Its shift lasts ${config.shiftMs / MINUTE} minutes.`}`,
      { event: "bot_started" }
    )
    desk.snapshot().forEach(hear)
    const leave = desk.on(hear)
    desk.start()
    // A look by a clock that is wrong could take a lease that still runs, or miss the end of one.
    await Promise.all([
      refresh(),
      key.credentials && clock.known(CLOCK_WAIT_MS),
    ])
    const stopRefreshing = clock.every(MINUTE, () => void refresh())
    // A timer of its own: no look waits for it.
    const stopAging = clock.every(
      MINUTE,
      () => void threadAges?.flush(clock.now())
    )
    // Once for a process, and after the prices have their lines.
    const stopAsking = clock.after(ASK_INDEXES_MS, () => void askForIndexes())
    // The one place that tells the desk what to follow: the coins of the runs that are on, and of what is still held.
    const followSeries = seriesFollower(desk, log, () => void refresh())

    start()
    const stopReading = isFirst
      ? clock.every(LIST_MS, () => void readList())
      : () => undefined

    // Each bot looks for itself, and none waits for another.
    while (bots.size > 0 || !isOver()) {
      await Promise.race([
        new Promise<void>((done) => {
          hearNews = done
        }),
        ...[...bots.values()].map(({ ended }) => ended),
      ])
      // One that was put on the list again while it ended.
      if (!isOver()) follow(ready)
    }
    stopReading()
    stopFollowing()
    selfLearning?.stop()
    stopRefreshing()
    stopBeating()
    stopAging()
    underlyings?.stop()
    frameTimes.stop()
    stopAsking()
    leave()
    desk.stop()
    return EXIT.done
  }

  let code: number
  try {
    code = await run()
  } catch (error) {
    const isSettings = error instanceof ConfigError
    log(
      "error",
      isSettings
        ? error.message
        : `The bot could not start: ${sentence(reasonOf(error))}`,
      { event: "bot_not_started" }
    )
    code = isSettings ? EXIT.wrongSettings : EXIT.failed
  }
  await saveLastLines()
  return code
}
