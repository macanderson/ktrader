/**
 * The sizes that the bot gives to every published strategy, recorded with the code of
 * 30 December 2026 (a119b02). A run that is under way keeps them through any change of the
 * code, so a name here never changes. A new way to size is a new field of `SizeChoices`.
 *
 * `catalog.test.ts` holds the size that is written in a rule. Here the owner's settings
 * size it. `apps/bot/src/next-trade.test.ts` has what limits and cash make of a size.
 */
import { describe, expect, it } from "vitest"

import { checksumLike } from "./bot"
import type { BotMoney, SizeChoices } from "./money"
import { DEFAULT_MONEY, moneySizer, NEW_RUN_SIZES, ruleSizer } from "./money"
import type { Rule } from "./rule"
import { findVersion } from "./strategy/catalog"
import { sha256 } from "./strategy/sha256"
import { ruleWith, viewWith } from "./sim/testing"
import { DOLLAR, qtyFromContracts } from "./units"

/** Whole contracts, as a run from before 30 December 2026 counts, and what a run that starts now does. */
const CHOICES: SizeChoices[] = [{}, NEW_RUN_SIZES]

const SETTINGS: [money: Partial<BotMoney>, worth: number][] = [
  [{ sizing: { kind: "kelly", fraction: 0.5 } }, 100],
  [{ sizing: { kind: "kelly", fraction: 1 }, maxTrade: 40 * DOLLAR }, 2_345.67],
  [{ sizing: { kind: "percent", percent: 2 } }, 137.43],
  [{ sizing: { kind: "dollars", dollars: 25 * DOLLAR } }, 1_000],
  [
    { sizing: { kind: "contracts", contracts: 7 }, minTrade: 3 * DOLLAR },
    1_000,
  ],
]

/** One name for every order that a rule sends on the markets made for it, by each of the settings. The orders have their sizes in them. */
const nameOf = (rule: Rule): string => {
  const names = CHOICES.flatMap((sizes) =>
    SETTINGS.map(([money, worth]) =>
      checksumLike(
        "r2-",
        rule,
        moneySizer(
          { ...DEFAULT_MONEY, ...money },
          worth * DOLLAR,
          { edge: 0.7, share: 0.5 },
          sizes
        )
      )
    )
  )
  return sha256(names.join()).slice(0, 24)
}

/** Every version that a bot could trade on that day. One that came later needs no line here. */
const RECORDED: [id: string, name: string][] = [
  ["learned-odds@1", "3a0c7afe3a4182e251cd9381"],
  ["learned-odds@2", "d11f79c0601f5833c0d24bb9"],
  ["learned-odds@3", "c60ab33e7be8a094a7cd9bfb"],
  ["learned-odds@4", "2f2f6383defdd91b598a6bfe"],
  ["learned-odds@5", "e32ace2574cb78073248eb86"],
  ["learned-odds@6", "f2ebaffc34ad77f7f9dd75a9"],
  ["learned-odds@7", "75f02fef8891821a18f13ab0"],
  ["learned-odds@8", "66b67ea43e0f4a979c850758"],
  ["learned-odds@9", "62c8cd3905494f43fea51033"],
  ["learned-odds@10", "25fc650cc1256df19c2816d1"],
  ["learned-odds@11", "7f8125c9dcd2007fefa1256f"],
  ["learned-odds@12", "afb563207ba3c120723d6038"],
  ["learned-odds@13", "bcf9f848348255e3037ce37a"],
  ["patient-favorite@1", "574d6fa0ecd7fd06eeec1c87"],
  ["late-favorite@1", "45b412d0f8e95dccf5413ddb"],
  ["first-to-30@1", "834dc274cd4ea2b9df42845f"],
  ["snap-back@1", "6ae39ec47e51ae53e6e70b9b"],
  ["follow-bitcoin@1", "22035067428b99a4635e37c0"],
  ["after-a-big-window@1", "2a174d24136c3bf70748d6a9"],
  ["big-orders@1", "9f69bf09f9871321a955569a"],
  ["both-sides@1", "b6f917ef7a57d4f133f6deca"],
  ["early-dip@1", "548e9ef39c1956d1c10b5786"],
  ["early-drop@1", "369aa3cc8acb607c53c60096"],
  ["long-shot@1", "9409bfc75c6ce1a34d5307ed"],
  ["hourly-learned-odds@1", "549d17d1ac16c6220181d52f"],
  ["above-98@1", "9ad7621440e992b00881b3aa"],
  ["above-98@2", "d584802b15c9cf9020e5e3c2"],
  ["ladder-above-98@1", "fad3252e6ac88bafaa376631"],
]

describe("the size of an order by the owner's settings", () => {
  it.each(RECORDED)("is what it was for %s", (id, name) => {
    const version = findVersion(id)
    if (!version) throw new Error(`${id} is no longer in the catalog.`)
    expect(nameOf(version.rule)).toBe(name)
  })
})

describe("a size of 1 to 1,000 whole contracts", () => {
  const THOUSAND = Array.from({ length: 1_000 }, (_, index) => index + 1)
  /** Written as text, so that no float is on the way: 7 contracts are 700 hundredths. */
  const inHundredths = THOUSAND.map((contracts) => Number(`${contracts}00`))
  const view = viewWith()

  it("is a hundred times as many hundredths", () => {
    expect(THOUSAND.map(qtyFromContracts)).toEqual(inHundredths)
  })

  it.each([
    ["before there were hundredths", {}],
    ["that starts now", NEW_RUN_SIZES],
  ])("is the same in a rule and in the settings of a run %s", (_, sizes) => {
    const inRule = THOUSAND.map((contracts) =>
      ruleSizer(sizes)(
        ruleWith({ size: { kind: "contracts", contracts } }),
        "yes",
        5_000,
        view
      )
    )
    expect(inRule).toEqual(inHundredths)
    const inSettings = THOUSAND.map((contracts) =>
      moneySizer(
        { ...DEFAULT_MONEY, sizing: { kind: "contracts", contracts } },
        1_000 * DOLLAR,
        {},
        sizes
      )(ruleWith(), "yes", 5_000, view)
    )
    expect(inSettings).toEqual(inHundredths)
  })
})
