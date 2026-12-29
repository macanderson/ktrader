/**
 * The two documents the page and the bot talk through.
 *
 * - `bot/<owner>/control.json`: what the owner wants (`BotControl`). The page
 *   writes it with the commands below. The bot reads it every few seconds and
 *   changes it in one case only: after it stopped itself it clears `enabled`.
 * - `bot/<owner>/status.json`: what the bot says about itself (`BotStatus`).
 *   Only the bot writes it.
 *
 * The bot never takes a command from a browser. A damaged or missing control
 * document means "off". The bot's own books are in `bot-state.ts`, the signal
 * log is in `bot-signals.ts`.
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
  PAPER_LIMITS,
  type Position,
  type RiskLimits,
  type RunMode,
  type Side,
  type SignalHead,
  type StopReason,
  takesDefaultPlan,
  usesMoney,
} from "@ktrader/core"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
  paperRunStart,
} from "@ktrader/core/go-live/paper-run"

import type { DocumentStore } from "./blob"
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
import type { Viewer } from "./viewer"

export const isMode = oneOf<RunMode>({ paper: true, demo: true, live: true })

export const isLimits = exactly<RiskLimits>({
  maxOrderContracts: isAmount,
  maxMarketLoss: isAmount,
  maxOpenLoss: isAmount,
  maxDailyLoss: isAmount,
  maxTotalLoss: isAmount,
  maxDrawdown: isAmount,
  maxOrdersPerMinute: isAmount,
  maxOpenOrders: isAmount,
  maxQuoteAgeMs: isAmount,
  minSecondsToClose: isAmount,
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

const isRulePlan = exactly<Extract<BotPlan, { kind: "rule" }>>({
  kind: oneOf({ rule: true }),
  rule: isRule,
  counted: isBoolean,
  checksum: orNull(isChecksum),
})
const isPlaybookPlan = exactly<Extract<BotPlan, { kind: "playbook" }>>({
  kind: oneOf({ playbook: true }),
})
export const isPlan: Check<BotPlan> = (value): value is BotPlan =>
  isRulePlan(value) || isPlaybookPlan(value)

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

const isControl = exactly<BotControl>({
  revision: isInteger,
  updatedTs: isMoment,
  enabled: isBoolean,
  mode: isMode,
  plan: orNull(isPlan),
  limits: isLimits,
  money: orNull(isMoney),
  armedTs: isMoment,
  armedUntil: isMoment,
  flattenOnStop: isBoolean,
  clearedOrders: listOf(isId),
})

/** A new one every time: nobody can turn "off" into something else by changing what they were given. */
const off = (): BotControl => ({
  revision: 0,
  updatedTs: 0,
  enabled: false,
  mode: "paper",
  plan: null,
  limits: { ...DEFAULT_LIMITS },
  money: null,
  armedTs: 0,
  armedUntil: 0,
  flattenOnStop: false,
  clearedOrders: [],
})

/** An older document has no list of cleared orders and no money settings. Those are the parts that may be missing. Its rule may be in an older shape. */
const parseControl = (saved: unknown): BotControl | null => {
  const whole: unknown =
    typeof saved === "object" && saved !== null
      ? {
          clearedOrders: [],
          money: null,
          ...saved,
          ...("plan" in saved && { plan: withRuleOfToday(saved.plan) }),
        }
      : saved
  return isControl(whole) ? whole : null
}

/**
 * A bot from before there were money settings refuses a document that names them,
 * even as null, and then stops. So they are only there when there are some.
 */
const writeControl = ({ money, ...rest }: BotControl): unknown => {
  const plan =
    rest.plan?.kind === "rule" ? withStoredRule(rest.plan) : rest.plan
  return { ...rest, plan, ...(money !== null && { money }) }
}

const parseWith =
  <T>(check: Check<T>) =>
  (saved: unknown): T | null =>
    check(saved) ? saved : null

const controlOf = ({ userId }: Viewer): JsonDocument<BotControl> =>
  jsonDocument(`bot/${userId}/control.json`, parseControl, writeControl)

export interface ControlReading {
  /** Whenever there is a problem this says "off", on paper and without a plan. */
  control: BotControl
  problem: "missing" | "damaged" | "unreachable" | null
}

/**
 * Never throws: whatever goes wrong, the answer is "off". `onError` gets what the
 * store said when it could not be reached.
 */
export async function readBotControl(
  store: DocumentStore,
  viewer: Viewer,
  onError?: (error: unknown) => void
): Promise<ControlReading> {
  try {
    const { value, etag } = await controlOf(viewer).load(store)
    if (value) return { control: value, problem: null }
    return { control: off(), problem: etag === null ? "missing" : "damaged" }
  } catch (error) {
    onError?.(error)
    return { control: off(), problem: "unreachable" }
  }
}

/**
 * The page and the bot both change this document, and neither may undo what the
 * other just did. So `change` gets the newest version, may be asked again when
 * that changes in between, and returns null to leave it alone. Starts from "off"
 * when there is no usable document.
 */
export async function changeBotControl(
  store: DocumentStore,
  viewer: Viewer,
  now: number,
  change: (
    current: BotControl
  ) => Partial<Omit<BotControl, "revision" | "updatedTs">> | null
): Promise<void> {
  await updateDocument(store, controlOf(viewer), (saved) => {
    const current = saved ?? off()
    const changes = change(current)
    if (!changes) return null
    // Never repeats, not even after a damaged document made the count start over.
    const revision = Math.max(current.revision + 1, now)
    return { ...current, ...changes, revision, updatedTs: now }
  })
}

/* The commands. Each is one change of the control document, safe to send twice. */

/**
 * Gives the bot permission to trade for `forMs` from now and switches it on.
 * Whether it then trades is for the bot to say: `permission` in core tells what
 * else it needs, such as its own switch for real money. When no rule was chosen,
 * the rule on duty is `defaultPlan`, in a run that does not count. It also takes
 * the place of the rule that was on duty before it.
 *
 * On paper the first arm also sets the money: `DEFAULT_MONEY`, and `PAPER_LIMITS`
 * in place of limits that nobody chose. Limits that the owner chose stay.
 *
 * On paper, whether a stop also sells is chosen at each stop, so an arm goes back to holding.
 * Otherwise a loss limit or the end of the permission would sell much later, too.
 *
 * @param withMoney False for a bot that cannot read money settings (`knowsMoney`).
 * Settings that are there go, or that bot could not read the arm either.
 */
export const armBot = (
  store: DocumentStore,
  viewer: Viewer,
  now: number,
  forMs: number,
  withMoney = true
): Promise<void> =>
  changeBotControl(store, viewer, now, (current) => ({
    enabled: true,
    armedTs: now,
    armedUntil: now + forMs,
    ...(current.mode === "paper" && { flattenOnStop: false }),
    ...(takesDefaultPlan(current) && { plan: defaultPlan() }),
    ...(!withMoney && { money: null }),
    ...(withMoney &&
      current.money === null &&
      usesMoney(current) && {
        money: DEFAULT_MONEY,
        ...(hasDefaultLimits(current.limits) && { limits: PAPER_LIMITS }),
      }),
  }))

/** Takes the permission back. The bot cancels what waits and opens nothing new. */
export const disarmBot = (
  store: DocumentStore,
  viewer: Viewer,
  now: number
): Promise<void> =>
  changeBotControl(store, viewer, now, ({ armedUntil }) =>
    armedUntil === 0 ? null : { armedUntil: 0 }
  )

/**
 * Stop now: the bot cancels every order and, if `flattenOnStop` is set, sells what it holds.
 *
 * @param sells Sets `flattenOnStop` in the same change. On paper only: anywhere
 * else, and when it is left out, the setting stays as it is. The bot stops either way.
 */
export const stopBot = (
  store: DocumentStore,
  viewer: Viewer,
  now: number,
  sells?: boolean
): Promise<void> =>
  changeBotControl(store, viewer, now, (current) => {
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
  viewer: Viewer,
  now: number,
  clientId: string
): Promise<void> =>
  changeBotControl(store, viewer, now, ({ clearedOrders }) =>
    clearedOrders.includes(clientId)
      ? null
      : { clearedOrders: [...clearedOrders, clientId].slice(-MOST_CLEARED) }
  )

/** New limits. The bot applies them at its next look, together with its own ceilings when it does not trade on paper. */
export const setBotLimits = (
  store: DocumentStore,
  viewer: Viewer,
  now: number,
  limits: RiskLimits
): Promise<void> => changeBotControl(store, viewer, now, () => ({ limits }))

/** What the owner sets about the paper account. When the account was opened is written here, by the clock of the server. */
export type MoneySettings = Omit<BotMoney, "openedTs">

/**
 * The paper account, the size of its trades and the limits, as one change. Sizes
 * and limits apply at the bot's next look. A new amount of money, or
 * `newAccount`, opens a new account: that ends the run and takes the permission
 * back, so the new account trades only after a new arm.
 */
export const setBotMoney = (
  store: DocumentStore,
  viewer: Viewer,
  now: number,
  settings: MoneySettings,
  limits: RiskLimits,
  newAccount: boolean
): Promise<void> =>
  changeBotControl(store, viewer, now, ({ money }) => {
    const { openedTs } = money ?? DEFAULT_MONEY
    const opens = opensAccount(money, settings, newAccount)
    return {
      limits,
      money: { ...settings, openedTs: opens ? now : openedTs },
      ...(opens && { armedUntil: 0 }),
    }
  })

/**
 * Begins the 90-day paper run: its frozen plan, its limits and a new paper account,
 * as one change. That ends the run under way and takes the permission back, so
 * the first trade needs a new arm. The 90 days count from now.
 */
export const startPaperRun = (
  store: DocumentStore,
  viewer: Viewer,
  now: number
): Promise<void> =>
  changeBotControl(store, viewer, now, () => ({
    mode: "paper",
    plan: PAPER_RUN_PLAN,
    limits: PAPER_RUN_LIMITS,
    money: paperRunMoney(now),
    armedUntil: 0,
  }))

/**
 * Ends the 90-day paper run, over or not. The bot goes back to the rule on duty with
 * the money and the limits of a first arm, in a new paper account. Leaves any other
 * plan alone.
 */
export const endPaperRun = (
  store: DocumentStore,
  viewer: Viewer,
  now: number
): Promise<void> =>
  changeBotControl(store, viewer, now, (current) =>
    paperRunStart(current) === null
      ? null
      : {
          plan: defaultPlan(),
          limits: PAPER_LIMITS,
          money: { ...DEFAULT_MONEY, openedTs: now },
          armedUntil: 0,
        }
  )

/**
 * What to trade, where, and what to do with positions at a stop. A run that is
 * under way ends when the rule, whether it counts, or the place to trade
 * changes: a run trades one rule from start to end. The new plan needs a new
 * arm. `flattenOnStop` alone changes nothing about a run and applies at once,
 * until the next arm.
 */
export const setBotPlan = (
  store: DocumentStore,
  viewer: Viewer,
  now: number,
  plan: Pick<BotControl, "mode" | "plan" | "flattenOnStop">
): Promise<void> =>
  changeBotControl(store, viewer, now, () => ({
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
  liveAllowed: isBoolean,
  limits: isLimits,
  cash: isInteger,
  atRisk: isInteger,
  pnlToday: isInteger,
  pnlTotal: isInteger,
  feesTotal: isInteger,
  drawdown: isInteger,
  openOrders: listOf(isOrder),
  positions: listOf(isPosition),
  armedUntil: isMoment,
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

const statusOf = ({
  userId,
}: Viewer): JsonDocument<BotStatus & BotStatusDetails> =>
  jsonDocument(`bot/${userId}/status.json`, parseReport)

/** Only the bot calls this. */
export const writeBotStatus = (
  store: DocumentStore,
  viewer: Viewer,
  status: BotStatus & BotStatusDetails
): Promise<void> => statusOf(viewer).save(store, status)

/** Null when the bot has never run, or left something unreadable. */
export const readBotStatus = async (
  store: DocumentStore,
  viewer: Viewer
): Promise<(BotStatus & BotStatusDetails) | null> =>
  (await statusOf(viewer).load(store)).value
