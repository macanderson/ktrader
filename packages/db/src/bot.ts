/**
 * The two documents the page and the bot talk through. The paper bot and the
 * real-money bot have a pair each, in the folders that `botFolder` names.
 *
 * - `bot/<owner>/control.json`: what the owner wants (`BotControl`). The page
 *   writes it with the commands below. The bot reads it every few seconds and
 *   changes it in one case only: after it stopped itself it clears `enabled`.
 * - `bot/<owner>/status.json`: what the bot says about itself (`BotStatus`).
 *   Only the bot writes it.
 *
 * The bot never takes a command from a browser. A damaged or missing control
 * document means "off". What the owner had chosen in a damaged one stays marked as
 * lost until it is saved again, and no start goes ahead without it. The bot's own
 * books are in `bot-state.ts`, the signal log is in `bot-signals.ts`.
 */
import {
  type BotControl,
  type BotMoney,
  type BotPlan,
  type BotRule,
  type BotShift,
  type BotState,
  type BotStatus,
  type BotStatusDetails,
  type BotTurn,
  DEFAULT_LIMITS,
  DEFAULT_MONEY,
  defaultPlan,
  type Fill,
  hasDefaultLimits,
  type MoneySizing,
  type Order,
  type OrderStatus,
  opensAccount,
  type OwnChoice,
  PAPER_LIMITS,
  planFor,
  type Position,
  REAL_LIMITS,
  REAL_MONEY,
  type RiskLimits,
  type Rule,
  type RunMode,
  type Side,
  type SignalHead,
  type StopReason,
  usesMoney,
} from "@ktrader/core"
import {
  hasOldLines,
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
  paperRunStart,
} from "@ktrader/core/go-live/paper-run"

import type { DocumentStore } from "./blob"
import { type BotOwner, botFolder } from "./bot-owner"
import {
  type Check,
  exactly,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  isOdds,
  isPrice,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  shape,
} from "./check"
import {
  isRule,
  type JsonDocument,
  jsonDocument,
  updateDocument,
  withRuleOfToday,
  withStoredRule,
} from "./documents"

export const isMode = oneOf<RunMode>({ paper: true, demo: true, live: true })

export const isLimits = exactly<RiskLimits>({
  maxOrderContracts: orNull(isAmount),
  maxMarketLoss: orNull(isAmount),
  maxOpenLoss: orNull(isAmount),
  maxDailyLoss: orNull(isAmount),
  maxTotalLoss: orNull(isAmount),
  maxDrawdown: orNull(isAmount),
  maxOrdersPerMinute: orNull(isAmount),
  maxOpenOrders: orNull(isAmount),
  maxQuoteAgeMs: orNull(isAmount),
  minSecondsToClose: orNull(isAmount),
})

export const isStopReason = oneOf<StopReason>({
  stopped_by_owner: true,
  daily_loss: true,
  total_loss: true,
  drawdown: true,
  stale_data: true,
  too_many_errors: true,
  unknown_order: true,
  position_mismatch: true,
  expired: true,
  shutdown: true,
})

export const isOrderStatus = oneOf<OrderStatus>({
  pending: true,
  resting: true,
  filled: true,
  canceled: true,
  rejected: true,
  unknown: true,
})

export const isOrder = shape<Order>({
  clientId: isId,
  ticker: isId,
  book: oneOf({ bid: true, ask: true }),
  price: isPrice,
  qty: isInteger,
  tif: oneOf({ ioc: true, gtc: true }),
  postOnly: isBoolean,
  reduceOnly: isBoolean,
  expiresTs: orNull(isMoment),
  reason: isText,
  orderId: orNull(isId),
  status: isOrderStatus,
  filledQty: isInteger,
  avgPrice: orNull(isNumber),
  fees: isInteger,
  createdTs: isMoment,
  updatedTs: isMoment,
  error: orNull(isText),
})

export const isFill = shape<Fill>({
  id: isId,
  // A paper order that never arrived has none.
  orderId: isText,
  clientId: isId,
  ticker: isId,
  book: oneOf({ bid: true, ask: true }),
  price: isPrice,
  qty: isInteger,
  maker: isBoolean,
  fee: isInteger,
  ts: isMoment,
})

export const isPosition = shape<Position>({
  ticker: isId,
  qty: isInteger,
  cost: isInteger,
  realized: isInteger,
  fees: isInteger,
})

/** A checksum as `ruleChecksum` makes it. */
export const isChecksum: Check<string> = (value): value is string =>
  typeof value === "string" && /^r\d{1,3}-[0-9a-f]{28}$/.test(value)

export const isPlan = exactly<BotPlan>({
  kind: oneOf({ rule: true }),
  rule: isRule,
  counted: isBoolean,
  checksum: orNull(isChecksum),
})

/** An amount of money: whole, and not below zero. `isCount` ends at some two thousand dollars. */
const isCash: Check<number> = (value): value is number =>
  isInteger(value) && value >= 0

const isKelly = exactly<Extract<MoneySizing, { kind: "kelly" }>>({
  kind: oneOf({ kelly: true }),
  fraction: isAmount,
})
const isPercent = exactly<Extract<MoneySizing, { kind: "percent" }>>({
  kind: oneOf({ percent: true }),
  percent: isAmount,
})
const isDollars = exactly<Extract<MoneySizing, { kind: "dollars" }>>({
  kind: oneOf({ dollars: true }),
  dollars: isCash,
})
const isContracts = exactly<Extract<MoneySizing, { kind: "contracts" }>>({
  kind: oneOf({ contracts: true }),
  contracts: isCount,
})
const isSizing: Check<MoneySizing> = (value): value is MoneySizing =>
  isKelly(value) || isPercent(value) || isDollars(value) || isContracts(value)

export const isMoney = exactly<BotMoney>({
  bankroll: isCash,
  openedTs: isMoment,
  sizing: isSizing,
  minTrade: isCash,
  maxTrade: orNull(isCash),
})

/** Everything that the owner chooses. */
const OWN_CHOICES: readonly OwnChoice[] = ["plan", "money", "limits"]

/** The commands as they are stored: with what a damaged document lost, while some of it is still missing. */
interface StoredControl extends BotControl {
  lost?: OwnChoice[]
}

const isControl = exactly<StoredControl>({
  revision: isInteger,
  updatedTs: isMoment,
  enabled: isBoolean,
  mode: isMode,
  plan: orNull(isPlan),
  limits: isLimits,
  money: orNull(isMoney),
  armedTs: isMoment,
  armedUntil: orNull(isMoment),
  flattenOnStop: isBoolean,
  clearedOrders: listOf(isId),
  lost: orMissing(
    listOf(oneOf<OwnChoice>({ plan: true, money: true, limits: true }))
  ),
})

/** A new one every time: nobody can turn "off" into something else by changing what they were given. */
const off = ({ side }: BotOwner): BotControl => ({
  revision: 0,
  updatedTs: 0,
  enabled: false,
  plan: null,
  ...(side === "real"
    ? { mode: "live", limits: { ...REAL_LIMITS }, money: { ...REAL_MONEY } }
    : { mode: "paper", limits: { ...DEFAULT_LIMITS }, money: null }),
  armedTs: 0,
  armedUntil: 0,
  flattenOnStop: false,
  clearedOrders: [],
})

/** Earlier commands could name a plan that picked among several rules. No bot ever traded it, so it counts as no plan. */
const isOldPicker = (plan: unknown): boolean =>
  typeof plan === "object" &&
  plan !== null &&
  "kind" in plan &&
  plan.kind === "playbook" &&
  Object.keys(plan).length === 1

/** An older document has no list of cleared orders and no money settings. Those are the parts that may be missing. Its rule may be in an older shape. */
const parseControl = (saved: unknown): StoredControl | null => {
  const whole: unknown =
    typeof saved === "object" && saved !== null
      ? {
          clearedOrders: [],
          money: null,
          ...saved,
          ...("plan" in saved && {
            plan: isOldPicker(saved.plan) ? null : withRuleOfToday(saved.plan),
          }),
        }
      : saved
  return isControl(whole) ? whole : null
}

/**
 * A bot from before there were money settings refuses a document that names them,
 * even as null, and then stops. So they are only there when there are some.
 * The same goes for what is lost, and until all of it is back the bot is off anyway.
 */
const writeControl = ({ money, ...rest }: BotControl): unknown => {
  const plan = rest.plan && withStoredRule(rest.plan)
  return { ...rest, plan, ...(money !== null && { money }) }
}

const controlOf = (owner: BotOwner): JsonDocument<StoredControl> =>
  jsonDocument(`${botFolder(owner)}control.json`, parseControl, writeControl)

export interface ControlReading {
  /** Whenever there is a problem this says "off", without a plan. */
  control: BotControl
  problem: "missing" | "damaged" | "unreachable" | null
  /** What the owner chose, a damaged document lost and nobody has saved again. Left out when that is nothing. */
  lost?: readonly OwnChoice[]
}

/**
 * Never throws: whatever goes wrong, the answer is "off". `onError` gets what the
 * store said when it could not be reached.
 */
export async function readBotControl(
  store: DocumentStore,
  owner: BotOwner,
  onError?: (error: unknown) => void
): Promise<ControlReading> {
  try {
    const { value, etag } = await controlOf(owner).load(store)
    if (value) {
      const { lost, ...control } = value
      return { control, problem: null, ...(lost && { lost }) }
    }
    return etag === null
      ? { control: off(owner), problem: "missing" }
      : { control: off(owner), problem: "damaged", lost: OWN_CHOICES }
  } catch (error) {
    onError?.(error)
    return { control: off(owner), problem: "unreachable" }
  }
}

/**
 * The page and the bot both change this document, and neither may undo what the
 * other just did. So `change` gets the newest version, may be asked again when
 * that changes in between, and returns null to leave it alone. Starts from "off"
 * when there is no usable document. What a damaged one lost stays marked as `lost`
 * until a change sets it.
 */
export async function changeBotControl(
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  change: (
    current: BotControl,
    lost: readonly OwnChoice[]
  ) => Partial<Omit<BotControl, "revision" | "updatedTs">> | null
): Promise<void> {
  await updateDocument(store, controlOf(owner), (saved, isDamaged) => {
    const before: StoredControl = saved ?? off(owner)
    const { lost = isDamaged ? OWN_CHOICES : [], ...current } = before
    const changes = change(current, lost)
    if (!changes) return null
    // Never repeats, not even after a damaged document made the count start over.
    const revision = Math.max(current.revision + 1, now)
    const missing = lost.filter((choice) => !(choice in changes))
    return {
      ...current,
      ...changes,
      revision,
      updatedTs: now,
      ...(missing.length > 0 && { lost: missing }),
    }
  })
}

/* The commands. Each is one change of the control document, safe to send twice. */

/** What of `lost` a start needs. A bot that cannot read money settings trades the size in the rule. */
export const neededOf = (
  lost: readonly OwnChoice[],
  withMoney: boolean
): readonly OwnChoice[] =>
  withMoney ? lost : lost.filter((choice) => choice !== "money")

/** Makes the change of a start, unless something it needs is lost. The answer names what is. */
async function changeUnlessLost(
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  withMoney: boolean,
  change: (current: BotControl) => Partial<BotControl>
): Promise<readonly OwnChoice[]> {
  let missing: readonly OwnChoice[] = []
  await changeBotControl(store, owner, now, (current, lost) => {
    missing = neededOf(lost, withMoney)
    return missing.length > 0 ? null : change(current)
  })
  return missing
}

/**
 * Starts the bot: gives it permission to trade and switches it on, for `forMs` from
 * now, or until the owner stops it when that is null. It trades the rule that was
 * chosen, and `defaultPlan` when none was. A paper run ends with it, over or
 * not: then the bot trades `defaultPlan` with the money and the limits of a first
 * start, in a new paper account.
 *
 * On paper the first start also sets the money: `DEFAULT_MONEY`, and `PAPER_LIMITS`
 * in place of limits that nobody chose. Limits that the owner chose stay.
 *
 * On paper, whether a stop also sells is chosen at each stop, so a start goes back to holding.
 * Otherwise a loss limit or the end of the permission would sell much later, too.
 *
 * What the owner chose is never replaced by the standard settings: while a damaged
 * document has lost some of it, nothing starts and nothing is written.
 *
 * @param withMoney False for a bot that cannot read money settings (`knowsMoney`).
 * Settings that are there go, or that bot could not read the start either.
 * @returns What the owner has to save again before a start. Empty when the bot was started.
 */
export const armBot = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  forMs: number | null,
  withMoney = true
): Promise<readonly OwnChoice[]> =>
  changeUnlessLost(store, owner, now, withMoney, (current) => ({
    enabled: true,
    armedTs: now,
    armedUntil: forMs === null ? null : now + forMs,
    ...(current.mode === "paper" && { flattenOnStop: false }),
    ...(current.plan === null && { plan: defaultPlan() }),
    ...(paperRunStart(current) !== null && {
      plan: defaultPlan(),
      limits: PAPER_LIMITS,
      money: { ...DEFAULT_MONEY, openedTs: now },
    }),
    ...(!withMoney && { money: null }),
    ...(withMoney &&
      current.money === null &&
      current.mode === "paper" &&
      usesMoney(current) && {
        money: DEFAULT_MONEY,
        ...(hasDefaultLimits(current.limits) && { limits: PAPER_LIMITS }),
      }),
  }))

/**
 * Stop now: the bot cancels every order and, if `flattenOnStop` is set, sells what it holds.
 *
 * @param sells Sets `flattenOnStop` in the same change. On paper only: anywhere
 * else, and when it is left out, the setting stays as it is. The bot stops either way.
 */
export const stopBot = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  sells?: boolean
): Promise<void> =>
  changeBotControl(store, owner, now, (current) => {
    const flattenOnStop =
      current.mode === "paper" && sells !== undefined
        ? sells
        : current.flattenOnStop
    return current.enabled || flattenOnStop !== current.flattenOnStop
      ? { enabled: false, flattenOnStop }
      : null
  })

/** As many cleared orders as are remembered. An id is never used twice, so an old one does no harm. */
const MOST_CLEARED = 50

/**
 * Gives an order up for lost that nobody can find. The bot decides whether it can
 * be cleared: only one without an answer, long after its last chance to trade.
 */
export const clearBotOrder = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  clientId: string
): Promise<void> =>
  changeBotControl(store, owner, now, ({ clearedOrders }) =>
    clearedOrders.includes(clientId)
      ? null
      : { clearedOrders: [...clearedOrders, clientId].slice(-MOST_CLEARED) }
  )

/** New limits. The bot applies them at its next look. */
export const setBotLimits = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  limits: RiskLimits
): Promise<void> => changeBotControl(store, owner, now, () => ({ limits }))

/** What the owner sets about the paper account. When the account was opened is written here, by the clock of the server. */
export type MoneySettings = Omit<BotMoney, "openedTs">

/**
 * The paper account, the size of its trades and the limits, as one change. Sizes
 * and limits apply at the bot's next look. A new amount of money, or
 * `newAccount`, opens a new account. A bot that is on goes on with that one by itself.
 *
 * For real money the account is the one at Kalshi. There is none to open, and the
 * amount in the settings is left out.
 */
export const setBotMoney = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  settings: MoneySettings,
  limits: RiskLimits,
  newAccount: boolean
): Promise<void> =>
  changeBotControl(store, owner, now, ({ money }) => {
    if (owner.side === "real")
      return { limits, money: { ...settings, bankroll: 0, openedTs: 0 } }
    const { openedTs } = money ?? DEFAULT_MONEY
    const opens = opensAccount(money, settings, newAccount)
    return {
      limits,
      money: { ...settings, openedTs: opens ? now : openedTs },
    }
  })

/**
 * Starts the bot on the paper run. A run that is under way goes on as it is, unless
 * it began with the lines of before. `isNew` begins one in any case: its frozen plan,
 * its limits and a new paper account, as one change. It has no end of its own.
 *
 * @param forMs How long the permission lasts, for a bot that knows none without an end.
 */
export const startPaperRun = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  isNew: boolean,
  forMs: number | null = null
): Promise<void> =>
  changeBotControl(store, owner, now, (current) => ({
    enabled: true,
    armedTs: now,
    armedUntil: forMs === null ? null : now + forMs,
    flattenOnStop: false,
    ...((isNew || paperRunStart(current) === null || hasOldLines(current)) && {
      mode: "paper",
      plan: PAPER_RUN_PLAN,
      limits: PAPER_RUN_LIMITS,
      money: paperRunMoney(now),
    }),
  }))

/**
 * Puts a strategy version, or a rule of the owner's own, on duty. A bot that may trade
 * goes on with it by itself: it ends the run of the old rule and starts one for the new
 * rule at its next look. A bot that is off trades it from the next start on.
 *
 * A paper run trades its frozen rule and nothing else, so it ends with this, and a new
 * paper account takes the place of the run's.
 */
export const assignRule = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  rule: Rule
): Promise<void> =>
  changeBotControl(store, owner, now, (current) => ({
    plan: planFor(rule),
    ...(paperRunStart(current) !== null && {
      limits: PAPER_LIMITS,
      money: { ...DEFAULT_MONEY, openedTs: now },
    }),
  }))

/**
 * What to trade, where, and what to do with positions at a stop. A run that is
 * under way ends when the rule, whether it counts, or the place to trade
 * changes: a run trades one rule from start to end. The new plan needs a new
 * arm. `flattenOnStop` alone changes nothing about a run and applies at once,
 * until the next arm.
 */
export const setBotPlan = (
  store: DocumentStore,
  owner: BotOwner,
  now: number,
  plan: Pick<BotControl, "mode" | "plan" | "flattenOnStop">
): Promise<void> =>
  changeBotControl(store, owner, now, () => ({
    mode: plan.mode,
    plan: plan.plan,
    flattenOnStop: plan.flattenOnStop,
  }))

/* Status */

/** 64 hexadecimal digits. */
export const isHash: Check<string> = (value): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value)

export const isSignalHead = shape<SignalHead>({ seq: isCount, hash: isHash })

const isStatus = shape<BotStatus>({
  runId: orNull(isId),
  heartbeatTs: isMoment,
  revision: isInteger,
  mode: isMode,
  state: oneOf<BotState>({
    off: true,
    starting: true,
    running: true,
    stopping: true,
    halted: true,
  }),
  stopReason: orNull(isStopReason),
  note: isText,
  limits: isLimits,
  cash: isInteger,
  atRisk: isInteger,
  pnlToday: isInteger,
  pnlTotal: isInteger,
  feesTotal: isInteger,
  drawdown: isInteger,
  openOrders: listOf(isOrder),
  positions: listOf(isPosition),
  armedUntil: orNull(isMoment),
  rule: orNull(shape<BotRule>({ checksum: isChecksum, counted: isBoolean })),
  shift: shape<BotShift>({
    holder: isId,
    startedTs: isMoment,
    endsTs: orNull(isMoment),
    leaseUntil: isMoment,
  }),
  signals: isSignalHead,
  problem: orNull(isText),
})

/** The details are optional, and a bot of any age may leave them out. */
const isReport: Check<BotStatus & BotStatusDetails> = (
  value
): value is BotStatus & BotStatusDetails => isStatus(value)

const isSide = oneOf<Side>({ yes: true, no: true })

const isTurn = shape<BotTurn>({
  ticker: isId,
  openTs: isMoment,
  closeTs: isMoment,
  turn: isMoment,
  ts: isMoment,
  ageMs: orNull(isNumber),
  side: orNull(isSide),
  why: orNull(
    oneOf<Exclude<BotTurn["why"], null>>({
      early: true,
      late: true,
      news: true,
      spread: true,
      hours: true,
      "no signal": true,
      price: true,
      size: true,
      paused: true,
      missed: true,
    })
  ),
  qty: orNull(isInteger),
  limit: orNull(isPrice),
  highest: orNull(isPrice),
  needed: orNull(isPrice),
  sides: listOf(
    shape<BotTurn["sides"][number]>({
      side: isSide,
      odds: orNull(isOdds),
      price: orNull(isPrice),
      edge: orNull(isNumber),
      meets: isBoolean,
    })
  ),
  refused: orNull(isText),
})

/**
 * The page draws the turns as they are, so ones that it cannot read are left out.
 * That is no reason to do without the rest of the status.
 */
function parseReport(saved: unknown): (BotStatus & BotStatusDetails) | null {
  if (!isReport(saved)) return null
  const { turns, ...rest } = saved
  return turns !== undefined && listOf(isTurn)(turns)
    ? { ...rest, turns }
    : rest
}

const statusOf = (
  owner: BotOwner
): JsonDocument<BotStatus & BotStatusDetails> =>
  jsonDocument(`${botFolder(owner)}status.json`, parseReport)

/** Only the bot calls this. */
export const writeBotStatus = (
  store: DocumentStore,
  owner: BotOwner,
  status: BotStatus & BotStatusDetails
): Promise<void> => statusOf(owner).save(store, status)

/** Null when the bot has never run, or left something unreadable. */
export const readBotStatus = async (
  store: DocumentStore,
  owner: BotOwner
): Promise<(BotStatus & BotStatusDetails) | null> =>
  (await statusOf(owner).load(store)).value
