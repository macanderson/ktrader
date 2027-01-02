import { describe, expect, it } from "vitest"

import {
  behaviourChecksum,
  needsTenths,
  probeAnswers,
  ruleChecksum,
  ruleProbes,
  TENTHS,
  tenthsChecksum,
} from "../bot"
import { numbersOf } from "../pricing/nightly"
import type { Rule } from "../rule"
import { ABOVE_98 } from "../rules/above-98"
import { IDEAS } from "../rules/ideas"
import { EVERY_MINUTE, LEARNED_ODDS } from "../rules/learned-odds"
import { parseRule, ruleHash } from "../rules/schema"
import { backtestHash, tradeHash } from "../rules/trade-hash"
import {
  BEST_SETUPS,
  BEST_VERSIONS,
  bestFor,
  bodyHash,
  findStrategy,
  findVersion,
  PACE_TEST,
  setKey,
  STRATEGIES,
  STRATEGY_VERSIONS,
  versionName,
  versionOf,
} from "./catalog"
import { ENGINE_VERSION, engineNeeded } from "./version"

/**
 * Every version with the two checksums of how this code trades it, which a run
 * freezes at its start, and the hash that names its rule. A version is never
 * edited: when one of these fails, add a version instead.
 */
const PINS: [id: string, r1: string, r2: string, hash: string][] = [
  [
    "learned-odds@1",
    "r1-1b6d588ca912fe0f84f8644cd82d",
    "r2-04c7d0bc0ab7890c60e148f3b7d5",
    "96b946ffb3614b3db074536458454aa884fe0c2bca418c8a92e3245a29a1e984",
  ],
  [
    "learned-odds@2",
    "r1-0847eec978deb71d3b1611a67156",
    "r2-0cd07d82d526bb1366f9138b49d0",
    "dc1abd46d44b5c7924a3f9269522153af750e3fa049a53223a7e572102f9fe18",
  ],
  [
    "learned-odds@3",
    "r1-1283cd2029a5481415563c7d9019",
    "r2-0885ace610b3a319de4af6233935",
    "6db706d8e986381b0986fe110af362b986afdbfbbb518c39e4c602747e516b68",
  ],
  [
    "learned-odds@4",
    "r1-0777cd13f675da1e3104c1d205a5",
    "r2-1724da593b413819f51f21781cef",
    "03c805ae7066ae932ea7ff731b77930e91137ec1a15d55e26d51beab657da2b4",
  ],
  [
    "learned-odds@5",
    "r1-0b68526461b4561c1ede7fa41766",
    "r2-0c0613bfaba2470d370a7b2b25ed",
    "288a5d4ccfc642843d5adecdc8907d2605b3328fd693278a75c0334dfb1c413c",
  ],
  [
    "learned-odds@6",
    "r1-09bc87e719c939071ba47b216552",
    "r2-0cf808d2b662240929127cd2bc5a",
    "e8a9931038fe7018be3ba37a1edaa02e2e2645b054bb82aeb9fef4631aea5726",
  ],
  [
    "learned-odds@7",
    "r1-1bb78ae85396e90035900f35afc5",
    "r2-16b6ec45c7dfa400d9288f066502",
    "44b2a85e0e11cb94932587dd339f0276fc0095a3fcbcfd9fccacd83763206702",
  ],
  [
    "learned-odds@8",
    "r1-031fc2453d872201ee1eee06d93c",
    "r2-0cad11ece1a62409210d252a647b",
    "dce7ccd3df055dd2420e0aa851c8ef03e592089525881ac6b5ab6d399251560a",
  ],
  [
    "learned-odds@9",
    "r1-09f577e74c390e1265a507ab31ae",
    "r2-0200df0bd990d01d4d17dfddeeac",
    "b6ff2c2cd4867be39e98bf2c4fe611b7ab247ece7f1e5b7ab3828e0f0e2ebdb9",
  ],
  [
    "learned-odds@10",
    "r1-11860ca5926ef11b83518c5f69ac",
    "r2-052288f91d90d01fda16823a6b4d",
    "2bfe5180137747a3beb37393322e02052ceff1a81027c0613b12825fd0d3639a",
  ],
  [
    "learned-odds@11",
    "r1-0984fd370b2cec0cbc4bb36fa077",
    "r2-09c5e801c8a419194f479904b958",
    "c25a238a44cbd73f721ed6ced117c4c4b48d681be3e4cf4c9a5ed2bcf8cf3b77",
  ],
  [
    "learned-odds@12",
    "r1-1a438066f8c56b04adb3f656fa23",
    "r2-11f0b74cd4ef4000af02f0b03ab2",
    "854f2781331361659542ae1a5b22dd83fdbe032356a463f408d3b2aa17626116",
  ],
  [
    "learned-odds@13",
    "r1-09fd07469146b31163bfa1810b5f",
    "r2-18cf75022bcdf60b0705ada5c0dd",
    "db57402f1419c3fdb38aa9fb2adba9fb7e15f15fe3cf425e060fdf4645439b11",
  ],
  [
    "learned-odds@14",
    "r1-015874024aed25057e90fe01022a",
    "r2-1d0d2a6ba2849e18be4a0cf39e88",
    "ebb00e13456d6be6258b85473cacdc8881004fa78103b2bf7d7bc947ecf87304",
  ],
  [
    "patient-favorite@1",
    "r1-08edf12cac8474089108ecd39002",
    "r2-06d720c7d176e818357c6196a2d2",
    "7290aaab32c73bbb6f0539bfaf9b9cf6a8631f71a52a30e235c11cc57bee5f76",
  ],
  [
    "late-favorite@1",
    "r1-0e391680a74b6804e45949f76a50",
    "r2-1de48e9ec417ec19849c2ec36833",
    "32deeba2ab6f6892fd65a42269a230b2cb9a5b84d3b4d1a069836eececd96139",
  ],
  [
    "first-to-30@1",
    "r1-16e48b6300aacd1df10430bc0805",
    "r2-1bd9ec2474cc84063aded07050a7",
    "c55179a2291cd9577b53e33b9db84b0f73cf019e243c3c37650df41babc64221",
  ],
  [
    "snap-back@1",
    "r1-1ac2575be53b231f7cfc5e94799b",
    "r2-02008966b4f43f0136518b0ed8fe",
    "82cce8a01a4b464095e7800ad9232d4d54a0c3d9a5181e415e6369c9a3c99726",
  ],
  [
    "follow-bitcoin@1",
    "r1-0c6cef2a860f001a736d08106a76",
    "r2-0a444b086494db00885bae92b617",
    "0fc13085801064203379df2e056ba5165ddf87400033cb28535ff96956b10ab6",
  ],
  [
    "after-a-big-window@1",
    "r1-04b4475343f213068460ea33b76f",
    "r2-15135efcd3fd9108624955a75f28",
    "dd8cdd27c4f67f36263fcaeb331a96a80e82af6b8233943f1858f94804523022",
  ],
  [
    "big-orders@1",
    "r1-1ae6884b15a28e1beff8683b6177",
    "r2-082503f9c7e20209ef02c90a2a53",
    "91778bffeb3877b270242ae2f89e2558d8457b5fe9f246a31e47ac1b0613897d",
  ],
  [
    "both-sides@1",
    "r1-1612f488821250196b85176f1e9e",
    "r2-0583771fa8813009e2af26be775a",
    "38d3bcdec896ff98b44a2016cdea81a37bd3c2c8fe3310ff718328adee2aedab",
  ],
  [
    "early-dip@1",
    "r1-05b8db8a8fe5191b6cf471e8ebe1",
    "r2-15b5ad534702161d8b05afad3b60",
    "a10380544b317082209151f3e2f3761c24fd9888f2422962184d68a56fea666d",
  ],
  [
    "early-drop@1",
    "r1-009c9baa9b3ca704fbb35dee4fc3",
    "r2-1a64c54ceb35c3055e026160dcaa",
    "b59734b8a597b815399862362d01e50881b9b87e93e0f65b3fee4fee14c742ac",
  ],
  [
    "long-shot@1",
    "r1-06fb55eea1e7c411073e1aa51c66",
    "r2-155fc03c9f1d9a190a070d7277c6",
    "34edac70a148ce9c853128cec3f0d21b280021ae0adb121dfaa33d91f1ebb674",
  ],
  [
    "hourly-learned-odds@1",
    "r1-1fb78752153db517ddcd3a292d20",
    "r2-1e6ea1a5a2cfac0f350f7f4ec0c9",
    "10bcf7141198078aafac20f1696847c1f05b18213299265df19fce92399913f8",
  ],
  [
    "above-98@1",
    "r1-1430e72315b225048cfea8f10dc2",
    "r2-1b1122a6ee272e0ea16c441aa972",
    "f5bf2b3ff1443d81738552a0f16a6c36f68de76c444f04876687318e67cafaab",
  ],
  [
    "above-98@2",
    "r1-169338f46902671eadafbd57ed10",
    "r2-09e927738887411217109bac097b",
    "29905ae7c0dc81262fc291fd57372c101ba012e62ac753fcf816bd3fcac735da",
  ],
  [
    "above-98@3",
    "r1-182b3d86918b8102b72d0002d9e3",
    "r2-1554c26f5d4ddc00534939f848bc",
    "44dc77c6893c31286478958ab5c56ad6d3ed6b97f058193392e4ccd4a0c8d40b",
  ],
  [
    "ladder-above-98@1",
    "r1-1921933fa58b0713bcd3b31891ad",
    "r2-0b80e548d2c7b612d98a7ef9cc45",
    "e56fc484d9fedd370b8c4135e5adbe0d60de8d74ac8f8a6e31a12a2dd971ca3c",
  ],
  [
    "pace-test@1",
    "r1-0813435a2f0dba16a3efd2b873ab",
    "r2-0331a2796994061681d2363b719c",
    "8514eecd632b61abc0212ab6732deadebddb7f388815ecbd1149843bf8782676",
  ],
  [
    "pace-test@2",
    "r1-19e23a5c2b53c61c0711dd99772e",
    "r2-1d44e370d9db4016d1ac13c05685",
    "8315170b1d354d93a9584b393a987797bef9208393cb1315b6cb07c2047af10f",
  ],
  [
    "pace-test@3",
    "r1-156117c47255d412982f9a260086",
    "r2-1a5f74265166160b6e1bbc6d1a21",
    "4917e3c6811ca0230d15b9bc6bb5524207cffce898c6097f6fba6e3e9ab78e1d",
  ],
  [
    "pace-test@4",
    "r1-191f6935a22ed208de3bb905a2d3",
    "r2-1f35e999022ad80d72e9ffe297be",
    "d7449e5bff0a10928e97fb06de0fecbe9846eccfdc1e00445d1541db5c9e8e8b",
  ],
]

/** The versions that ask for the numbers of each night, by the one that is the same in all else. */
const TWINS: Record<string, string> = {
  "learned-odds@5": "learned-odds@10",
  "learned-odds@6": "learned-odds@11",
}
const twins = Object.values(TWINS)
/** Versions that were only ever tested on the numbers of each night. No version has their rule with the fixed ones. */
const NIGHTLY_ONLY = [
  "learned-odds@12",
  "learned-odds@13",
  "learned-odds@14",
  "above-98@1",
  "above-98@2",
  "above-98@3",
  "ladder-above-98@1",
  "pace-test@1",
  "pace-test@2",
  "pace-test@3",
  "pace-test@4",
]

describe("the list of strategies", () => {
  it("has a name of its own for every version", () => {
    const ids = STRATEGY_VERSIONS.map(({ id }) => id)
    const hashes = STRATEGY_VERSIONS.map(({ hash }) => hash)
    expect(new Set(ids).size).toBe(ids.length)
    expect(new Set(hashes).size).toBe(hashes.length)
  })

  it("counts the versions of each strategy from 1", () => {
    for (const { id, versions } of STRATEGIES)
      expect(versions.map((one) => [one.id, one.strategyId, one.n])).toEqual(
        versions.map((_, index) => [`${id}@${index + 1}`, id, index + 1])
      )
  })

  it.each(STRATEGY_VERSIONS)("holds a rule that can trade: $id", ({ rule }) => {
    expect(parseRule(rule).ok).toBe(true)
  })

  it.each(PINS)("still trades %s as it was tested", (id, r1, r2, hash) => {
    const version = findVersion(id)!
    expect(ruleChecksum(version.rule)).toBe(r1)
    expect(behaviourChecksum(version.rule)).toBe(r2)
    expect(version.hash).toBe(hash)
  })

  it("still trades the versions between whole cents as they were tested, by a third name", () => {
    expect(
      STRATEGY_VERSIONS.filter(({ rule }) => needsTenths(rule)).map(
        ({ id, rule }) => [id, tenthsChecksum(rule)]
      )
    ).toEqual([
      ["above-98@1", "r3-1151d1440f0e7e02256927775e6c"],
      ["above-98@2", "r3-08fa854eb6557e0dab7d248a01d6"],
      ["above-98@3", "r3-18acdd3d4009530f17ef6a571b26"],
      ["ladder-above-98@1", "r3-1cdd1d5e83e19414e7b7bf26957c"],
    ])
  })

  it.each(STRATEGY_VERSIONS)(
    "makes $id order on the markets behind a name that its run freezes",
    ({ rule }) => {
      const answers = needsTenths(rule)
        ? ruleProbes(rule, undefined, TENTHS)
        : ruleProbes(rule)
      const orders = answers.filter(([fresh]) => JSON.stringify(fresh) !== "[]")
      expect(orders.length).toBeGreaterThan(40)
      expect(answers.length - orders.length).toBeGreaterThan(40)
    }
  )

  it("has no version without such a line", () => {
    expect(PINS.map(([id]) => id)).toEqual(
      STRATEGY_VERSIONS.map(({ id }) => id)
    )
  })

  it("still names the four versions from before the others as it always did", () => {
    // Written down from `main`, where these four were all there was.
    expect(
      ["1", "2", "3", "4"].map((n) =>
        ruleChecksum(findVersion(`learned-odds@${n}`)!.rule)
      )
    ).toEqual([
      "r1-1b6d588ca912fe0f84f8644cd82d",
      "r1-0847eec978deb71d3b1611a67156",
      "r1-1283cd2029a5481415563c7d9019",
      "r1-0777cd13f675da1e3104c1d205a5",
    ])
  })

  it.each(
    STRATEGY_VERSIONS.filter(
      ({ id }) => ![...twins, ...NIGHTLY_ONLY].includes(id)
    )
  )(
    "names $id the same with the numbers behind its odds left out or not set",
    ({ id, rule, hash }) => {
      const { entry } = rule
      expect(JSON.stringify(rule)).not.toContain("numbers")
      if (entry.kind !== "edge") return
      const unset: Rule = { ...rule, entry: { ...entry, numbers: undefined } }
      expect(bodyHash(unset)).toBe(hash)
      expect(ruleHash(unset)).toBe(ruleHash(rule))
      expect(ruleChecksum(unset)).toBe(ruleChecksum(rule))
      // Set, it is another strategy with another name.
      const nightly: Rule = { ...rule, entry: { ...entry, numbers: "nightly" } }
      expect(bodyHash(nightly)).not.toBe(hash)
      expect(ruleChecksum(nightly)).not.toBe(ruleChecksum(rule))
      expect(versionOf(nightly)?.id).toBe(TWINS[id])
    }
  )

  it("names a set by everything that changes what it trades, and by nothing else", () => {
    const one = { hash: "a", series: "KXBTC15M", share: 1 }
    const two = { hash: "b", series: "KXETH15M", share: 0.25 }
    const grown = { ...two, grows: true as const }
    const keys = [
      [one, two],
      [two, one],
      [one],
      [one, grown],
      [one, { ...two, hash: "c" }],
      [one, { ...two, series: "KXSOL15M" }],
      [one, { ...two, share: 0.5 }],
    ].map(setKey)
    expect(new Set(keys).size).toBe(keys.length)
    expect(setKey([{ ...one }, { ...two, grows: undefined }])).toBe(keys[0])
    for (const { hash } of STRATEGY_VERSIONS)
      expect(setKey([{ ...one, hash }])).not.toBe(hash)
  })

  it("asks for the numbers of each night in the twins of two older versions, and in those that have no other", () => {
    const asking = STRATEGY_VERSIONS.filter(({ rule }) => numbersOf(rule))
    expect(asking.map(({ id }) => id)).toEqual([...twins, ...NIGHTLY_ONLY])
    for (const [older, twin] of Object.entries(TWINS)) {
      const [{ rule: known }, { rule }] = [
        findVersion(older)!,
        findVersion(twin)!,
      ]
      const entry = { ...known.entry, numbers: "nightly" }
      expect(rule).toEqual({ ...known, entry })
    }
  })

  it("says what each one bets on in one line and without promises", () => {
    for (const { note } of [...STRATEGIES, ...STRATEGY_VERSIONS]) {
      expect(note.length).toBeLessThan(200)
      expect(note).not.toMatch(/—|–|guarantee|always wins|safe|risk-free|\n/i)
    }
  })

  it("says in its line when a version sells by the clock or by its signal", () => {
    const told: Record<number, string> = {
      60: "sells after 60 seconds",
      120: "sells after 2 minutes",
    }
    const early = STRATEGY_VERSIONS.filter(
      ({ rule: { exit } }) =>
        exit.after !== null || exit.beforeClose !== null || exit.onReversal
    )
    expect(early.length).toBeGreaterThan(0)
    for (const { id, note, rule } of early) {
      const { after, beforeClose, onReversal } = rule.exit
      if (after !== null)
        expect(note, id).toContain(told[after] ?? `${after} seconds`)
      // In these rules a holding time is over by then, so only without one does the close show.
      else if (beforeClose !== null)
        expect(note, id).toContain(`${beforeClose} seconds before the close`)
      if (onReversal) expect(note, id).toContain("when the signal turns")
    }
  })

  it("keeps the ideas that were once taken out, after the versions that came before them", () => {
    expect(STRATEGIES.map(({ id }) => id)).toEqual([
      "learned-odds",
      "patient-favorite",
      ...Object.keys(IDEAS).filter((id) => id !== "hourly-learned-odds"),
      "hourly-learned-odds",
      "above-98",
      "ladder-above-98",
      PACE_TEST,
    ])
    for (const [id, rule] of Object.entries(IDEAS))
      expect(findVersion(`${id}@1`)?.rule).toBe(rule)
  })

  it("starts the favorites above 98¢ with half a stake in a set, the hourly levels with a quarter, and every other with a whole one", () => {
    expect(
      STRATEGIES.filter(({ startShare = 1 }) => startShare !== 1).map(
        ({ id, startShare }) => [id, startShare]
      )
    ).toEqual([
      ["above-98", 0.5],
      ["ladder-above-98", 0.25],
    ])
  })

  it("lets one version wait for its minute, which differs from learned-odds@12 in nothing else", () => {
    // A version that waits is a new one, because the wait is in its rule. Only trades can measure it, so the first one is here to be measured.
    expect(
      STRATEGY_VERSIONS.filter(
        ({ rule: { entry } }) =>
          entry.kind === "edge" && entry.waitsForMinute !== undefined
      ).map(({ id }) => id)
    ).toEqual(["learned-odds@14"])
    const known = findVersion("learned-odds@12")!
    const waits = findVersion("learned-odds@14")!
    expect(waits.rule).toEqual({
      ...known.rule,
      entry: { ...known.rule.entry, waitsForMinute: true },
    })
    // A test on past days takes the two for one. A bot, a run and the measured edge do not.
    expect(backtestHash(waits.rule)).toBe(backtestHash(known.rule))
    expect(tradeHash(waits.rule)).not.toBe(tradeHash(known.rule))
    expect(versionOf(known.rule)).toBe(known)
    expect(versionOf(waits.rule)).toBe(waits)
  })

  it("gives no bot the version that waits by itself: no setup and no list of the best names it", () => {
    const offered = BEST_SETUPS.flatMap(({ strategies }) =>
      strategies.flatMap(({ versions }) => versions)
    )
    expect([...BEST_VERSIONS, ...offered]).not.toContain("learned-odds@14")
  })

  it("does on the ladder of an hour what the favorites above 98¢ do in a window, but for the last look", () => {
    expect(findVersion("ladder-above-98@1")?.rule).toEqual({
      ...ABOVE_98,
      market: "ladder",
      filters: { ...ABOVE_98.filters, secondsLeft: { min: 120, max: 840 } },
    })
  })

  it("only pays 70¢ or more in the favorites version", () => {
    const { rule } = findVersion("learned-odds@4")!
    expect(rule).toEqual({
      ...EVERY_MINUTE,
      filters: { ...EVERY_MINUTE.filters, price: { min: 70, max: 98 } },
    })
  })

  it("changes the order, the least edge or both in the versions after the favorites", () => {
    const rule = (n: number): unknown => findVersion(`learned-odds@${n}`)!.rule
    const favorites = findVersion("learned-odds@4")!.rule
    const more = { kind: "take", maxSlippage: 10 }
    const first = { kind: "take", maxSlippage: 10, bidFirst: 5 }
    const low = { kind: "edge", minEdge: 0.5, odds: "blended" }
    expect(rule(5)).toEqual({ ...favorites, order: more })
    expect(rule(6)).toEqual({ ...favorites, order: first })
    expect(rule(7)).toEqual({ ...favorites, entry: low })
    expect(rule(8)).toEqual({ ...favorites, entry: low, order: more })
    expect(rule(9)).toEqual({ ...favorites, entry: low, order: first })
  })

  it("puts the first bid of the newest versions just below the offer, and changes the edges in one of them", () => {
    const rule = (id: string): Rule => findVersion(id)!.rule
    const bid = { bidFirst: 5, bidAt: "below_offer" }
    const learned = rule("learned-odds@10")
    expect(rule("learned-odds@12")).toEqual({
      ...learned,
      order: { kind: "take", maxSlippage: 10, ...bid },
    })
    // The one after it buys the edges below that rule's least one, and pays only while its own is there.
    expect(rule("learned-odds@13")).toEqual({
      ...learned,
      entry: { ...learned.entry, minEdge: 0.5, maxEdge: 1 },
      order: { kind: "take", maxSlippage: 0, upTo: "edge", ...bid },
    })
    const above = rule("above-98@1")
    expect(rule("above-98@2")).toEqual({
      ...above,
      order: { kind: "take", maxSlippage: 0, upTo: "edge", ...bid },
    })
    // The field is written only where it is set. So no older version has another name than before.
    const naming = STRATEGY_VERSIONS.filter((version) =>
      JSON.stringify(version.rule).includes("bidAt")
    )
    expect(naming.map(({ id }) => id)).toEqual([
      "learned-odds@12",
      "learned-odds@13",
      "learned-odds@14",
      "above-98@2",
      "above-98@3",
      "pace-test@3",
      "pace-test@4",
    ])
  })

  it("needs a newer engine only where a bid goes first, there is a highest edge, the numbers come from the night, an hour is one market, there is a stop line, or the rule has a pace", () => {
    const newer = STRATEGY_VERSIONS.filter(({ rule }) => engineNeeded(rule) > 1)
    expect(newer.map(({ id, rule }) => [id, engineNeeded(rule)])).toEqual([
      ["learned-odds@6", 3],
      ["learned-odds@9", 3],
      ["learned-odds@10", 5],
      ["learned-odds@11", 5],
      ["learned-odds@12", 7],
      ["learned-odds@13", 7],
      ["learned-odds@14", 8],
      ["above-98@1", 5],
      ["above-98@2", 7],
      ["above-98@3", 9],
      ["ladder-above-98@1", 6],
      ["pace-test@1", 10],
      ["pace-test@2", 10],
      ["pace-test@3", 10],
      ["pace-test@4", 10],
    ])
  })

  // Few of the made-up markets show a favorite, so these checksums rest on few orders. The engine's own tests say the rest.
  it.each([
    "learned-odds@6",
    "learned-odds@9",
    "learned-odds@11",
    "learned-odds@12",
  ])(
    "has a checksum from markets on which %s bids, and bids again a turn later",
    (id) => {
      const answers = probeAnswers(findVersion(id)!.rule)
      const bids = (one: unknown): boolean =>
        JSON.stringify(one).includes('"postOnly":true')
      const fresh = answers.filter(([first]) => bids(first))
      const again = answers.filter(
        ([, held, later]) => bids(held) && bids(later)
      )
      expect(fresh.length).toBeGreaterThan(3)
      expect(again.length).toBeGreaterThan(3)
    }
  )

  it("has a second checksum from markets on which learned-odds@13 bids, and bids again a turn later", () => {
    // Its edges lie so close together that hardly any market of the first one shows one.
    const { rule } = findVersion("learned-odds@13")!
    const bids = (one: unknown): boolean =>
      JSON.stringify(one).includes('"postOnly":true')
    const answers = ruleProbes(rule)
    expect(answers.filter(([fresh]) => bids(fresh)).length).toBeGreaterThan(40)
    // Behind the seven answers about a waiting order: what it does with a position, and a turn later.
    expect(
      answers.filter((one) => bids(one[8]) && bids(one[9])).length
    ).toBeGreaterThan(10)
  })
})

describe("the version of a rule", () => {
  it("is found whatever the size", () => {
    const large = {
      ...LEARNED_ODDS,
      size: { kind: "contracts", contracts: 500 } as const,
    }
    expect(versionOf(large)?.id).toBe("learned-odds@1")
    expect(bodyHash(large)).toBe(bodyHash(LEARNED_ODDS))
  })

  it("is nothing for a rule of the owner's own", () => {
    expect(versionOf({ ...LEARNED_ODDS, cooldown: 77 })).toBeNull()
  })

  it("is not found under a wrong id", () => {
    expect(findVersion("learned-odds@99")).toBeNull()
    expect(findStrategy("no-such-strategy")).toBeNull()
  })

  it("has a name that says which strategy it belongs to", () => {
    expect(versionName(findVersion("learned-odds@2")!)).toBe(
      "Learned odds 2: every minute"
    )
  })
})

describe("the setups of a new paper account", () => {
  it("name versions of the catalog, and each strategy of a setup trades on its own", () => {
    const names = BEST_SETUPS.map(({ name }) => name)
    expect(new Set(names).size).toBe(names.length)
    for (const { name, note, strategies } of BEST_SETUPS) {
      expect(note, name).toMatch(/\.$/)
      expect(strategies.length, name).toBeGreaterThan(0)
      for (const { versions, share } of strategies) {
        expect(versions.length, name).toBeGreaterThan(0)
        for (const id of versions) expect(findVersion(id)?.id).toBe(id)
        expect(share, name).toBeGreaterThan(0)
      }
      // The same rule twice on one coin would be one strategy with a larger share.
      const each = strategies.map(
        ({ versions, coin }) => `${versions[0]} ${coin}`
      )
      expect(new Set(each).size, name).toBe(each.length)
    }
  })

  it("all begin with the same strategy in one bot, because its days are the ones that a setup is tested on", () => {
    for (let engine = 1; engine <= ENGINE_VERSION; engine++) {
      const firsts = BEST_SETUPS.flatMap(({ strategies }) => {
        const best = strategies.map(({ versions, coin, share }) => ({
          id: bestFor({ engine }, versions)?.version.id,
          ...{ coin, share },
        }))
        return best.some(({ id }) => id === undefined) ? [] : [best[0]]
      })
      expect(firsts[0], `engine ${engine}`).toMatchObject({
        ...{ coin: "BTC", share: 1 },
      })
      for (const first of firsts)
        expect(first, `engine ${engine}`).toEqual(firsts[0])
    }
  })

  it("trade the best version of the favorites wherever they trade the favorites", () => {
    const favorites = BEST_SETUPS.flatMap(({ strategies }) =>
      strategies.filter(({ versions }) => versions.includes("learned-odds@10"))
    )
    expect(new Set(favorites.map(({ coin }) => coin)).size).toBe(4)
    for (const { versions } of favorites)
      expect(versions[0]).toBe(BEST_VERSIONS[0])
  })

  it("let the main rule take the stake before the one for its smaller edges", () => {
    for (const { name, strategies } of BEST_SETUPS) {
      const at = strategies.findIndex(({ versions }) =>
        versions.includes("learned-odds@13")
      )
      const main = strategies.findIndex(
        ({ versions, coin }) =>
          versions[0] === BEST_VERSIONS[0] && coin === strategies[at]?.coin
      )
      if (at !== -1) expect(main, name).toBeLessThan(at)
      if (at !== -1) expect(main, name).toBeGreaterThanOrEqual(0)
    }
  })

  it("have one for every bot, also for one of the first engine", () => {
    for (const status of [null, {}, { engine: 1 }, { engine: ENGINE_VERSION }])
      expect(
        BEST_SETUPS.some(({ strategies }) =>
          strategies.every(({ versions }) => bestFor(status, versions) !== null)
        )
      ).toBe(true)
  })
})

describe("the best version", () => {
  it("names versions of the catalog, each once", () => {
    expect(BEST_VERSIONS.length).toBeGreaterThan(0)
    expect(new Set(BEST_VERSIONS).size).toBe(BEST_VERSIONS.length)
    for (const id of BEST_VERSIONS) expect(findVersion(id)?.id).toBe(id)
  })

  it("has a version for every bot, also for one of the first engine", () => {
    for (const status of [null, {}, { engine: 1 }])
      expect(bestFor(status)).not.toBeNull()
  })

  it("puts the nightly numbers before the fixed ones, and the bid just below the offer before both", () => {
    const best = "learned-odds@12"
    expect(bestFor({ engine: ENGINE_VERSION })?.version.id).toBe(best)
    expect(bestFor({ engine: 5 })).toMatchObject({
      version: { id: "learned-odds@10" },
      better: { id: best },
    })
    expect(bestFor({ engine: 1 })).toMatchObject({
      version: { id: "learned-odds@5" },
      better: { id: best },
    })
  })

  it("is the best that the bot's engine can trade, and names a better one that needs a newer bot", () => {
    const first = findVersion("learned-odds@5")
    const newer = STRATEGY_VERSIONS.find(({ rule }) => engineNeeded(rule) > 1)
    if (!first || !newer) throw new Error("The catalog has no such versions.")
    const ids = [newer.id, first.id]
    const best = { version: newer, better: null }
    expect(bestFor({}, ids)).toEqual({ version: first, better: newer })
    expect(bestFor({ engine: engineNeeded(newer.rule) }, ids)).toEqual(best)
    // No bot has reported, so none has to read the rule yet.
    expect(bestFor(null, ids)).toEqual(best)
    expect(bestFor({}, [newer.id])).toBeNull()
    expect(bestFor({}, [first.id, newer.id])).toEqual({
      version: first,
      better: null,
    })
  })
})
