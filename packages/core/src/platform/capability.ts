/**
 * What an agent may do for an account, and the one thing that stays with a signed-in person.
 *
 * A capability is one thing that can be done with ktrader: one reading, one setting,
 * one command. It has the same name on every door: the API, the MCP server and the
 * command line. `callProblem` is the only rule for who may use one. Every door asks it
 * before a capability runs, and no other code decides it.
 *
 * It does not replace `isAllowed` in `access.ts`. That one says what an account may
 * use. This one says who may act for the account.
 *
 * ktrader runs by itself: an agent does whatever the app can do, at once and without a
 * yes (the owner's decision of 30 December 2026). Two guards bind agents, and nothing else:
 *
 * - No agent sends money to anybody but the account's owner. That is the effect `money`,
 *   the one entry of `PERSON_ONLY`, and `callProblem` refuses it here.
 * - No agent gives a bot with real money a strategy that is not among the best of the
 *   tests. That needs the catalog and the bot's engine, so it is `isOurBest` in
 *   `packages/kalshi/src/setup-parts.ts`, asked by `notOurBest` where an agent's choice
 *   of strategy comes in (`apps/web/server/capabilities/our-best.ts`).
 *
 * Both bind agents and take nothing from a signed-in person, who can do all of it. So
 * the rule "The owner's choices" in AGENTS.md does not remove them. The owner had asked
 * for more locks and for mandates with ranges, and took them back: "this is the sort of
 * overhead I do not want". Do not add one.
 *
 * docs/shepherd.md has the reasons.
 */

/**
 * What using a capability does. Each capability has exactly one. A command that can do
 * two of these is two capabilities, or it takes the one further down this list.
 *
 * - `ask`: asks and changes nothing else: what the caller itself may do, for a person's
 *   decision on a proposal.
 * - `read`: shows something of the account and changes nothing.
 * - `study`: research that touches no bot: a backtest, a saved rule, a candidate that is
 *   replayed on finished markets.
 * - `setting`: changes how a bot trades or how an account is set up. It neither chooses
 *   what the bot trades nor starts or stops it. How much of the account a bot may use is
 *   a setting.
 * - `strategy`: chooses what a bot trades.
 * - `power`: starts, stops, arms or restarts a bot, a run, a coding session or the agent
 *   itself, or moves a bot to another version.
 * - `permission`: changes what somebody may do: a key, a member, access, a gate. One
 *   that lets anybody else take money out is `money`.
 * - `money`: sends money to anybody but the account's owner, or gives anybody else a way
 *   to take it: a payout address, a withdrawal, a person who can sign in. Moving the
 *   owner's cash between the owner's own accounts is a `setting`.
 * - `record`: writes, changes or removes something saved: a rule, a candidate, a job's
 *   run, a whole run on paper. What the database refuses, such as a change to a part of
 *   a run, it refuses for everybody (`packages/db/src/deleted-runs.ts`).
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

/**
 * The locked effects. A capability with one of them is for a signed-in person only, and an
 * agent's call is refused. Only a decision of the owner changes this list.
 */
export const PERSON_ONLY = [
  "money",
] as const satisfies readonly CapabilityEffect[]

export interface Capability {
  /** Lowercase words with underscores, like `set_bot_limits`. The same on every door. */
  id: string
  /** What a person reads: a verb and what it acts on, like "Change the bot's limits". */
  title: string
  effect: CapabilityEffect
  /** Whether it acts on one bot. Then every call names that bot. */
  onBot: boolean
}

/**
 * Who asks. Every use of a capability has exactly one caller.
 *
 * A person is somebody who signed in to the web app and uses it in a browser. Every key
 * and every token is an agent, also one that a person made for their own use: the token
 * of the command line, and the token an MCP client got when a person signed in for it.
 * So nothing that a program holds can open the lock.
 */
export type Caller =
  | { kind: "person"; accountId: string; userId: string }
  | { kind: "agent"; accountId: string; agentId: string }

/** One use of a capability, as the server has put it together. Nothing in it is taken from the request unchecked. */
export interface CapabilityCall {
  /** The account it is for. It comes from the session or the credential, never from the request. */
  accountId: string
  /** The bot it acts on, as stored. Null for a capability that acts on no bot. */
  bot: { id: string; realMoney: boolean } | null
}

export interface CallRefusal {
  /** For programs. A code never changes its meaning. */
  code: "other_account" | "bad_call" | "person_required"
  /** For people: what is in the way and what to do now. */
  reason: string
}

const isLocked = (effect: CapabilityEffect): boolean =>
  (PERSON_ONLY as readonly CapabilityEffect[]).includes(effect)

/** "Start the bot" as it reads in the middle of a sentence. */
const inSentence = (title: string): string =>
  title.charAt(0).toLowerCase() + title.slice(1)

const ID = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/

/** What is wrong with a capability as it is declared, in one sentence. Null when it can be offered. */
export function capabilityProblem({
  id,
  title,
  effect,
  onBot,
}: Capability): string | null {
  if (!ID.test(id))
    return `The id ${id} has to be lowercase words with underscores.`
  if (title.trim() === "") return `${id} needs a title.`
  if (effect === "strategy" && !onBot)
    return `${id} chooses what a bot trades, so it acts on one bot.`
  return null
}

/**
 * Why this caller may not use this capability. Null when it may.
 *
 * It checks the account and the shape of the call for everybody. Then a person may do
 * anything that the sign-in and `isAllowed` allow, and an agent anything but what is
 * locked. Nothing that is stored, sent or said opens the lock.
 */
export function callProblem(
  caller: Caller,
  capability: Capability,
  call: CapabilityCall
): CallRefusal | null {
  const { title, effect, onBot } = capability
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
  // Asked for whoever is no person, so that a kind of caller that is new is locked out too.
  if (caller.kind !== "person" && isLocked(effect))
    return {
      code: "person_required",
      reason: `Only a signed-in person can do this. Open ktrader to ${inSentence(title)}.`,
    }
  return null
}
