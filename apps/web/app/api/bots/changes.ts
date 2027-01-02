/**
 * What the owner, or an agent for them, does to the list of bots: make one, give it another
 * name, share out the capital, put one away. Which list comes of it is worked out by
 * `@ktrader/core/bots/list`. What a bot then trades goes through its own commands
 * (`sendCommand`), the same as for every other bot. Every change is a line of `list-log.ts`.
 */
import { createHash } from "node:crypto"

import {
  type BotPlan,
  type BotStatus,
  type BotStatusDetails,
  isSubaccount,
  knowsAccounts,
  knowsList,
} from "@ktrader/core"
import {
  addBot,
  BOT_ID_LENGTH,
  type BotList,
  inUse,
  isOldBot,
  type ListedBot,
  putAway,
  renameBot,
  sharesProblem,
  WHOLE_SHARE,
  withShares,
} from "@ktrader/core/bots/list"
import { onlyVersionOf } from "@ktrader/core/bots/versions"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import {
  can,
  changeBotList,
  ownerOfBot,
  readBotControl,
  readBotList,
  readBotStatus,
} from "@ktrader/db"
import { DEFAULT_SERIES } from "@ktrader/kalshi/plan-series"
import { UPDOWN_SERIES } from "@ktrader/kalshi/coins"

import { isObject } from "../../../server/http"
import { logError } from "../../../server/log"
import {
  type AgentGiver,
  type Giver,
  givenFields,
} from "../../../server/record/giver"
import type { BotReading, RefusalReason } from "../../bot/api"
import { accountProblem, withoutAccounts } from "../../bot/kalshi-account"
import { isSetLegs, onlyLegs } from "../../bot/plan-set"
import { isPlanUnknown } from "../../bot/reading"
import { NO_SUCH_BOT, OLD_FOR_LIST } from "../../bot/words"
import type { BotListChange, ListAnswer } from "../../bots/api"
import { changeWords } from "../../bots/words"
import {
  type Answer,
  type BotTools,
  mustHavePassed,
  mustHaveSeries,
  mustKnowPlan,
  NO_FILE_STORAGE,
  planNamed,
  Refused,
  sendCommand,
  serverProblem,
} from "../bot/service"
import {
  type ListLogEntry,
  recordListChange,
  recordListOutcome,
} from "./list-log"
import { NOT_ALLOWED } from "./runs"

const refused = (
  status: number,
  reason: RefusalReason,
  error: string
): Answer<never> => ({ ok: false, status, refusal: { reason, error } })
const bad = (error: string): Answer<never> => refused(400, "bad_bot", error)

/** What people call a bot fits on a line of the list. */
const LONGEST_NAME = 40

/** Every series that a bot can be made for. */
export const BOT_SERIES: readonly string[] = [
  ...new Set([
    ...UPDOWN_SERIES.map(({ series }) => series),
    ...Object.values(DEFAULT_SERIES),
  ]),
]

const NOT_READ = bad("The change could not be read. Load the page again.")

const isShares = (value: unknown): value is Readonly<Record<string, number>> =>
  isObject(value) &&
  Object.values(value).every((share) => typeof share === "number")

/** The change with nothing else in it. What it does to the list as it stands is checked after this. */
function parseChange(body: unknown): BotListChange | null {
  if (!isObject(body)) return null
  const { kind, bot, shares, name, side, series, share, legs, starts } = body
  const { subaccount } = body
  switch (kind) {
    case "rename":
      return typeof bot === "string" && typeof name === "string"
        ? { kind, bot, name: name.trim() }
        : null
    case "shares":
      return isShares(shares) ? { kind, shares } : null
    case "put_away":
      return typeof bot === "string" ? { kind, bot } : null
    case "create":
      return typeof name === "string" &&
        (side === "real" || side === "paper") &&
        (series === null || typeof series === "string") &&
        (share === null || typeof share === "number") &&
        (subaccount === undefined || isSubaccount(subaccount)) &&
        isSetLegs(legs) &&
        typeof starts === "boolean"
        ? {
            ...{ kind, name: name.trim(), side, series, share },
            ...{ legs: onlyLegs(legs), starts },
            ...(subaccount !== undefined && { subaccount }),
          }
        : null
    default:
      return null
  }
}

function nameProblem(
  bots: BotList,
  name: string,
  own: string | null
): string | null {
  if (name === "" || name.length > LONGEST_NAME)
    return `Give the bot a name of at most ${LONGEST_NAME} letters.`
  const isTaken = inUse(bots).some(
    (bot) => bot.id !== own && bot.name.toLowerCase() === name.toLowerCase()
  )
  return isTaken ? `There is a bot called ${name} already.` : null
}

type Create = Extract<BotListChange, { kind: "create" }>

function createProblem(bots: BotList, change: Create): string | null {
  const problem = nameProblem(bots, change.name, null)
  if (problem !== null) return problem
  if (change.legs.length === 0) return "Choose a strategy for the bot."
  if (change.side === "paper")
    return change.series === null &&
      change.share === null &&
      change.subaccount === undefined
      ? null
      : "A paper bot has an account of its own, so it takes no share, no contract type and no account at Kalshi."
  if (change.series === null || !BOT_SERIES.includes(change.series))
    return "Choose the contract type that the bot trades."
  const share = change.share ?? 0
  return Number.isInteger(share) && share >= 0 && share <= WHOLE_SHARE
    ? null
    : "The share is a number from 0 to 100."
}

/** An id that no bot on the list has. Six letters and digits out of a random name. */
function freeId(bots: BotList, name: string): string {
  for (let turn = 0; ; turn++) {
    const digest = createHash("sha256").update(`${name} ${turn}`).digest()
    const letters = digest.readBigUInt64BE().toString(36).padStart(12, "0")
    const id = `b${letters.slice(1 - BOT_ID_LENGTH)}`
    if (!bots.some((bot) => bot.id === id)) return id
  }
}

const listedAs = (
  { name, side, series, share }: Create,
  trades: BotPlan,
  id: string,
  now: number
): Omit<ListedBot, "archivedTs"> => ({
  ...{ id, name, side, series, share, createdTs: now },
  version: side === "paper" ? onlyVersionOf(trades) : null,
})

const toolsOf = (
  tools: BotTools,
  { name, side }: Create,
  id: string
): BotTools => ({
  ...{ ...tools, name },
  viewer: ownerOfBot(tools.viewer, { id, side }),
})

/**
 * The account at Kalshi of a new bot with real money: the one that was asked for, or else
 * the one that the owner picked for the bot `real`. Without it the new bot would trade in
 * the account that the server names, there alone and so with all of the cash. Null on paper,
 * and for a program that trades in that account whatever anybody picks.
 *
 * @param status That of the bot `real`.
 */
async function accountOfNew(
  { store, viewer }: BotTools,
  { side, subaccount: asked }: Create,
  status: (BotStatus & BotStatusDetails) | null
): Promise<number | null> {
  if (side === "paper") return null
  if (!knowsAccounts(status)) {
    if (asked === undefined) return null
    const no = withoutAccounts({ status, statusUnreachable: false })
    throw new Refused(no.reason, no.error)
  }
  const { accounts } = status
  const pickedForReal = async (): Promise<number> => {
    const real = ownerOfBot(viewer, { id: "real", side })
    const { control, problem } = await readBotControl(store, real, (error) =>
      logError("reading the account of the bot with real money", error)
    )
    // The commands may name another account than the status, so nobody may guess here.
    if (problem === "unreachable")
      throw new Error("The commands could not be read.")
    return control.subaccount ?? accounts.used
  }
  const account = asked ?? (await pickedForReal())
  // What the bot `real` holds binds that bot alone.
  const problem = accountProblem({ ...accounts, isBound: false }, account)
  if (problem !== null) throw new Refused("bad_account", problem)
  return account
}

export interface NewBot {
  trades: BotPlan
  /** The number of its account at Kalshi. Null when nobody picks one: see `accountOfNew`. */
  account: number | null
}

/** What the new bot would trade, and where. Writes nothing. Throws `Refused` when the bot cannot be made. */
export async function planOfNewBot(
  tools: BotTools,
  change: Create
): Promise<NewBot> {
  const { store, viewer, now } = tools
  const { side } = change
  const [status, list] = await Promise.all([
    readBotStatus(store, ownerOfBot(viewer, { id: side, side })),
    readBotList(store, viewer),
  ])
  if (!knowsList(status)) throw new Refused("old_bot", OLD_FOR_LIST)
  const bots = list?.bots ?? []
  const problem = createProblem(bots, change)
  if (problem !== null) throw new Refused("bad_bot", problem)
  const account = await accountOfNew(tools, change, status)
  const trades = await planNamed(change.legs, null, tools)
  mustHavePassed(side, trades)
  mustKnowPlan(status, trades)
  const id = freeId(bots, tools.newId())
  await mustHaveSeries(
    toolsOf(tools, change, id),
    trades,
    addBot(bots, listedAs(change, trades, id, now()))
  )
  return { trades, account }
}

/** Puts the bot on the list and gives it its strategies. A bot that is on the list and could not start is said so, and stays. */
async function create(
  tools: BotTools,
  change: Create,
  by?: Giver | AgentGiver
): Promise<ListAnswer> {
  const { store, viewer, now } = tools
  const { name, side, legs, starts } = change
  const { trades, account } = await planOfNewBot(tools, change)
  const random = tools.newId()
  let made = ""
  const bots = await changeBotList(store, viewer, (newest) => {
    // This runs again when a write lost a race, or when it arrived and its answer did not.
    if (newest.some(({ id }) => id === made)) return newest
    const problem = createProblem(newest, change)
    if (problem !== null) throw new Refused("bad_bot", problem)
    made = freeId(newest, random)
    return addBot(newest, listedAs(change, trades, made, now()))
  })
  const [commands, words] =
    side === "paper" && starts
      ? [[{ kind: "start_over", legs }], "start"]
      : [
          [
            // Before the start: a bot that is on trades wherever it is at that moment.
            ...(account === null
              ? []
              : [{ kind: "kalshi_account", subaccount: account }]),
            { kind: "assign_set", legs },
            ...(starts ? [{ kind: "arm", forMs: null }] : []),
          ],
          starts ? "start" : "get its strategy",
        ]
  let problem: string | null = null
  for (const command of commands) {
    const answer = await sendCommand(toolsOf(tools, change, made), command, by)
    if (answer.ok) continue
    problem = `${name} is on the list and could not ${words}. ${answer.refusal.error}`
    break
  }
  return { bots, bot: bots.find(({ id }) => id === made) ?? null, problem }
}

/**
 * The strategy version that a bot was told to trade and nothing else, for the list to keep once
 * it is put away. Where a damaged document lost the plan, the last run says it. Null when it is
 * none, or nobody can tell.
 */
function lastTraded(reading: BotReading): string | null {
  const { control, status } = reading
  if (!isPlanUnknown(reading)) return onlyVersionOf(control.plan)
  const hashes = new Set(
    status?.legs?.map(({ strategy }) => strategy) ?? [status?.strategy]
  )
  const [only] = hashes
  return hashes.size === 1
    ? (STRATEGY_VERSIONS.find(({ hash }) => hash === only)?.id ?? null)
    : null
}

/** Stops the bot for good and takes it off the list of those in use. Its runs stay. */
async function takeAway(
  tools: BotTools,
  id: string,
  by?: Giver | AgentGiver
): Promise<ListAnswer> {
  const { store, viewer, now } = tools
  const list = await readBotList(store, viewer)
  const bot = list?.bots.find((one) => one.id === id)
  if (!bot) throw new Refused("no_such_bot", NO_SUCH_BOT)
  if (isOldBot(id))
    throw new Refused(
      "bad_bot",
      `${bot.name} is one of the first two bots, and they stay on the list. You can stop it.`
    )
  let traded: string | null = null
  if (bot.archivedTs === null) {
    const owner = ownerOfBot(viewer, bot)
    const stopped = await sendCommand(
      { ...tools, viewer: owner },
      { kind: "stop" },
      by
    )
    if (!stopped.ok)
      throw new Refused(stopped.refusal.reason, stopped.refusal.error)
    const { reading } = stopped.value
    // Noted now or never: nothing reads the commands of a bot that was put away for this.
    if (reading.controlProblem === "unreachable")
      throw new Error("The commands could not be read.")
    traded = lastTraded(reading)
  }
  const bots = await changeBotList(store, viewer, (newest) =>
    putAway(newest, id, now(), traded)
  )
  return { bots, bot: bots.find((one) => one.id === id) ?? null, problem: null }
}

async function rename(
  { store, viewer }: BotTools,
  { bot: id, name }: Extract<BotListChange, { kind: "rename" }>
): Promise<ListAnswer> {
  const bots = await changeBotList(store, viewer, (newest) => {
    if (!newest.some((bot) => bot.id === id))
      throw new Refused("no_such_bot", NO_SUCH_BOT)
    const problem = nameProblem(newest, name, id)
    if (problem !== null) throw new Refused("bad_bot", problem)
    return renameBot(newest, id, name)
  })
  return { bots, bot: bots.find((one) => one.id === id) ?? null, problem: null }
}

async function shareOut(
  { store, viewer }: BotTools,
  { shares }: Extract<BotListChange, { kind: "shares" }>
): Promise<ListAnswer> {
  const bots = await changeBotList(store, viewer, (newest) => {
    const problem = sharesProblem(newest, shares)
    if (problem !== null) throw new Refused("bad_bot", problem)
    return withShares(newest, shares)
  })
  return { bots, bot: null, problem: null }
}

const make = (
  tools: BotTools,
  change: BotListChange,
  by?: Giver | AgentGiver
): Promise<ListAnswer> => {
  switch (change.kind) {
    case "create":
      return create(tools, change, by)
    case "rename":
      return rename(tools, change)
    case "shares":
      return shareOut(tools, change)
    case "put_away":
      return takeAway(tools, change.bot, by)
  }
}

const STATUS: Partial<Record<RefusalReason, number>> = {
  bad_bot: 400,
  no_such_bot: 404,
  not_allowed: 403,
}

/** `tools` may be those of any bot: this is about all of them. `by` is who changes it, for every line that this writes. */
export async function changeBots(
  tools: BotTools,
  body: unknown,
  by?: Giver | AgentGiver
): Promise<Answer<ListAnswer>> {
  const { store, viewer } = tools
  if (!can(viewer, "practice_bot")) return NOT_ALLOWED
  const change = parseChange(body)
  if (change === null) return NOT_READ
  const unserved = serverProblem(viewer)
  if (unserved) return unserved
  if (store.kind === "memory") return NO_FILE_STORAGE
  const list = await readBotList(store, viewer).catch(() => null)
  const entry: ListLogEntry = {
    id: tools.newId(),
    ts: tools.now(),
    userId: viewer.userId,
    ...givenFields(by, viewer.userId),
    what: changeWords(change, list?.bots ?? []),
    outcome: null,
  }
  try {
    await recordListChange(store, viewer, entry)
  } catch (error) {
    logError("writing a change of the list of bots down", error)
    return refused(
      503,
      "not_written_down",
      "The change could not be written down, so it was not made. Try again in a moment."
    )
  }
  let answer: Answer<ListAnswer>
  let outcome: string
  try {
    const value = await make(tools, change, by)
    answer = { ok: true, value }
    outcome = value.problem ?? "Done."
  } catch (error) {
    if (error instanceof Refused) {
      outcome = error.problem
      answer = refused(STATUS[error.reason] ?? 409, error.reason, outcome)
    } else {
      logError(`changing the list of bots: ${change.kind}`, error)
      outcome =
        "File storage did not take the change. It may or may not have arrived: look at the list before you try again."
      answer = refused(503, "unreachable", outcome)
    }
  }
  // Without this the line stays, as a change whose outcome is not known.
  await recordListOutcome(store, viewer, {
    ...{ id: entry.id, ts: tools.now(), outcome },
  }).catch((error: unknown) => {
    logError("writing down what came of a change of the list", error)
  })
  return answer
}
