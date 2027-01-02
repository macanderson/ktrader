/**
 * What the bot has to remember from one moment to the next, and from one process
 * to the next: `bot/<owner>/state.json`.
 *
 * The same document is the lease. It names the one process that may trade, and
 * every save of that process is made on the condition that nobody else has
 * written in between. So a process that lost the lease cannot save, and an order
 * is only ever sent after a save: an old process and a new one never trade at
 * the same time.
 *
 * Books that cannot be read are never repaired by guessing. `readBotState` says
 * what is wrong, and the bot stays off until the owner has looked.
 */
import { isEnding } from "@ktrader/core"
import type {
  BotShift,
  Ending,
  Fill,
  MarketSpec,
  Micros,
  Order,
  RunMode,
  Rule,
  Side,
  SignalEntry,
  SignalHead,
  StopReason,
} from "@ktrader/core"
import type {
  Account,
  KeptFill,
  MarketTrades,
  SettledMarket,
} from "@ktrader/core/risk/account"
import type {
  OrderLedger,
  TrackedOrder,
} from "@ktrader/core/risk/order-machine"
import { isLegId } from "@ktrader/core/plan-legs"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import type { RuleState } from "@ktrader/core/sim/rule-engine"
import { SCHEMA_VERSION } from "@ktrader/core/strategy/body"

import type { DocumentStore } from "./blob"
import {
  isChecksum,
  isFill,
  isMode,
  isOrder,
  isPlanMarket,
  isPosition,
  isSignalHead,
  isStopReason,
} from "./bot"
import { isSignalEntry } from "./bot-signals"
import {
  isAmount,
  isBoolean,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  isPrice,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "./check"
import { fromJson, isRule, withRuleOfToday, withStoredRule } from "./documents"
import { type BotOwner, botFolder } from "./bot-owner"

/** One strategy of a run that trades several, as it was when the run started. */
export interface RunLeg extends PlanLeg {
  /** What the bot's code called its rule at the start, as the run's own `checksum` does for a run of one rule. */
  checksum: string
  /** `behaviourChecksum` of the rule at the start. It notices more than `checksum` does. */
  behaviour: string
  /** `tenthsChecksum` of the rule at the start. Only for a rule that `needsTenths`, and never from a bot before that name. */
  tenths?: string
}

/** One period of trading, from an arm to a stop. Its orders carry its id. */
export interface SavedRun {
  id: string
  mode: RunMode
  startedTs: number
  /** Null while it trades. */
  endedTs: number | null
  stopReason: StopReason | null
  /** One sentence about how it ended. Empty while it trades. */
  note: string
  /** The rule as it was when the run started. A change of plan counts from the next run. */
  rule: Rule
  checksum: string
  counted: boolean
  /**
   * The strategies of a run that trades several, each on the series it names.
   * Left out for a run of one rule. With them, `rule` and `checksum` are those of
   * the first one, so that a reader from before still finds a rule there.
   */
  legs?: RunLeg[]
  /** What the books already held when the run started: what the day had brought, or all of the paper run that it goes on with. The run's own profit is their total less this. */
  carried: Micros
}

/** A signal whose order may still fill, or that still owes a price some minutes on. */
export interface WatchedSignal {
  /** The line of the signal in the log. */
  seq: number
  ts: number
  ticker: string
  closeTs: number
  /** Null when the limits refused the order. */
  clientId: string | null
  /** True once the order is over and all of its fills are written down. */
  isOver: boolean
  /** The delays of `QUOTE_AFTER_MS` that are written down already. */
  quoted: number[]
}

export interface SavedSignals {
  /** The last line that was given a number, whether or not it has reached the log yet. */
  head: SignalHead
  /** Lines that are not known to be in the log yet, in order. They are saved here first and written to the log before any order leaves. */
  outbox: SignalEntry[]
  watching: WatchedSignal[]
  /** By market: the sides and reasons of the signals that the limits refused, so that the same no is written down once and not every two seconds. */
  refused: Record<string, string[]>
}

export interface BotSaved {
  version: 1
  lease: BotShift
  /** Whose money the books below count. */
  mode: RunMode
  /** The books of the other modes, put aside while the bot trades elsewhere. */
  shelved: Partial<Record<RunMode, Account>>
  /** The last run, running or ended. Null before the first one. */
  run: SavedRun | null
  account: Account
  ledger: OrderLedger
  /** By our own order id: what the fills that are in the account cost, and their fees. Needed to book the rest of an order whose fills were not reported one by one. */
  booked: Record<string, { value: Micros; fees: Micros }>
  /** By market: the ids of the fills that are in the account, so that they can be forgotten together with their market. */
  fills: Record<string, string[]>
  /** The rule's memory, by market. */
  rules: Record<string, RuleState>
  /** Every market the account has a position on or the ledger an order, so that its result is found even after it is no longer listed. */
  markets: Record<string, MarketSpec>
  /** Results that wait for the last order of their market, with the time they were heard. */
  results: Record<string, { result: Ending; ts: number }>
  signals: SavedSignals
  /** What still has to go into the history in Postgres: the last word on every order that changed, and every new fill. Stays empty when the bot runs without a database. */
  unsaved: { orders: Order[]; fills: Fill[] }
}

const isSide = oneOf<Side>({ yes: true, no: true })

const isAccount = shape<Account>({
  start: isInteger,
  cash: isInteger,
  positions: recordOf(isPosition),
  results: recordOf(isEnding),
  settled: recordOf(
    shape<SettledMarket>({ ts: isMoment, qty: isInteger, cost: isInteger })
  ),
  // Books of an older version come without it, and an older bot saves them that way.
  trades: orMissing(
    recordOf(
      shape<MarketTrades>({
        base: isPosition,
        fills: listOf(
          shape<KeptFill>({
            id: isId,
            ts: isMoment,
            book: oneOf({ bid: true, ask: true }),
            price: isPrice,
            qty: isInteger,
            fee: isInteger,
          })
        ),
      })
    )
  ),
  fees: isInteger,
  days: recordOf(isInteger),
  peak: isInteger,
  fillIds: listOf(isId),
})

const isTracked = shape<TrackedOrder>({
  order: isOrder,
  until: orNull(isMoment),
  booked: isInteger,
  mayHaveClosed: isInteger,
  // Books of an older version come without it, and an older bot reads past it.
  isSale: orMissing(isBoolean),
})

const isTrue = (value: unknown): value is true => value === true

const isRuleState = shape<RuleState>({
  entries: isCount,
  sent: isCount,
  pausedUntil: isAmount,
  attempt: orNull(
    shape<NonNullable<RuleState["attempt"]>>({
      side: oneOf({ yes: true, no: true, both: true }),
      ts: isMoment,
      index: orNull(isNumber),
      // Only a turn that bids first has these, and states of an older version have none.
      from: orMissing(isInteger),
      goal: orMissing(isInteger),
      limit: orMissing(isPrice),
      // Only a rule whose stake goes by a model. An older bot reads past it.
      byModel: orMissing(isTrue),
      sizedOdds: orMissing(isAmount),
      offer: orMissing(isPrice),
    })
  ),
  trade: orNull(
    shape<NonNullable<RuleState["trade"]>>({
      side: isSide,
      since: isMoment,
      leaving: orNull(
        oneOf({ stop: true, time: true, before_close: true, reversal: true })
      ),
      triedTs: isMoment,
    })
  ),
  realized: isInteger,
  canceled: recordOf(isMoment),
  // Only a rule with a pace has these. An older bot reads past them.
  lineTurn: orMissing(isMoment),
  recent: orMissing(listOf(isMoment)),
})

const isSpec = shape<MarketSpec>({
  ticker: isId,
  eventTicker: isId,
  seriesTicker: isId,
  kind: oneOf({ updown: true, above: true, range: true, other: true }),
  title: isText,
  label: isText,
  openTs: isMoment,
  closeTs: isMoment,
  floorStrike: orNull(isNumber),
  capStrike: orNull(isNumber),
  floorInclusive: isBoolean,
  decimals: orMissing(isCount),
  coin: orMissing(isId),
  bands: listOf(shape({ from: isInteger, to: isInteger, step: isInteger })),
  fees: shape({
    kind: oneOf({
      quadratic: true,
      quadratic_with_maker_fees: true,
      quadratic_with_combo_maker_fees: true,
      flat: true,
    }),
    multiplier: isAmount,
  }),
  shard: isInteger,
  status: oneOf({
    unopened: true,
    open: true,
    paused: true,
    closed: true,
    determined: true,
    settled: true,
  }),
  result: orNull(isSide),
  payout: orMissing(isPrice),
  settledAt: orNull(isNumber),
})

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const isSaved = shape<BotSaved>({
  version: (value): value is 1 => value === 1,
  lease: shape<BotShift>({
    holder: isId,
    startedTs: isMoment,
    endsTs: orNull(isMoment),
    leaseUntil: isMoment,
  }),
  mode: isMode,
  shelved: (value): value is BotSaved["shelved"] =>
    recordOf(isAccount)(value) && Object.keys(value).every(isMode),
  run: orNull(
    shape<SavedRun>({
      id: isId,
      mode: isMode,
      startedTs: isMoment,
      endedTs: orNull(isMoment),
      stopReason: orNull(isStopReason),
      note: isText,
      rule: isRule,
      checksum: isChecksum,
      counted: isBoolean,
      legs: orMissing(
        listOf(
          shape<RunLeg>({
            id: isLegId,
            rule: isRule,
            markets: listOf(isPlanMarket),
            checksum: isChecksum,
            behaviour: isChecksum,
            tenths: orMissing(isChecksum),
          })
        )
      ),
      carried: isInteger,
    })
  ),
  account: isAccount,
  ledger: recordOf(isTracked),
  booked: recordOf(shape({ value: isInteger, fees: isInteger })),
  fills: recordOf(listOf(isId)),
  rules: recordOf(isRuleState),
  markets: recordOf(isSpec),
  results: recordOf(shape({ result: isEnding, ts: isMoment })),
  signals: shape<SavedSignals>({
    head: isSignalHead,
    outbox: listOf(isSignalEntry),
    watching: listOf(
      shape<WatchedSignal>({
        seq: isCount,
        ts: isMoment,
        ticker: isId,
        closeTs: isMoment,
        clientId: orNull(isId),
        isOver: isBoolean,
        quoted: listOf(isCount),
      })
    ),
    refused: recordOf(listOf(isText)),
  }),
  unsaved: shape<BotSaved["unsaved"]>({
    orders: listOf(isOrder),
    fills: listOf(isFill),
  }),
})

/** A run with its rule, and the rule of each of its strategies, in the shape of today. */
function runOfToday(run: unknown): unknown {
  const today = withRuleOfToday(run)
  return isRecord(today) && Array.isArray(today.legs)
    ? { ...today, legs: today.legs.map(withRuleOfToday) }
    : today
}

/** The way back: every rule of the run is written as it was in storage. */
const runToStore = (run: SavedRun): unknown => ({
  ...withStoredRule(run),
  ...(run.legs && { legs: run.legs.map((leg) => withStoredRule(leg)) }),
})

/** The saved state with the rules of its run in the shape of today. The rest stays as it is. */
const inShapeOfToday = (saved: unknown): unknown =>
  isRecord(saved) && "run" in saved
    ? { ...saved, run: runOfToday(saved.run) }
    : saved

const isNewer = (part: unknown): boolean =>
  isRecord(part) &&
  isRecord(part.rule) &&
  Number(part.rule.schemaVersion) > SCHEMA_VERSION

/** Whether a rule of the run was written by a newer version, in a shape this one does not know. */
const isFromNewer = (saved: unknown): boolean =>
  isRecord(saved) &&
  isRecord(saved.run) &&
  (isNewer(saved.run) ||
    (Array.isArray(saved.run.legs) && saved.run.legs.some(isNewer)))

/** Moving these books away would lose what the bot holds, so nothing here says to. */
const FROM_NEWER =
  "The bot's saved state was written by a newer version of the bot. This one cannot read it and does not trade on it. Update the bot, and leave bot/<owner>/state.json where it is."

/**
 * Says in plain words what is wrong with a saved state. The limits refuse books
 * without `settled` and `peak` and orders without `booked` and `mayHaveClosed`,
 * and they are right to: such books come from before the stop for the fall from
 * the best point existed.
 */
function problemWith(saved: unknown): string | null {
  if (isSaved(saved)) return null
  const advice =
    "The bot does not trade on books it cannot read. Look at bot/<owner>/state.json, and move it away to start new books."
  if (!isRecord(saved))
    return `The bot's saved state is not readable. ${advice}`
  const { account, ledger } = saved
  if (isRecord(account))
    for (const part of ["settled", "peak"])
      if (!(part in account))
        return `The saved books have no "${part}". They were saved by an older version. ${advice}`
  if (isRecord(ledger))
    for (const tracked of Object.values(ledger))
      for (const part of ["booked", "mayHaveClosed"])
        if (!isRecord(tracked) || !(part in tracked))
          return `A saved order has no "${part}". It was saved by an older version. ${advice}`
  return `The bot's saved state is damaged. ${advice}`
}

const nameOf = (owner: BotOwner): string => `${botFolder(owner)}state.json`

export interface StateReading {
  /** Null when there is none yet, or when it cannot be used. */
  saved: BotSaved | null
  /** Names the version that was read. Null when there is no document. */
  etag: string | null
  /** Why a document that exists cannot be used, as plain words for the owner. */
  problem: string | null
}

export async function readBotState(
  store: DocumentStore,
  owner: BotOwner
): Promise<StateReading> {
  const found = await store.read(nameOf(owner))
  if (!found) return { saved: null, etag: null, problem: null }
  const stored = fromJson(found.body)
  const saved = inShapeOfToday(stored)
  const problem = isFromNewer(stored) ? FROM_NEWER : problemWith(saved)
  return {
    saved: problem === null ? (saved as BotSaved) : null,
    etag: found.etag,
    problem,
  }
}

/**
 * Saves the state while the stored version still is `etag`. Returns the new
 * version, or null when somebody else has written since: then this process no
 * longer holds the lease and must not send anything.
 */
export async function replaceBotState(
  store: DocumentStore,
  owner: BotOwner,
  saved: BotSaved,
  etag: string | null
): Promise<string | null> {
  const text = JSON.stringify({
    ...saved,
    run: saved.run && runToStore(saved.run),
  })
  // A number that is not finite becomes null in JSON. Better to fail now than to find the books damaged later.
  const problem = problemWith(inShapeOfToday(JSON.parse(text)))
  if (problem !== null) throw new Error(`Refused to save: ${problem}`)
  return store.compareAndSwap(nameOf(owner), text, etag)
}

export type LeaseAnswer =
  | { kind: "taken"; saved: BotSaved; etag: string }
  /** Another process trades. Try again when its lease has run out or was given up. */
  | { kind: "held"; lease: BotShift }
  | { kind: "unreadable"; problem: string }

/**
 * Takes the lease for `me` until `now + leaseMs`, if nobody holds it. What comes
 * back is the state as the last holder left it: its open orders and positions
 * are read back before anything is sent. `fresh` makes the state of a bot that
 * has never run.
 *
 * @param abandoned A lease whose holder is gone, whatever its end says. Either the
 *   caller has seen it unchanged for a whole lease time, and a holder renews it far
 *   more often than that: a clock that ran ahead can have written an end that is
 *   hours away. Or a service ended its holder before it started the caller
 *   (`apps/bot/src/restart-place.ts`). Such a lease counts as run out, as long as it
 *   is still the one in the store.
 */
export async function takeBotLease(
  store: DocumentStore,
  owner: BotOwner,
  me: Pick<BotShift, "holder" | "startedTs" | "endsTs">,
  now: number,
  leaseMs: number,
  fresh: () => Omit<BotSaved, "lease">,
  abandoned: Pick<BotShift, "holder" | "leaseUntil"> | null = null
): Promise<LeaseAnswer> {
  const { saved, etag, problem } = await readBotState(store, owner)
  if (problem !== null) return { kind: "unreadable", problem }
  const isAbandoned =
    saved?.lease.holder === abandoned?.holder &&
    saved?.lease.leaseUntil === abandoned?.leaseUntil
  const isHeld =
    saved && saved.lease.holder !== me.holder && saved.lease.leaseUntil > now
  if (isHeld && !isAbandoned) return { kind: "held", lease: saved.lease }
  const lease: BotShift = { ...me, leaseUntil: now + leaseMs }
  const mine: BotSaved = { ...(saved ?? fresh()), lease }
  const version = await replaceBotState(store, owner, mine, etag)
  if (version !== null) return { kind: "taken", saved: mine, etag: version }
  // Somebody was quicker. Whoever it was holds it now.
  const after = await readBotState(store, owner)
  return after.saved
    ? { kind: "held", lease: after.saved.lease }
    : { kind: "unreadable", problem: after.problem ?? "The state vanished." }
}
