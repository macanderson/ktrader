/**
 * The Bot page with made-up numbers, for the gallery. No bot ran and nothing
 * was sent: the buttons open their dialogs, and every command is answered
 * with a no.
 */
import type {
  BotControl,
  BotPlan,
  BotStatus,
  EquityPoint,
  Order,
  SignalEntry,
  SignalLine,
} from "@ktrader/core"
import {
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  SIGNAL_GENESIS,
  signalCosts,
} from "@ktrader/core"
import {
  orderStats,
  tradeOf,
  tradeStats,
} from "@ktrader/core/records/bot-trades"
import { formatMarket } from "@ktrader/kalshi/tickers"

import type { BotHistory, CommandEntry, RecordView } from "@/app/bot/api"
import { readingOf } from "@/app/bot/reading"
import {
  equityOf,
  SAMPLE_NOW,
  sampleBot,
  samplePlaybook,
  sampleRule,
  silentBot,
  stoppedBot,
} from "@/app/kit/samples"
import type { PlaybookData } from "@/components/playbook"
import { BotHeader, type BotHandlers, BotView } from "@/components/views/bot"

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const RUN = "sample-run"
const RUN_START = SAMPLE_NOW - 2 * HOUR
const CHECKSUM = sampleBot.rule?.checksum ?? ""

const [position] = sampleBot.positions
const [waiting] = sampleBot.openOrders
const TICKER = position?.ticker ?? ""
const CLOSE = SAMPLE_NOW + 6 * MINUTE + 42 * SECOND

/** The log from its first line on. The chain values are placeholders: the gallery shows no hash. */
const chained = (lines: SignalLine[]): SignalEntry[] =>
  lines.map((line, i) => ({
    seq: i + 1,
    prev: SIGNAL_GENESIS,
    hash: SIGNAL_GENESIS,
    line,
  }))

const BOUGHT = SAMPLE_NOW - 3 * MINUTE - 35 * SECOND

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
    refused: "It would hold more than $10.00 in one contract.",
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
}

const RULE_PLAN: BotPlan = {
  kind: "rule",
  rule: sampleRule,
  counted: false,
  checksum: null,
}

function botSample({
  status,
  equity,
  lines,
  control = {},
  playbook = null,
}: {
  status: BotStatus
  equity: EquityPoint[]
  lines: SignalLine[]
  control?: Partial<BotControl>
  playbook?: PlaybookData | null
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
      signals: head,
      money: DEFAULT_MONEY,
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
      isCut: false,
    },
    commands: { state: "ready", entries: COMMANDS },
  }
  return (
    <>
      <BotHeader />
      <BotView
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
          },
          playbook,
        }}
        now={SAMPLE_NOW}
        handlers={HANDLERS}
      />
    </>
  )
}

export const BOT_SAMPLES = {
  bot: botSample({
    status: sampleBot,
    equity: equityOf(5, -8.1),
    lines: RUNNING_LINES,
  }),
  "bot-stopped": botSample({
    status: stoppedBot,
    equity: equityOf(6, -31.4),
    lines: STOPPED_LINES,
  }),
  "bot-playbook": botSample({
    status: silentBot,
    equity: equityOf(9, 12.6),
    lines: RUNNING_LINES,
    control: { plan: { kind: "playbook" }, armedUntil: 0 },
    playbook: samplePlaybook,
  }),
}
