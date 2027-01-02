/**
 * The Bot page with made-up numbers, for the gallery. No bot ran and nothing
 * was sent: the buttons open their dialogs, and every command is answered
 * with a no.
 */
import type { SpeedReport } from "@ktrader/core/records/speed"
import type { TurnReport } from "@ktrader/core/records/turn-counts"
import type {
  BotControl,
  BotStatus,
  BotTurn,
  EdgeStatus,
  EquityPoint,
  Order,
  SignalEntry,
  SignalLine,
} from "@ktrader/core"
import {
  DEFAULT_EDGE,
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  edgeSentence,
  planFor,
  readEdge,
  ruleChecksum,
  SIGNAL_GENESIS,
  signalCosts,
} from "@ktrader/core"
import { booksAgreement } from "@ktrader/core/records/books-check"
import type { BooksDay } from "@ktrader/core/records/books-check"
import {
  orderStats,
  tradeOf,
  tradeStats,
} from "@ktrader/core/records/bot-trades"
import type { OwnTrade } from "@ktrader/core/records/own-trades"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import { buys, readingNow } from "@ktrader/core/sim/turn-reading"
import type { TurnReading } from "@ktrader/core/sim/turn-reading"
import { formatMarket } from "@ktrader/kalshi/tickers"
import * as React from "react"

import type { BotHistory, CommandEntry, RecordView } from "@/app/bot/api"
import { readingOf } from "@/app/bot/reading"
import type { Tab } from "@/app/bot/tabs"
import {
  equityOf,
  SAMPLE_NOW,
  sampleBot,
  stoppedBot,
  windowQuote,
  windowSpec,
} from "@/app/kit/samples"
import { sampleLedger } from "@/app/kit/sample-ledger"
import { sampleMarks } from "@/app/kit/sample-marks"
import type { BotData, BotHandlers } from "@/components/bot/data"
import { BotHeader, BotView } from "@/components/views/bot"

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const RUN = "sample-run"
const RUN_START = SAMPLE_NOW - 2 * HOUR
/** The prices of these samples are in the middle, where the rule of every minute buys. */
const RULE_PLAN = planFor(EVERY_MINUTE)
const CHECKSUM = ruleChecksum(RULE_PLAN.rule)

const [position] = sampleBot.positions
const [waiting] = sampleBot.openOrders
const TICKER = position?.ticker ?? ""
const CLOSE = SAMPLE_NOW + 6 * MINUTE + 42 * SECOND

/** A day of looks, most of them at a fair price. */
const SPEED: SpeedReport = {
  sinceTs: SAMPLE_NOW - 26 * 60 * MINUTE,
  day: {
    index: { count: 1_248, middleMs: 600, slowMs: 1_400 },
    minute: { count: 1_248, middleMs: 0, slowMs: 59_000 },
  },
}

const COUNTS: TurnReport = {
  sinceTs: SAMPLE_NOW - 26 * 60 * MINUTE,
  today: {
    bought: 9,
    fair: 412,
    no_odds: 14,
    spread: 22,
    ordered: 9,
    filled: 7,
    unfilled: 2,
    markets: 3,
  },
  day: {
    bought: 37,
    fair: 1_102,
    no_odds: 61,
    spread: 48,
    off: 12,
    ordered: 37,
    filled: 27,
    partly: 1,
    unfilled: 9,
    markets: 12,
  },
  run: {
    bought: 13,
    fair: 260,
    no_odds: 9,
    ordered: 13,
    filled: 11,
    unfilled: 2,
    markets: 3,
  },
  windows: [
    {
      openTs: CLOSE - 15 * MINUTE,
      closeTs: CLOSE,
      tally: { bought: 2, fair: 6, ordered: 2, filled: 2, markets: 1 },
    },
    {
      openTs: CLOSE - 30 * MINUTE,
      closeTs: CLOSE - 15 * MINUTE,
      tally: { fair: 11, no_odds: 2, spread: 1 },
    },
    {
      openTs: CLOSE - 45 * MINUTE,
      closeTs: CLOSE - 30 * MINUTE,
      tally: { off: 13 },
    },
  ],
}

/** The log from its first line on. The chain values are placeholders: the gallery shows no hash. */
const chained = (lines: SignalLine[]): SignalEntry[] =>
  lines.map((line, i) => ({
    seq: i + 1,
    prev: SIGNAL_GENESIS,
    hash: SIGNAL_GENESIS,
    line,
  }))

/** A second after the turn with eleven minutes left. */
const BOUGHT = SAMPLE_NOW - 4 * MINUTE - 17 * SECOND
const HELD_BACK = "It would hold more than $10.00 in one contract."

/** What the rule makes of a price and of the odds of UP, by the bot's own code. */
const judged = (
  ts: number,
  bid: number | null,
  ask: number | null,
  chance: number
): TurnReading =>
  readingNow(RULE_PLAN.rule, {
    ts,
    spec: windowSpec,
    bid,
    ask,
    bidQty: 41_200,
    askQty: 38_500,
    quoteAgeMs: 0,
    model: chance,
    blended: chance,
    lastWindowSd: null,
    newsWindow: false,
    past: { mid: () => null, index: () => null, bigNet: () => null },
  })

/** The same rule on the prices that the sample's desk shows. */
export const sampleCall: TurnReading = judged(
  SAMPLE_NOW,
  windowQuote.bid,
  windowQuote.ask,
  0.63
)

/** The bot's decisions so far: minutes left, best bid and ask, the odds of UP. */
const TURNS: BotTurn[] = (
  [
    [14, 4900, 5100, 0.516],
    [13, 5000, 5200, 0.528],
    [12, 5300, 5500, 0.592],
    [11, 5300, 5500, 0.613],
    [10, 5700, 5900, 0.601],
    [9, 5800, 6000, 0.604],
    [8, 5600, 5800, 0.588],
    [7, 5500, 5700, 0.579],
  ] as const
).map(([left, bid, ask, chance]) => {
  const turn = CLOSE - left * MINUTE
  const reading = judged(turn + SECOND, bid, ask, chance)
  return {
    ...reading,
    turn,
    qty: buys(reading) ? 1000 : null,
    refused: left === 12 ? HELD_BACK : null,
  }
})

/**
 * What the sample bot measured of its strategy. The numbers are made up: 200
 * settled orders of 5 contracts each made $10.00, where the strategy expected
 * $40.00 of them.
 */
const MEASURED = readEdge(
  {
    ts: SAMPLE_NOW,
    orders: 200,
    contracts: 1_000,
    expected: 8_000_000,
    made: 2_000_000,
    expectedMoney: 40_000_000,
    madeMoney: 10_000_000,
  },
  SAMPLE_NOW,
  DEFAULT_EDGE
)
const SAMPLE_EDGE: EdgeStatus = {
  ...MEASURED,
  follows: true,
  sentence: edgeSentence(MEASURED, true),
}

/** The sample's owner bought by hand as well, a little later. */
const OWN: OwnTrade[] = [
  { ticker: TICKER, side: "yes", price: 5600, ts: BOUGHT + 20 * SECOND },
]

/** Two finished days. On the older one Kalshi settled a market the other way, and one on another coin counts in the profit alone. */
const BOOK_DAYS: BooksDay[] = [
  {
    ...{ day: "2026-12-27", comparedTs: SAMPLE_NOW - 11 * 3_600_000 },
    ...{ orders: 0, markets: 12, runs: 1, unfollowed: 0 },
    ...{ waiting: 0, totals: null },
    ...{ differences: [], more: 0 },
  },
  {
    ...{ day: "2026-12-26", comparedTs: SAMPLE_NOW - 35 * 3_600_000 },
    ...{ orders: 0, markets: 9, runs: 1, unfollowed: 1 },
    ...{ waiting: 1, totals: null, more: 0 },
    differences: [
      {
        ...{ kind: "result", ticker: TICKER, orderId: null },
        ...{ booked: 10_000, kalshi: 0 },
      },
      {
        ...{ kind: "profit", ticker: TICKER, orderId: null, runId: "run-1" },
        ...{ booked: 6_000_000, kalshi: -4_000_000 },
      },
    ],
  },
]
const BOOKS: BotHistory["books"] = {
  ...{ state: "ready", days: BOOK_DAYS, cash: null, problem: null },
  agreement: booksAgreement(BOOK_DAYS),
}

const RUNNING_LINES: SignalLine[] = [
  {
    kind: "run",
    ts: RUN_START,
    runId: RUN,
    mode: "paper",
    rule: { checksum: CHECKSUM, counted: false },
    limits: DEFAULT_LIMITS,
  },
  {
    kind: "signal",
    ts: BOUGHT - 45 * SECOND,
    runId: RUN,
    ticker: TICKER,
    closeTs: CLOSE,
    side: "yes",
    reason: "The combined odds beat the price by 2.1¢ after the fee",
    quote: {
      ts: BOUGHT - 45 * SECOND - 300,
      bid: 5300,
      bidQty: 4200,
      ask: 5500,
      askQty: 3100,
    },
    book: null,
    model: 0.59,
    blended: 0.578,
    index: 50_101.3,
    order: null,
    refused: HELD_BACK,
  },
  {
    kind: "signal",
    ts: BOUGHT,
    runId: RUN,
    ticker: TICKER,
    closeTs: CLOSE,
    side: "yes",
    reason: "The combined odds beat the price by 3.4¢ after the fee",
    quote: {
      ts: BOUGHT - 250,
      bid: 5300,
      bidQty: 4200,
      ask: 5500,
      askQty: 3100,
    },
    book: null,
    model: 0.62,
    blended: 0.591,
    index: 50_109.8,
    order: {
      clientId: "sample-entry",
      book: "bid",
      price: 5500,
      qty: 1000,
      expiresTs: BOUGHT + 3 * SECOND,
    },
    refused: null,
  },
  {
    kind: "fill",
    ts: BOUGHT + 280,
    signal: 3,
    clientId: "sample-entry",
    price: 5500,
    qty: 1000,
    fee: 180_000,
    maker: false,
    fillTs: BOUGHT + 240,
  },
  {
    kind: "order",
    ts: BOUGHT + 300,
    signal: 3,
    clientId: "sample-entry",
    status: "filled",
    filledQty: 1000,
    error: null,
  },
  {
    kind: "quote",
    ts: BOUGHT + MINUTE,
    signal: 3,
    ticker: TICKER,
    afterMs: 60_000,
    quote: {
      ts: BOUGHT + MINUTE - 200,
      bid: 5500,
      bidQty: 2600,
      ask: 5700,
      askQty: 1900,
    },
    why: null,
  },
  {
    kind: "quote",
    ts: BOUGHT + 3 * MINUTE,
    signal: 3,
    ticker: TICKER,
    afterMs: 180_000,
    quote: {
      ts: BOUGHT + 3 * MINUTE - 400,
      bid: 5800,
      bidQty: 3300,
      ask: 6000,
      askQty: 2100,
    },
    why: null,
  },
]

const STOPPED_LINES: SignalLine[] = [
  ...RUNNING_LINES.map((line) =>
    line.kind === "run" ? { ...line, mode: "demo" as const } : line
  ),
  {
    kind: "stop",
    ts: SAMPLE_NOW - 40 * SECOND,
    runId: RUN,
    reason: "daily_loss",
    note: "Lost $25.10 today",
  },
]

const entry: Order = {
  clientId: "sample-entry",
  orderId: "sample-entry",
  ticker: TICKER,
  book: "bid",
  price: 5500,
  qty: 1000,
  tif: "ioc",
  postOnly: false,
  reduceOnly: false,
  expiresTs: BOUGHT + 3 * SECOND,
  reason: "The combined odds beat the price by 3.4¢ after the fee",
  status: "filled",
  filledQty: 1000,
  avgPrice: 5500,
  fees: 180_000,
  createdTs: BOUGHT,
  updatedTs: BOUGHT + 300,
  error: null,
}

const COMMANDS: CommandEntry[] = [
  {
    id: "sample-arm",
    ts: RUN_START - 20 * SECOND,
    userId: "owner",
    command: { kind: "arm", forMs: 4 * HOUR },
    outcome: { kind: "done", ts: RUN_START - 19 * SECOND, revision: 7 },
  },
  {
    id: "sample-limits",
    ts: RUN_START - 3 * MINUTE,
    userId: "owner",
    command: { kind: "limits", limits: DEFAULT_LIMITS },
    outcome: { kind: "done", ts: RUN_START - 3 * MINUTE + 800, revision: 6 },
  },
]

/** Made-up trades of about $50 each: every fourth one lost, and one without a result. */
const TRADES = Array.from({ length: 24 }, (_, n) =>
  tradeOf({
    ticker: formatMarket({
      series: "KXBTC15M",
      closeTs: CLOSE - n * 15 * MINUTE,
      strike: { kind: "updown" },
    }),
    ts: CLOSE - n * 15 * MINUTE - 8 * MINUTE,
    result: n === 0 ? null : n % 4 === 1 ? "no" : "yes",
    yesQty: 9_000 + (n % 5) * 1_000,
    yesValue: (9_000 + (n % 5) * 1_000) * (3_600 + (n % 6) * 600),
    noQty: 0,
    noValue: 0,
    fees: 1_500_000 + n * 10_000,
  })
)
const RECORD: RecordView = {
  trades: tradeStats(TRADES),
  orders: orderStats([
    {
      sent: 61,
      filled: 48,
      partly: 7,
      unfilled: 6,
      open: 0,
      qty: 312_000,
      filledQty: 263_000,
    },
  ]),
  recent: TRADES,
  parts: [],
}

/** Nothing is sent from the gallery. */
const HANDLERS: BotHandlers = {
  onCommand: () =>
    Promise.resolve({
      ok: false,
      text: "This is a sample page. Nothing was sent.",
    }),
  onCheck: () => undefined,
  onRun: () => undefined,
  onOlder: () => undefined,
  onOwnPrice: () =>
    Promise.resolve({
      ok: false,
      text: "This is a sample page. Nothing was saved.",
    }),
  onDeleteRun: () =>
    Promise.resolve({
      ok: false,
      text: "This is a sample page. Nothing was deleted.",
    }),
  onList: () =>
    Promise.resolve({
      ok: false,
      text: "This is a sample page. Nothing was changed.",
    }),
}

/** The page with tabs that open. The gallery's address stays as it is. */
function SampleBotView({ data }: { data: BotData }) {
  const { status } = data.reading
  const [tab, setTab] = React.useState<Tab>("run")
  const [run, setRun] = React.useState<string | null>(null)
  return (
    <BotView
      data={data}
      now={SAMPLE_NOW}
      tab={tab}
      onTab={setTab}
      askedRun={run}
      onAskedRun={setRun}
      handlers={HANDLERS}
      marks={status && sampleMarks(status)}
    />
  )
}

function botSample({
  status,
  equity,
  lines,
  control = {},
  turns = [],
  own = [],
}: {
  status: BotStatus
  equity: EquityPoint[]
  lines: SignalLine[]
  control?: Partial<BotControl>
  turns?: BotTurn[]
  own?: OwnTrade[]
}) {
  const entries = chained(lines)
  const last = entries.at(-1)
  const head = { seq: last?.seq ?? 0, hash: last?.hash ?? SIGNAL_GENESIS }
  const reading = readingOf({
    side: status.mode === "live" ? "real" : "paper",
    sample: null,
    now: SAMPLE_NOW,
    storage: "blob",
    commit: null,
    control: {
      revision: status.revision,
      updatedTs: RUN_START - 20 * SECOND,
      enabled: true,
      mode: status.mode,
      plan: RULE_PLAN,
      limits: DEFAULT_LIMITS,
      money: DEFAULT_MONEY,
      armedTs: RUN_START - 20 * SECOND,
      armedUntil: SAMPLE_NOW + 2 * HOUR,
      flattenOnStop: false,
      clearedOrders: [],
      ...control,
    },
    controlProblem: null,
    status: {
      ...status,
      rule: { checksum: CHECKSUM, counted: false },
      turns,
      ...(turns.length > 0 && { counts: COUNTS, speed: SPEED }),
      signals: head,
      money: DEFAULT_MONEY,
      // The bot reads shares of the account, and says what it measured of its strategy.
      shares: true,
      edge: SAMPLE_EDGE,
      paperOpenedTs: 0,
      prices: { source: "kalshi", lastTs: status.heartbeatTs - SECOND },
    },
    statusUnreachable: false,
  })
  const history: BotHistory = {
    now: SAMPLE_NOW,
    check: null,
    log: {
      state: "ready",
      entries: [...entries].reverse(),
      costs: signalCosts(entries),
    },
    orders: {
      state: "ready",
      runs: [
        {
          id: RUN,
          mode: status.mode,
          plan: RULE_PLAN,
          limits: DEFAULT_LIMITS,
          limitChanges: [
            {
              ts: SAMPLE_NOW - 10 * MINUTE,
              limits: { ...DEFAULT_LIMITS, maxOpenOrders: 2 },
            },
          ],
          startedTs: RUN_START,
          endedTs: status.stopReason ? SAMPLE_NOW - 40 * SECOND : null,
          stopReason: status.stopReason,
          pnl: status.pnlTotal,
          fees: status.feesTotal,
        },
      ],
      runId: RUN,
      orders:
        waiting && status.openOrders.length > 0
          ? // It sells what the first order bought.
            [{ ...waiting, reduceOnly: true }, entry]
          : [entry],
      older: null,
      equity,
    },
    record: {
      state: "ready",
      mode: status.mode,
      all: RECORD,
      run: null,
      every: { all: RECORD, run: null },
      runs: [
        {
          id: status.runId ?? "r1",
          startedTs: RUN_START,
          endedTs: status.stopReason ? SAMPLE_NOW - 40 * SECOND : null,
          stopReason: status.stopReason,
          markets: 3,
          sent: 13,
          filled: 11,
          qty: 13_000,
          pnl: status.pnlTotal,
        },
        {
          id: "sample-run-before",
          startedTs: RUN_START - 24 * 3_600_000,
          endedTs: RUN_START - 4 * 3_600_000,
          stopReason: "stopped_by_owner",
          markets: 12,
          sent: 104,
          filled: 91,
          qty: 91_000,
          pnl: 11_520_000,
        },
      ],
    },
    commands: { state: "ready", entries: COMMANDS },
    own: { state: "ready", trades: own },
    books: BOOKS,
  }
  return (
    <>
      <BotHeader name={status.mode === "live" ? "Real money" : "Paper"} />
      <SampleBotView
        data={{
          reading,
          history,
          historyProblem: null,
          check: {
            ts: SAMPLE_NOW - 12 * SECOND,
            ok: true,
            count: entries.length,
            head,
            expected: head,
            at: null,
            problem: null,
            checkpoint: null,
            notes: [],
          },
          ledger: sampleLedger(reading),
          ledgerProblem: null,
          scores: {},
          gone: [],
        }}
      />
    </>
  )
}

export const BOT_SAMPLES = {
  bot: botSample({
    status: sampleBot,
    equity: equityOf(5, -8.1),
    lines: RUNNING_LINES,
    turns: TURNS,
    own: OWN,
  }),
  "bot-stopped": botSample({
    status: stoppedBot,
    equity: equityOf(6, -31.4),
    lines: STOPPED_LINES,
  }),
}
