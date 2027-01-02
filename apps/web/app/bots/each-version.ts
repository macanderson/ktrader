/**
 * A paper bot for every strategy version, but for those with a pace of their own: which ones are missing, and the change that makes
 * each. The Bots page has a button for them, and `bots_list` tells an agent the calls. Pure:
 * `api/bots/list.ts` reads the storage, and the server checks each change again.
 *
 * Such a bot trades every contract type that its version is tested on and that a bot can be
 * given, each with a whole stake, so that its trades stand beside each of those tests.
 */
import type { BotPlan } from "@ktrader/core"
import type { BotList } from "@ktrader/core/bots/list"
import { inUse } from "@ktrader/core/bots/list"
import { versionsWithoutBot } from "@ktrader/core/bots/versions"
import { findVersion } from "@ktrader/core/strategy/catalog"
import { engineGap } from "@ktrader/core/strategy/version"

import { parseEdit, ruleNamed } from "../bot/plan-set"
import type { ListAnswer, VersionBot } from "./api"
import { freeName, newContracts, newStrategies } from "./new-bot"

const VERSION = "version:"

export function versionBots({
  bots,
  plans,
  gone,
  status,
}: {
  /** With those that were put away. */
  bots: BotList
  /** By paper bot in use: what it was told to trade. */
  plans: ReadonlyMap<string, BotPlan | null>
  /** The strategies that the owner deleted, by `bodyHash`. */
  gone: readonly string[]
  /** Of the program that runs the paper bots. A version that it cannot trade yet waits for a newer one. */
  status: { engine?: number } | null
}): VersionBot[] {
  const choices = new Map(
    newStrategies(gone).map((choice) => [
      choice.value.slice(VERSION.length),
      choice,
    ])
  )
  return versionsWithoutBot([...choices.keys()], bots, plans).flatMap(
    (version) => {
      const choice = choices.get(version)
      const rule = findVersion(version)?.rule
      if (!choice || !rule || engineGap(status, rule) !== null) return []
      // These are bots of a test: two and two, on the same contracts and with the same stake. One made here would trade other contracts than its twin.
      if (rule.pace !== undefined) return []
      const { value: strategy, label } = choice
      const markets = newContracts({ side: "paper", strategy }, { taken: [] })
      const parsed = parseEdit(
        [
          {
            ...{ id: null, strategy },
            markets: markets.map(({ value: series }) => ({
              ...{ series, percent: 100, was: null },
            })),
          },
        ],
        null
      )
      if (!parsed.ok) return []
      const [name = version] = label.split(":")
      return [
        {
          version,
          change: {
            ...{ kind: "create", side: "paper", series: null, share: null },
            ...{ name: freeName(name, inUse(bots)), legs: parsed.legs },
            starts: true,
          },
        },
      ]
    }
  )
}

/** What came of `makeBots`. */
export interface MadeBots {
  /** Those that were not made for sure, the one that failed first. Empty when all were made. */
  left: readonly VersionBot[]
  /** Why the first of `left` was not made, as a sentence. */
  problem: string | null
  /** Why a bot that was made does not trade yet, as a sentence. The ones after it were not tried. */
  notYet: string | null
}

/** Makes the bots one after the other, until something goes wrong: what stopped one would stop the next one too. */
export async function makeBots(
  asked: readonly VersionBot[],
  make: (
    change: VersionBot["change"]
  ) => Promise<{ ok: true; value: ListAnswer } | { ok: false; text: string }>,
  /** Hears the place of each one before it is made, counted from 1. */
  onTurn: (at: number) => void
): Promise<MadeBots> {
  for (const [index, { change }] of asked.entries()) {
    onTurn(index + 1)
    const made = await make(change)
    if (!made.ok)
      return { left: asked.slice(index), problem: made.text, notYet: null }
    if (made.value.problem !== null)
      return {
        ...{ left: asked.slice(index + 1), problem: null },
        notYet: made.value.problem,
      }
  }
  return { left: [], problem: null, notYet: null }
}

/**
 * Those of `asked` that are still missing, as the newest list has them. A bot whose answer was
 * lost may be there after all, and somebody else may have made one: asking for it again would
 * be refused each time and hold up the ones after it.
 *
 * @param toMake `BotsView.toMake`. Null says nothing, so all of them stay.
 */
export const stillMissing = (
  asked: readonly VersionBot[],
  toMake: readonly VersionBot[] | null
): readonly VersionBot[] =>
  toMake === null
    ? asked
    : toMake.filter(({ version }) =>
        asked.some((one) => one.version === version)
      )

/** Everything that these bots trade as one plan, for the question before they are made (`ConfirmStrategies`). */
export const planOfAll = (toMake: readonly VersionBot[]): BotPlan => ({
  kind: "set",
  legs: toMake.flatMap(({ version, change: { legs } }) =>
    legs.flatMap(({ strategy, markets }) => {
      const rule = ruleNamed(strategy, null)
      return rule === null ? [] : [{ id: version, rule, markets }]
    })
  ),
})
