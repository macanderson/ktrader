/**
 * The super user's side of sharing: every version of a strategy and every saved rule, who may
 * use each, and who does. Nothing is shared by itself. A newer version and a changed rule have
 * ids of their own, so they begin unshared, and nothing takes the place of what is shared.
 *
 * The bots of the super user know nothing of this, and no bot is changed from here: the process
 * of a user's own bot asks the database every ten seconds what it may open.
 */
import type { Rule } from "@ktrader/core"
import { bodyHash, findVersion } from "@ktrader/core/strategy/catalog"
import type { Db, Viewer } from "@ktrader/db"
import { isSuperUser, listRules } from "@ktrader/db"
import { isBoolean, isText, listOf, orMissing, shape } from "@ktrader/db/check"
import {
  listStrategyOffers,
  type OfferResults,
  ownVersionId,
  readOfferedRule,
  saveOfferResults,
  saveStrategyOffer,
  type StrategyOffer,
} from "@ktrader/db/strategy-offers"
import { listUserProfiles, type UserProfile } from "@ktrader/db/tenant-users"
import { isSealedFor } from "@ktrader/live/jobs/seal"

import type { BotTools } from "../../app/api/bot/service"
import type { BotSide } from "../../app/bot/side"
import {
  lacksResults,
  readStrategiesPage,
  type StrategiesRead,
  type StrategyRow,
} from "../../app/strategies/load"
import type {
  SharingAsked,
  SharingOffer,
  SharingRow,
  SharingShown,
  SharingUser,
  StrategyUse,
} from "../../lib/sharing/api"
import { isShared, losingWith } from "../../lib/sharing/rows"
import { LONGEST_EXPLANATION, LONGEST_NAME } from "../../lib/sharing/sizes"
import type { Answer } from "../http"
import { logError } from "../log"
import { asSuperUser, documentsOfMember } from "../storage"

import { resultsOf, scoresOf, toldResults } from "./results"
import { holdsOf, readBotOfUser, usesStrategy, type BotOfUser } from "./use"

export interface SharingTools {
  viewer: Viewer
  openDb: () => Promise<Db | null>
  now: () => number
  /** The super user's two bots, for the results. Each says who reads (`caller`). */
  bots: () => Promise<Record<BotSide, BotTools>>
}

const MOST_USERS = 100

export const isSharingAsked = shape<SharingAsked>({
  strategy: isText,
  isForAll: isBoolean,
  users: (value): value is string[] =>
    listOf(isText)(value) && value.length <= MOST_USERS,
  name: orMissing(isText),
  explanation: orMissing(isText),
  seen: orMissing(listOf(isText)),
})

const yes = <T>(value: T): Answer<T> => ({ ok: true, value })
const no = (status: number, reason: string, error: string): Answer<never> => ({
  ok: false,
  status,
  refusal: { reason, error },
})
const NOT_ALLOWED = no(
  403,
  "not_allowed",
  "Only the owner of ktrader shares strategies."
)

/** What is shared is in the database and nowhere else. */
export const NO_DATABASE = no(
  503,
  "no_database",
  "No database is connected, so nobody can say what is shared with whom."
)

type Member = UserProfile & { name: string }

const nameOf = ({ firstName, lastName, email, userId }: UserProfile): string =>
  [firstName, lastName].filter(Boolean).join(" ") || email || userId

interface Known {
  offers: StrategyOffer[]
  members: Member[]
}

/** What was shared, and everybody that something can be shared with. */
const readKnown = async (viewer: Viewer): Promise<Known> => {
  const { offers, profiles } = await asSuperUser(
    viewer,
    "What is shared with users, for the page of the super user.",
    async (scope) => ({
      offers: await listStrategyOffers(scope),
      profiles: await listUserProfiles(scope),
    })
  )
  return {
    offers,
    // The super user has every strategy anyway.
    members: profiles
      .filter(({ userId }) => userId !== viewer.userId)
      .map((profile) => ({ ...profile, name: nameOf(profile) })),
  }
}

/** The bot of every user. One that nobody could read is null. */
const readBots = (
  viewer: Viewer,
  members: readonly Member[]
): Promise<{ member: Member; bot: BotOfUser | null }[]> =>
  Promise.all(
    members.map(async (member) => {
      const { accountId, userId } = member
      try {
        return {
          member,
          bot: await readBotOfUser(documentsOfMember(viewer, member), {
            ...{ accountId, userId, role: "member" },
          }),
        }
      } catch (error) {
        logError("reading what the bot of a user trades", error)
        return { member, bot: null }
      }
    })
  )

const usesOf = (
  ruleHash: string,
  bots: Awaited<ReturnType<typeof readBots>>
): StrategyUse[] =>
  bots.flatMap(({ member, bot }) =>
    bot && usesStrategy(bot, ruleHash)
      ? [
          {
            ...{ userId: member.userId, name: member.name },
            ...{ isOn: bot.control.enabled, holds: holdsOf(bot) },
          },
        ]
      : []
  )

const offerShown = (one: StrategyOffer): SharingOffer => ({
  ...{ name: one.name, explanation: one.explanation },
  isForAll: one.isForAll,
  users: one.users.map(({ userId }) => userId),
})

/** The rows of the Strategies page that can be shared, each by the id that it is shared with. */
const shareable = (
  page: Pick<StrategiesRead, "strategies" | "own">
): { strategy: string; group: string; row: StrategyRow }[] => [
  ...page.strategies.flatMap(({ name, rows }) =>
    rows.map((row) => ({
      strategy: row.ref.slice("version:".length),
      group: name,
      row,
    }))
  ),
  ...page.own
    .filter(({ ref }) => ref.startsWith("saved:"))
    .map((row) => ({
      strategy: ownVersionId(row.rule),
      group: "Your saved rules",
      row,
    })),
]

const NO_BOT =
  "What the bot of a user does could not be read, so it may be missing who trades a strategy. Load the page again in a minute."

export async function readSharing(
  tools: SharingTools
): Promise<Answer<SharingShown>> {
  const { viewer } = tools
  if (!isSuperUser(viewer)) return NOT_ALLOWED
  if ((await tools.openDb()) === null) return NO_DATABASE
  const [page, { offers, members }] = await Promise.all([
    tools.bots().then(readStrategiesPage),
    readKnown(viewer),
  ])
  const bots = await readBots(viewer, members)
  const now = tools.now()
  const offered = new Map(offers.map((one) => [one.versionId, one]))
  const offerOf = (strategy: string): SharingRow["offer"] => {
    const one = offered.get(strategy)
    return one ? offerShown(one) : null
  }
  const rows = new Map<string, SharingRow>()
  for (const { strategy, group, row } of shareable(page))
    // Two saved rules that are the same are one strategy.
    if (!rows.has(strategy))
      rows.set(strategy, {
        ...{ strategy, group, title: row.title, ...scoresOf(row) },
        results: toldResults(resultsOf(row, now)),
        offer: offerOf(strategy),
        usedBy: usesOf(bodyHash(row.rule), bots),
      })
  // Deleted or changed since, and still somebody's until the super user ends it.
  for (const one of offers)
    if (!rows.has(one.versionId) && isShared({ offer: offerShown(one) }))
      rows.set(one.versionId, {
        ...{ strategy: one.versionId, title: one.name },
        group: "Not in your list any more",
        ...{ scores: null, unscored: "It was deleted or changed" },
        results: toldResults(
          one.results ?? {
            ...{ asOfTs: now, contracts: "" },
            ...{ test: null, paper: null, real: null },
          }
        ),
        offer: offerOf(one.versionId),
        usedBy: usesOf(one.ruleHash, bots),
      })
  const problems = [...page.problems]
  if (bots.some(({ bot }) => bot === null)) problems.push(NO_BOT)
  return yes({
    rows: [...rows.values()],
    users: members.map(({ userId, name }): SharingUser => ({ userId, name })),
    problems,
  })
}

/** What a change of sharing would do, once it is known to be one that can be made. */
export interface SharingPlan {
  versionId: string
  rule: Rule
  name: string
  explanation: string
  isForAll: boolean
  members: Member[]
  /** Those who trade it and lose it with this. */
  losing: StrategyUse[]
}

const ruleFor = async (
  { viewer, openDb }: SharingTools,
  strategy: string,
  offer: StrategyOffer | undefined
): Promise<Rule | null> => {
  // What is shared keeps its rule, whatever became of it in the list.
  if (offer)
    return asSuperUser(
      viewer,
      "The rule of a shared strategy, to change who may use it.",
      (scope) => readOfferedRule(scope, offer)
    )
  const version = findVersion(strategy)
  if (version) return version.rule
  const db = await openDb()
  const saved = db ? await listRules(db, viewer) : []
  return saved.find(({ rule }) => ownVersionId(rule) === strategy)?.rule ?? null
}

const listOfNames = new Intl.ListFormat("en-US")

/** Checks a change and says what it would do. Changes nothing. */
export async function planSharing(
  tools: SharingTools,
  asked: SharingAsked
): Promise<Answer<SharingPlan>> {
  const { viewer } = tools
  if (!isSuperUser(viewer)) return NOT_ALLOWED
  if ((await tools.openDb()) === null) return NO_DATABASE
  const { offers, members } = await readKnown(viewer)
  const offer = offers.find(({ versionId }) => versionId === asked.strategy)
  const rule = await ruleFor(tools, asked.strategy, offer)
  if (rule === null)
    return no(
      404,
      "unknown_strategy",
      "There is no such strategy. Load the page again to see what there is."
    )
  const name = (asked.name ?? offer?.name ?? "").trim()
  const explanation = (asked.explanation ?? offer?.explanation ?? "").trim()
  if (name === "" || explanation === "")
    return no(
      400,
      "no_words",
      "Give the strategy a plain name and a short explanation first. Users read those in place of the rule."
    )
  if (name.length > LONGEST_NAME || explanation.length > LONGEST_EXPLANATION)
    return no(
      400,
      "too_long",
      `The name can have ${LONGEST_NAME} characters and the explanation ${LONGEST_EXPLANATION}.`
    )
  const wanted = new Set(asked.users)
  const chosen = members.filter(({ userId }) => wanted.has(userId))
  if (chosen.length !== wanted.size)
    return no(
      404,
      "unknown_user",
      "One of these users does not exist. Load the page again to see who there is."
    )
  const bots = await readBots(viewer, members)
  const losing = losingWith(
    {
      usedBy: usesOf(bodyHash(rule), bots),
      offer: offer ? offerShown(offer) : null,
    },
    asked
  )
  // Nobody can say then who trades it, and that has to be said before sharing ends.
  const losesIt = ({ userId }: Member): boolean =>
    offer !== undefined &&
    !asked.isForAll &&
    !wanted.has(userId) &&
    (offer.isForAll || offer.users.some((one) => one.userId === userId))
  if (bots.some(({ member, bot }) => bot === null && losesIt(member)))
    return no(
      503,
      "unreachable",
      "It could not be read who trades this right now, so nothing was changed. Try again in a moment."
    )
  const unseen = losing.filter(({ userId }) => !asked.seen?.includes(userId))
  if (unseen.length > 0)
    return no(
      409,
      "in_use",
      `${listOfNames.format(unseen.map((one) => one.name))} ${unseen.length === 1 ? "trades" : "trade"} this right now. When sharing ends, the bot buys nothing more with it and handles what it holds by the strategy's own rule. Confirm that you have seen who it is.`
    )
  return yes({
    ...{ versionId: asked.strategy, rule, name, explanation },
    ...{ isForAll: asked.isForAll, members: chosen, losing },
  })
}

/** "all users", "Anna Example and Bert Sample", or "nobody". */
export const whoWords = ({
  isForAll,
  members,
}: Pick<SharingPlan, "isForAll" | "members">): string =>
  isForAll
    ? "all users"
    : members.length === 0
      ? "nobody"
      : listOfNames.format(members.map(({ name }) => name))

/** Says who may use a strategy from now on. Answers with one sentence. */
export async function changeSharing(
  tools: SharingTools,
  asked: SharingAsked
): Promise<Answer<string>> {
  const planned = await planSharing(tools, asked)
  if (!planned.ok) return planned
  const { versionId, rule, name, explanation, isForAll, members, losing } =
    planned.value
  const now = tools.now()
  const results = await currentResults(tools)
    .then((all) => all?.get(versionId) ?? null)
    .catch((error: unknown) => {
      logError("reading what a shared strategy made", error)
      return null
    })
  await asSuperUser(
    tools.viewer,
    "The super user changed who may use a strategy.",
    (scope) =>
      saveStrategyOffer(
        scope,
        {
          ...{ versionId, name, explanation, rule, results, isForAll },
          users: members.map(({ accountId, userId }) => ({
            accountId,
            userId,
          })),
        },
        now
      )
  )
  const ended =
    losing.length === 0
      ? ""
      : ` The bot of ${listOfNames.format(losing.map((one) => one.name))} opens nothing new with it within a minute, and keeps handling what it holds.`
  return yes(`"${name}" is shared with ${whoWords(planned.value)} now.${ended}`)
}

/**
 * Null when this reading would tell users less than is known, so what was written down stays:
 * a store did not answer, or an agent asks, who gets no sealed day. `refreshSharedResults`
 * fills it in within the hour.
 */
const currentResults = async (
  tools: SharingTools
): Promise<Map<string, OfferResults> | null> => {
  const bots = await tools.bots()
  if (isSealedFor(bots.paper.caller)) return null
  const page = await readStrategiesPage(bots)
  if (lacksResults(page)) return null
  const now = tools.now()
  return new Map(
    shareable(page).map(({ strategy, row }) => [strategy, resultsOf(row, now)])
  )
}

/**
 * Writes down what the shared strategies made since, for the users who read it. A job calls this.
 * While nothing is shared it reads nothing else.
 */
export async function refreshSharedResults(tools: SharingTools): Promise<void> {
  if ((await tools.openDb()) === null) return
  const offers = await asSuperUser(
    tools.viewer,
    "What the shared strategies made since, for those who may use them.",
    listStrategyOffers
  )
  const shared = offers.filter((one) => isShared({ offer: offerShown(one) }))
  if (shared.length === 0) return
  const all = await currentResults(tools)
  if (all === null) return
  const fresh = new Map(
    shared.flatMap(({ versionId }) => {
      const results = all.get(versionId)
      return results ? [[versionId, results] as const] : []
    })
  )
  await asSuperUser(
    tools.viewer,
    "What the shared strategies made since, for those who may use them.",
    (scope) => saveOfferResults(scope, fresh)
  )
}
