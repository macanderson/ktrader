/**
 * What an agent may do for an account, and what stays with a signed-in person.
 *
 * A capability is one thing that can be done with ktrader: one reading, one setting,
 * one command. It has the same name on every door: the API, the MCP server and the
 * command line. `callProblem` is the only rule for who may use one. Every door asks it
 * before a capability runs, and no other code decides it.
 *
 * It does not replace `isAllowed` in `access.ts`. That one says what an account may
 * use. This one says who may act for the account.
 *
 * An agent acts inside a mandate: a list of capabilities and bots, with a range for
 * every number the agent may set, given by a signed-in person. Some things are locked.
 * No agent can do them, whatever mandates it holds, and the locks are checked before
 * any mandate is read:
 *
 * - giving or changing a permission, also its own,
 * - starting or stopping a bot or itself, also by a setting that works as a stop,
 * - choosing what a bot with real money trades,
 * - moving money out,
 * - changing what was recorded.
 *
 * The owner asked for these locks on 30 December 2026. They bind agents and take
 * nothing from a signed-in person, who can do all of it. So the rule "The owner's
 * choices" in AGENTS.md, which removes a lock that protects the owner from the owner,
 * does not remove them. Only the owner loosens one.
 *
 * docs/shepherd.md has the reasons.
 *
 * The parts of this file, in this order: the words (effect, measure, capability, caller,
 * mandate, call, refusal), then `capabilityProblem` for a declaration, `mandateProblem`
 * for what a person gives, and `callProblem` for one use.
 */

/**
 * What using a capability does. Each capability has exactly one. A command that can do
 * two of these is two capabilities, or it takes the one further down this list.
 *
 * - `ask`: asks and changes nothing else: what the caller itself may do, for a mandate,
 *   for a person's decision on a proposal.
 * - `read`: shows something of the account and changes nothing.
 * - `study`: research that touches no bot: a backtest, a saved rule, a candidate that is
 *   replayed on finished markets.
 * - `setting`: changes how a bot trades or how an account is set up. It neither chooses
 *   what the bot trades nor starts or stops it. How much of the account a bot may use is
 *   a setting.
 * - `strategy`: chooses what a bot trades.
 * - `power`: starts, stops, arms or restarts a bot, a run or the agent itself, or moves
 *   a bot to another version.
 * - `permission`: changes what somebody may do: a mandate, a key, a member, access, a gate.
 * - `money`: moves money out of an account or between accounts.
 * - `record`: changes or removes what was recorded: a trade, a result, a log, a statement.
 */
export const CAPABILITY_EFFECTS = [
  "ask",
  "read",
  "study",
  "setting",
  "strategy",
  "power",
  "permission",
  "money",
  "record",
] as const
export type CapabilityEffect = (typeof CAPABILITY_EFFECTS)[number]

/** The locked effects. A capability with one of them is for a signed-in person only. */
export const PERSON_ONLY: readonly CapabilityEffect[] = [
  "power",
  "permission",
  "money",
  "record",
]

/** One number that a setting sets. A switch is a measure that is 0 or 1. */
export interface CapabilityMeasure {
  /** As the capability's input names it, like `maxOrderContracts`. */
  id: string
  /** What a person reads in the middle of a sentence, like "the largest order". */
  title: string
  /**
   * Where the setting works as a stop: at `at`, and beyond it on that side, the bot
   * opens nothing new. An agent may move a setting neither into that zone, which is a
   * stop, nor out of it, which is a start. Null for a measure that stops nothing at any
   * value.
   */
  stop: { at: number; side: "below" | "above" } | null
}

export interface Capability {
  /** Lowercase words with underscores, like `set_bot_limits`. The same on every door. */
  id: string
  /** What a person reads: a verb and what it acts on, like "Change the bot's limits". */
  title: string
  effect: CapabilityEffect
  /** The numbers it sets. Only a `setting` has any. */
  measures: readonly CapabilityMeasure[]
  /** Whether it acts on one bot. Then every call names that bot. */
  onBot: boolean
}

/**
 * Who asks. Every use of a capability has exactly one caller.
 *
 * A person is somebody who signed in to the web app and uses it in a browser. Every key
 * and every token is an agent, also one that a person made for their own use: the token
 * of the command line, and the token an MCP client got when a person signed in for it.
 * So nothing that a program holds can open a lock.
 */
export type Caller =
  | { kind: "person"; accountId: string; userId: string }
  | { kind: "agent"; accountId: string; agentId: string }

/** What an agent may set a measure to. Both ends count as inside. */
export interface MandateRange {
  min: number
  max: number
  /** Whether the agent may also switch it off, which a call says with null. */
  off: boolean
}

/**
 * What a signed-in person lets one agent do for one account. A mandate names every
 * capability and every bot by its id: no pattern, no "all".
 */
export interface Mandate {
  id: string
  accountId: string
  agentId: string
  /** The person who gave it. */
  givenBy: string
  /** Why, in that person's words. */
  purpose: string
  /** The capabilities it covers, by id. */
  capabilities: readonly string[]
  /** The bots it covers, by id. A capability that acts on no bot needs none. */
  bots: readonly string[]
  /**
   * The range for each measure, by the measure's id. A measure without one cannot be
   * set. What is not a number has no range: the mandate covers it whole or not at all.
   */
  ranges: Readonly<Record<string, MandateRange>>
  fromTs: number
  /** The first moment without it. Null for one that stands until a person ends it. */
  untilTs: number | null
  /** When a person ended it. Null while it stands. */
  endedTs: number | null
}

/** One use of a capability, as the server has put it together. Nothing in it is taken from the request unchecked. */
export interface CapabilityCall {
  /** The account it is for. It comes from the session or the credential, never from the request. */
  accountId: string
  /** The bot it acts on, as stored. Null for a capability that acts on no bot. */
  bot: { id: string; realMoney: boolean } | null
  /** What it would set, by the measure's id. Null switches a measure off. A measure that is left out stays as it is. */
  values: Readonly<Record<string, number | null>>
  /** What each of those measures is set to now, as stored. */
  before: Readonly<Record<string, number | null>>
}

export interface CallRefusal {
  /** For programs. A code never changes its meaning. */
  code:
    | "other_account"
    | "bad_call"
    | "person_required"
    | "no_mandate"
    | "outside_range"
  /** For people: what is in the way and what to do now. It holds no number, because only the door knows the unit. */
  reason: string
  /** The measure it is about, when it is about one. */
  measureId?: string
}

const isLocked = (effect: CapabilityEffect): boolean =>
  PERSON_ONLY.includes(effect)

/** "Start the bot" as it reads in the middle of a sentence. */
const inSentence = (title: string): string =>
  title.charAt(0).toLowerCase() + title.slice(1)

/** The entry of a record that came from outside. Not `record[id]`: an id like `constructor` would find a built-in property. */
const own = <Value>(
  record: Readonly<Record<string, Value>>,
  id: string
): Value | undefined => (Object.hasOwn(record, id) ? record[id] : undefined)

const isRange = ({ min, max }: MandateRange): boolean =>
  Number.isFinite(min) && Number.isFinite(max) && min <= max

/** Whether the bot opens nothing new with the measure at this value. */
const isStop = (
  { stop }: CapabilityMeasure,
  value: number | null | undefined
): boolean =>
  stop !== null &&
  typeof value === "number" &&
  (stop.side === "below" ? value <= stop.at : value >= stop.at)

/** Whether the range holds a value at which the measure works as a stop. */
const reachesStop = (
  { stop }: CapabilityMeasure,
  { min, max }: MandateRange
): boolean =>
  stop !== null && (stop.side === "below" ? min <= stop.at : max >= stop.at)

const ID = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/

/** What is wrong with a capability as it is declared, in one sentence. Null when it can be offered. */
export function capabilityProblem({
  id,
  title,
  effect,
  measures,
  onBot,
}: Capability): string | null {
  if (!ID.test(id))
    return `The id ${id} has to be lowercase words with underscores.`
  if (title.trim() === "") return `${id} needs a title.`
  if (effect !== "setting" && measures.length > 0)
    return `${id} is no setting, so it sets no measure.`
  if (effect === "strategy" && !onBot)
    return `${id} chooses what a bot trades, so it acts on one bot.`
  const ids = measures.map((measure) => measure.id)
  if (new Set(ids).size !== ids.length) return `${id} names a measure twice.`
  const loose = measures.find(
    ({ stop }) => stop !== null && !Number.isFinite(stop.at)
  )
  if (loose !== undefined)
    return `${id} has to say at which number ${loose.id} works as a stop.`
  return null
}

/**
 * Why this mandate cannot be given, in one sentence. Null when it can.
 *
 * @param capabilities Every capability there is. One that is not in the list does not exist.
 */
export function mandateProblem(
  mandate: Mandate,
  capabilities: readonly Capability[]
): string | null {
  const { purpose, fromTs, untilTs, ranges } = mandate
  if (purpose.trim() === "") return "A mandate says what it is for."
  if (untilTs !== null && untilTs <= fromTs)
    return "A mandate ends after it begins."
  if (mandate.capabilities.length === 0)
    return "A mandate names at least one capability."
  const named: Capability[] = []
  for (const id of mandate.capabilities) {
    const capability = capabilities.find((one) => one.id === id)
    if (capability === undefined) return `There is no capability ${id}.`
    if (isLocked(capability.effect))
      return `No mandate can let an agent ${inSentence(capability.title)}. Only a signed-in person does that.`
    named.push(capability)
  }
  for (const [id, range] of Object.entries(ranges)) {
    const measure = named
      .flatMap(({ measures }) => measures)
      .find((one) => one.id === id)
    if (measure === undefined)
      return `None of the capabilities in this mandate sets ${id}.`
    if (!isRange(range))
      return `The range for ${measure.title} needs a lowest and a highest number, in that order.`
    if (reachesStop(measure, range))
      return `The range for ${measure.title} reaches the value at which it stops the bot. Only a signed-in person stops a bot, so leave that value out.`
  }
  return null
}

type Agent = Extract<Caller, { kind: "agent" }>

/**
 * The lock that a setting can run into: a value at which the bot opens nothing new is a
 * stop, and a change away from such a value is a start. Null when the call does neither.
 */
function stopOrStart(
  { title, measures }: Capability,
  { values, before }: CapabilityCall
): CallRefusal | null {
  for (const measure of measures) {
    const value = own(values, measure.id)
    if (value === undefined || measure.stop === null) continue
    const now = own(before, measure.id)
    if (now === undefined)
      return {
        code: "bad_call",
        reason: `${title} has to say what ${measure.title} is set to now.`,
        measureId: measure.id,
      }
    if (isStop(measure, value))
      return {
        code: "person_required",
        reason: `With that value for ${measure.title} the bot stops opening anything new. Only a signed-in person stops a bot. Open ktrader to do that.`,
        measureId: measure.id,
      }
    if (isStop(measure, now))
      return {
        code: "person_required",
        reason: `As ${measure.title} is set now, the bot opens nothing new, and this change would let it trade again. Only a signed-in person starts a bot. Open ktrader to do that.`,
        measureId: measure.id,
      }
  }
  return null
}

/** Whether the mandate is in force at `now` and covers this capability and this bot for this agent. */
function covers(
  mandate: Mandate,
  agent: Agent,
  capability: Capability,
  call: CapabilityCall,
  now: number
): boolean {
  const { fromTs, untilTs, endedTs } = mandate
  return (
    mandate.accountId === agent.accountId &&
    mandate.agentId === agent.agentId &&
    fromTs <= now &&
    (untilTs === null || now < untilTs) &&
    (endedTs === null || now < endedTs) &&
    mandate.capabilities.includes(capability.id) &&
    (call.bot === null || mandate.bots.includes(call.bot.id))
  )
}

/** The first measure of the call that the mandate does not let the agent set so. Null when all are inside. */
function outsideRange(
  { ranges }: Mandate,
  { measures }: Capability,
  { values }: CapabilityCall
): CallRefusal | null {
  for (const { id, title } of measures) {
    const value = own(values, id)
    if (value === undefined) continue
    const range = own(ranges, id)
    const inside =
      range !== undefined &&
      isRange(range) &&
      (value === null ? range.off : value >= range.min && value <= range.max)
    if (!inside)
      return {
        code: "outside_range",
        reason:
          value === null
            ? `This agent's mandate does not let it switch ${title} off. A signed-in person can change the mandate in ktrader.`
            : `This agent's mandate does not allow that value for ${title}. A signed-in person can change the mandate in ktrader.`,
        measureId: id,
      }
  }
  return null
}

/**
 * Why this caller may not use this capability now. Null when it may.
 *
 * For a person it only checks the account and the shape of the call: what a person may
 * do is decided by the sign-in and by `isAllowed`. For an agent the locks come first and
 * the mandates after, so no mandate, however it was written or stored, opens a lock. One
 * mandate has to cover the whole call: two mandates do not add up.
 *
 * @param mandates Every mandate on record. Those of other agents and accounts count for nothing.
 */
export function callProblem(
  caller: Caller,
  capability: Capability,
  call: CapabilityCall,
  mandates: readonly Mandate[],
  now: number
): CallRefusal | null {
  const { title, effect, measures, onBot } = capability
  if (caller.accountId !== call.accountId)
    return {
      code: "other_account",
      reason:
        "This belongs to another account. Use a sign-in or a key of that account.",
    }
  if (onBot !== (call.bot !== null))
    return {
      code: "bad_call",
      reason: onBot
        ? `${title} acts on one bot. Say which one.`
        : `${title} is not about one bot. Leave the bot out.`,
    }
  const unknown = Object.keys(call.values).find(
    (id) => !measures.some((measure) => measure.id === id)
  )
  if (unknown !== undefined)
    return {
      code: "bad_call",
      reason: `${title} does not set ${unknown}. Leave it out.`,
    }
  if (caller.kind === "person") return null

  if (isLocked(effect))
    return {
      code: "person_required",
      reason: `Only a signed-in person can do this. Open ktrader to ${inSentence(title)}.`,
    }
  // Only a bot that is known to trade on paper passes. A strategy capability that names no bot is refused too.
  if (effect === "strategy" && call.bot?.realMoney !== false)
    return {
      code: "person_required",
      reason:
        "Only a signed-in person chooses what a bot with real money trades. Open ktrader to choose it there.",
    }
  const lock = stopOrStart(capability, call)
  if (lock !== null) return lock
  // An agent without any mandate has to be able to ask for one.
  if (effect === "ask") return null

  const covering = mandates.filter((mandate) =>
    covers(mandate, caller, capability, call, now)
  )
  const [first] = covering
  if (first === undefined)
    return {
      code: "no_mandate",
      reason: `This agent has no mandate to ${inSentence(title)}${call.bot === null ? "" : " for this bot"}. A signed-in person can give one in ktrader.`,
    }
  const refusals = covering.map((mandate) =>
    outsideRange(mandate, capability, call)
  )
  return refusals.includes(null) ? null : (refusals[0] ?? null)
}
