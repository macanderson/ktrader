import type { BotPlan, Rule } from "@ktrader/core"
import { defaultPlan, planFor, ruleChecksum } from "@ktrader/core"
import type { PlanLeg } from "@ktrader/core/plan-legs"
import { FAVORITES, FAVORITES_PAY_MORE } from "@ktrader/core/rules/favorites"
import {
  EVERY_MINUTE,
  PATIENT_FAVORITE,
} from "@ktrader/core/rules/learned-odds"
import {
  STRATEGY_VERSIONS,
  versionName,
  versionOf,
} from "@ktrader/core/strategy/catalog"
import { TESTED_SERIES, UPDOWN_SERIES } from "@ktrader/kalshi/coins"
import { describe, expect, it } from "vitest"

import {
  addLeg,
  BAD_SHARE,
  coinChoices,
  editOf,
  type EditLeg,
  isSetLegs,
  keptRef,
  keptRule,
  legsFor,
  onlyLegs,
  parseEdit,
  percentOf,
  planOfLegs,
  ruleNamed,
  seriesFor,
  type SetLeg,
  shareOf,
  strategyChoices,
  strategyOf,
  withGrows,
  withPercent,
  withSeries,
  withStrategy,
} from "./plan-set"

/** The name of a rule of the catalog, whatever number its version has. */
const versionRef = (rule: Rule): string => {
  const version = versionOf(rule)
  if (version === null) throw new Error("The rule is not in the catalog.")
  return `version:${version.id}`
}

const PAY_MORE = versionRef(FAVORITES_PAY_MORE)
const FAVORITE = versionRef(FAVORITES)
const HOURLY = versionRef(PATIENT_FAVORITE)

/** A rule of the owner's own: a version of the catalog with another number of entries. */
const OWN: Rule = { ...EVERY_MINUTE, maxEntries: 7 }

const set = (...legs: PlanLeg[]): BotPlan => ({ kind: "set", legs })

const SET = set(
  {
    id: "btc",
    rule: FAVORITES_PAY_MORE,
    markets: [{ series: "KXBTC15M", share: 0.5 }],
  },
  { id: "mine", rule: OWN, markets: [{ series: "KXETH15M", share: 1 / 3 }] }
)

const line = (series: string, percent: number | null, was: number | null) => ({
  series,
  percent,
  was,
})

describe("how the page names a rule", () => {
  it("names a rule of the catalog by its version, and any other as a rule of the plan", () => {
    expect(strategyOf(FAVORITES_PAY_MORE)).toBe(PAY_MORE)
    expect(strategyOf(OWN)).toBe(`plan:${ruleChecksum(OWN)}`)
    expect(keptRef(OWN)).toBe(strategyOf(OWN))
  })

  it("names a version of the catalog with another size as a rule of the plan, so its size is kept", () => {
    const larger: Rule = {
      ...FAVORITES_PAY_MORE,
      size: { kind: "contracts", contracts: 7 },
    }
    // Only when the size is part of the rule's checksum is it another rule.
    const isOther = ruleChecksum(larger) !== ruleChecksum(FAVORITES_PAY_MORE)
    expect(strategyOf(larger)).toBe(isOther ? keptRef(larger) : PAY_MORE)
  })

  it("finds the rule behind a name in the catalog or in the plan, and nowhere else", () => {
    expect(ruleNamed(PAY_MORE, null)).toEqual(FAVORITES_PAY_MORE)
    expect(ruleNamed(keptRef(OWN), SET)).toEqual(OWN)
    expect(ruleNamed(keptRef(OWN), planFor(OWN))).toEqual(OWN)
    // The plan changed, and the rule went with it.
    expect(ruleNamed(keptRef(OWN), planFor(FAVORITES))).toBe(null)
    expect(ruleNamed(keptRef(OWN), null)).toBe(null)
    expect(ruleNamed("version:nothing@1", SET)).toBe(null)
    expect(ruleNamed("saved:abc", SET)).toBe(null)
    expect(keptRule(PAY_MORE, SET)).toBe(undefined)
    expect(keptRule(keptRef(OWN), SET)).toEqual(OWN)
    expect(keptRule(keptRef(FAVORITES), SET)).toBe(null)
  })
})

describe("what the server reads of a plan of several strategies", () => {
  const sent: SetLeg[] = [
    {
      id: "btc",
      strategy: PAY_MORE,
      markets: [{ series: "KXBTC15M", share: 0.5 }],
    },
    {
      id: "mine",
      strategy: keptRef(OWN),
      markets: [{ series: "KXETH15M", share: 0.25 }],
    },
  ]

  it("takes the shape that the page sends, and nothing else", () => {
    expect(isSetLegs(sent)).toBe(true)
    expect(isSetLegs([])).toBe(true)
    const [first] = sent
    for (const broken of [
      null,
      "btc",
      {},
      [null],
      ["btc"],
      [{ ...first, id: 7 }],
      [{ ...first, id: "" }],
      [{ ...first, id: "two words" }],
      [{ ...first, strategy: undefined }],
      [{ ...first, strategy: "x".repeat(201) }],
      [{ ...first, markets: "KXBTC15M" }],
      [{ ...first, markets: [null] }],
      [{ ...first, markets: [{ series: "KXBTC15M" }] }],
      [{ ...first, markets: [{ series: "KXBTC15M", share: "half" }] }],
      [{ ...first, markets: [{ series: "KXBTC15M", share: Infinity }] }],
      [{ ...first, markets: [{ series: 15, share: 1 }] }],
      [{ ...first, markets: [{ series: "KXBTC15M", share: 1, grows: false }] }],
    ])
      expect(isSetLegs(broken), JSON.stringify(broken)).toBe(false)
  })

  it("keeps only what a strategy is made of", () => {
    const more = sent.map((leg) => ({
      ...leg,
      rule: OWN,
      markets: leg.markets.map((market) => ({ ...market, note: "more" })),
    }))
    expect(onlyLegs(more)).toEqual(sent)
    const growing = sent.map((leg) => ({
      ...leg,
      markets: leg.markets.map((market) => ({
        ...market,
        grows: true as const,
      })),
    }))
    expect(isSetLegs(growing)).toBe(true)
    expect(onlyLegs(growing)).toEqual(growing)
  })

  it("looks up each rule: in the plan for a rule that the plan holds, and with the finder for every other name", async () => {
    const asked: string[] = []
    const find = (strategy: string): Promise<Rule | null> => {
      asked.push(strategy)
      return Promise.resolve(strategy === PAY_MORE ? FAVORITES_PAY_MORE : null)
    }
    expect(await legsFor(sent, SET, find)).toEqual([
      {
        id: "btc",
        rule: FAVORITES_PAY_MORE,
        markets: [{ series: "KXBTC15M", share: 0.5 }],
      },
      { id: "mine", rule: OWN, markets: [{ series: "KXETH15M", share: 0.25 }] },
    ])
    // The finder never sees a rule of the plan.
    expect(asked).toEqual([PAY_MORE])
    // The plan holds another rule now: nothing is assigned on a guess.
    expect(await legsFor(sent, planFor(FAVORITES), find)).toBe(null)
    const [first] = sent
    const gone = [{ ...first, id: "btc", strategy: "saved:gone", markets: [] }]
    expect(await legsFor(gone, SET, find)).toBe(null)
  })

  it("makes a plan with one rule of one strategy with the whole stake on Bitcoin, and a set of anything else", () => {
    const leg = (series: string, share: number, rule = FAVORITES): PlanLeg => ({
      id: "btc",
      rule,
      markets: [{ series, share }],
    })
    expect(planOfLegs([leg("KXBTC15M", 1)])).toEqual(planFor(FAVORITES))
    expect(planOfLegs([leg("KXBTCD", 1, PATIENT_FAVORITE)])).toEqual(
      planFor(PATIENT_FAVORITE)
    )
    for (const legs of [
      [leg("KXBTC15M", 0.5)],
      [leg("KXETH15M", 1)],
      // An hourly rule on the 15-minute series is not what a plan with one rule trades.
      [leg("KXBTC15M", 1, PATIENT_FAVORITE)],
      [leg("KXBTC15M", 1), { ...leg("KXETH15M", 1), id: "eth" }],
      [
        {
          ...leg("KXBTC15M", 1),
          markets: [
            { series: "KXBTC15M", share: 1 },
            { series: "KXETH15M", share: 1 },
          ],
        },
      ],
    ])
      expect(planOfLegs(legs)).toEqual({ kind: "set", legs })
  })
})

describe("the editor of a plan", () => {
  it("opens on the strategy that a first start would take, on Bitcoin with the whole stake", () => {
    const { rule } = defaultPlan()
    expect(editOf(null)).toEqual([
      {
        id: null,
        strategy: versionRef(rule),
        markets: [line("KXBTC15M", 100, 1)],
      },
    ])
    expect(editOf(planFor(PATIENT_FAVORITE))).toEqual([
      { id: null, strategy: HOURLY, markets: [line("KXBTCD", 100, 1)] },
    ])
  })

  it("opens on the strategies of a set as they are", () => {
    expect(editOf(SET)).toEqual([
      { id: "btc", strategy: PAY_MORE, markets: [line("KXBTC15M", 50, 0.5)] },
      {
        id: "mine",
        strategy: keptRef(OWN),
        markets: [line("KXETH15M", 33.3333, 1 / 3)],
      },
    ])
  })

  it("writes a share in percent and reads it back", () => {
    expect(percentOf(1)).toBe(100)
    expect(percentOf(0.3)).toBe(30)
    expect(percentOf(0.125)).toBe(12.5)
    expect(percentOf(2)).toBe(200)
    expect(shareOf(100)).toBe(1)
    expect(shareOf(30)).toBe(0.3)
    expect(shareOf(12.5)).toBe(0.125)
    expect(shareOf(250)).toBe(2.5)
    expect(shareOf(33.3333)).toBe(0.333333)
    for (const none of [null, 0, -5, Number.NaN, Infinity])
      expect(shareOf(none)).toBe(null)
  })

  it("offers the coins that a rule was tested on for a rule on 15-minute contracts, and Bitcoin alone for an hourly rule", () => {
    expect(seriesFor("updown")).toEqual(
      TESTED_SERIES.map(({ series }) => series)
    )
    expect(seriesFor("updown")).toEqual([
      "KXBTC15M",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
    ])
    // A coin that is heard and was not tested yet is not offered, and stays where a plan names it.
    const heard = UPDOWN_SERIES.find(({ tested }) => !tested)
    if (heard === undefined) throw new Error("Every series is tested.")
    expect(seriesFor("updown")).not.toContain(heard.series)
    expect(coinChoices(PAY_MORE, null, heard.series).at(-1)).toEqual({
      value: heard.series,
      label: heard.coin.name,
    })
    expect(seriesFor("above")).toEqual(["KXBTCD"])
    expect(seriesFor("range")).toEqual(["KXBTC"])
    expect(coinChoices(PAY_MORE, null, "KXETH15M")).toEqual([
      { value: "KXBTC15M", label: "Bitcoin" },
      { value: "KXETH15M", label: "Ethereum" },
      { value: "KXSOL15M", label: "Solana" },
      { value: "KXXRP15M", label: "XRP" },
    ])
    expect(coinChoices(HOURLY, null, "KXBTCD")).toEqual([
      { value: "KXBTCD", label: "Bitcoin, hourly levels" },
    ])
    expect(coinChoices("version:ladder-above-98@1", null, "KXBTCD")).toEqual([
      { value: "KXBTCD", label: "Bitcoin, hourly levels, last 15 minutes" },
    ])
    // A series that nobody follows stays in the list while the plan names it.
    expect(coinChoices(HOURLY, null, "SOMETHING").at(-1)).toEqual({
      value: "SOMETHING",
      label: "SOMETHING",
    })
  })

  it("offers every version of the catalog, and before them the rules of the owner's own that the plan holds", () => {
    const catalog = strategyChoices(null, PAY_MORE)
    const version = versionOf(FAVORITES_PAY_MORE)
    expect(catalog).toContainEqual({
      value: PAY_MORE,
      label: version ? versionName(version) : "",
      group: "Learned odds",
    })
    expect(catalog.every(({ value }) => value.startsWith("version:"))).toBe(
      true
    )
    expect(new Set(catalog.map(({ value }) => value)).size).toBe(catalog.length)

    const [first, ...rest] = strategyChoices(SET, PAY_MORE)
    expect(first).toEqual({
      value: keptRef(OWN),
      label: "A rule of your own",
      group: "Assigned now",
    })
    expect(rest).toEqual(catalog)

    // What a strategy names is always among the choices, also when the plan lost it.
    const [lost] = strategyChoices(null, keptRef(OWN))
    expect(lost).toEqual({
      value: keptRef(OWN),
      label: "A rule that the plan no longer holds",
    })
  })

  it("offers no version that the owner deleted, except one that the plan holds", () => {
    const [gone] = STRATEGY_VERSIONS.filter(
      ({ rule }) => versionRef(rule) !== PAY_MORE
    )
    if (!gone) throw new Error("The catalog lost its versions.")
    const ref = versionRef(gone.rule)
    const refs = (plan: BotPlan | null, now: string) =>
      strategyChoices(plan, now, [gone.hash]).map(({ value }) => value)
    expect(refs(null, PAY_MORE)).toEqual(
      strategyChoices(null, PAY_MORE)
        .map(({ value }) => value)
        .filter((value) => value !== ref)
    )
    expect(refs(planFor(gone.rule), PAY_MORE)).toContain(ref)
    // What the field names already stays among the choices.
    expect(refs(null, ref)).toContain(ref)
  })

  it("adds a strategy with the last one's rule and share, on the next coin that it does not trade yet", () => {
    const one = editOf(SET).slice(0, 1)
    const two = addLeg(one, SET)
    expect(two.at(-1)).toEqual({
      id: null,
      strategy: PAY_MORE,
      markets: [line("KXETH15M", 50, null)],
    })
    const four = addLeg(addLeg(two, SET), SET)
    expect(four.map(({ markets }) => markets[0]?.series)).toEqual([
      "KXBTC15M",
      "KXETH15M",
      "KXSOL15M",
      "KXXRP15M",
    ])
    // Every coin is taken: the next one starts at the first again.
    expect(addLeg(four, SET).at(-1)?.markets[0]?.series).toBe("KXBTC15M")
    // Another rule on the same coins counts for itself.
    const other = [...four, { ...four[0], strategy: FAVORITE } as EditLeg]
    expect(addLeg(other, SET).at(-1)).toEqual({
      id: null,
      strategy: FAVORITE,
      markets: [line("KXETH15M", 50, null)],
    })
    // From nothing it is the strategy that a first start would take.
    expect(addLeg([], null)).toEqual([
      {
        id: null,
        strategy: versionRef(defaultPlan().rule),
        markets: [line("KXBTC15M", 100, null)],
      },
    ])
  })

  it("keeps the coin when the new rule can trade it, and moves to Bitcoin's hourly contracts when it cannot", () => {
    const [btc] = editOf(SET)
    if (btc === undefined) throw new Error("The set has no strategy.")
    expect(withStrategy(btc, FAVORITE, SET)).toEqual({
      ...btc,
      strategy: FAVORITE,
    })
    expect(withStrategy(btc, HOURLY, SET)).toEqual({
      id: null,
      strategy: HOURLY,
      // The share is the owner's: it comes from the plan.
      markets: [{ ...line("KXBTCD", 50, null), isOwn: true }],
    })
  })

  describe("the share that a strategy starts with", () => {
    const HIGH = "version:above-98@1"
    const percentIn = ({ markets }: EditLeg): number | null | undefined =>
      markets[0]?.percent
    /** A strategy that was added after one with the whole stake. */
    const added = (): EditLeg => {
      const leg = addLeg(editOf(planFor(FAVORITES_PAY_MORE)), null).at(-1)
      if (leg === undefined) throw new Error("Nothing was added.")
      return leg
    }

    it("is half for the favorites above 98 cents, and whole again for the next choice", () => {
      expect(percentIn(added())).toBe(100)
      const high = withStrategy(added(), HIGH, null)
      expect(percentIn(high)).toBe(50)
      expect(percentIn(withStrategy(high, FAVORITE, null))).toBe(100)
      expect(percentIn(withStrategy(high, HOURLY, null))).toBe(100)
    })

    it("does not change a share that the owner typed or that the plan holds", () => {
      const typed = withPercent(added(), 0, 30)
      expect(percentIn(withStrategy(typed, HIGH, null))).toBe(30)
      const [kept] = editOf(planFor(FAVORITES_PAY_MORE))
      if (kept === undefined) throw new Error("The plan has no strategy.")
      expect(percentIn(withStrategy(kept, HIGH, null))).toBe(100)
      // Also when the line moves to another kind of market and back.
      const hourly = withStrategy(typed, HOURLY, null)
      expect(percentIn(withStrategy(hourly, HIGH, null))).toBe(30)
    })

    it("is any that the owner wants, also twice the stake", () => {
      const high = withPercent(withStrategy(added(), HIGH, null), 0, 200)
      const all = [...editOf(planFor(FAVORITES_PAY_MORE)), high]
      expect(parseEdit(all, null)).toMatchObject({
        ok: true,
        legs: [
          { markets: [{ share: 1 }] },
          { strategy: HIGH, markets: [{ share: 2 }] },
        ],
      })
    })
  })

  it("gives a strategy a new name when its one coin changes, and keeps the name of one with several coins", () => {
    const [btc] = editOf(SET)
    if (btc === undefined) throw new Error("The set has no strategy.")
    expect(withSeries(btc, 0, "KXSOL15M")).toEqual({
      id: null,
      strategy: PAY_MORE,
      markets: [line("KXSOL15M", 50, 0.5)],
    })
    const two: EditLeg = {
      ...btc,
      markets: [line("KXBTC15M", 50, 0.5), line("KXETH15M", 25, 0.25)],
    }
    expect(withSeries(two, 1, "KXSOL15M")).toEqual({
      ...two,
      markets: [line("KXBTC15M", 50, 0.5), line("KXSOL15M", 25, 0.25)],
    })
    expect(withPercent(two, 1, 40).markets).toEqual([
      line("KXBTC15M", 50, 0.5),
      line("KXETH15M", 40, 0.25),
    ])
  })

  it("reads an editor that nobody touched as the very plan it opened on", () => {
    const untouched = parseEdit(editOf(SET), SET)
    // A third stays a third, although the field shows four decimals of it.
    expect(untouched).toMatchObject({ ok: true, plan: SET })
    expect(parseEdit(editOf(null), null)).toMatchObject({
      ok: true,
      plan: defaultPlan(),
    })
    const hourly = planFor(PATIENT_FAVORITE)
    expect(parseEdit(editOf(hourly), hourly)).toMatchObject({
      ok: true,
      plan: hourly,
    })
  })

  it("keeps a part that grows through every other change, and sends it only below a whole stake", () => {
    const growing = set({
      id: "btc",
      rule: FAVORITES_PAY_MORE,
      markets: [{ series: "KXBTC15M", share: 0.5, grows: true }],
    })
    const [btc] = editOf(growing)
    if (btc === undefined) throw new Error("The set has no strategy.")
    expect(parseEdit([btc], growing)).toMatchObject({ plan: growing })
    for (const changed of [
      withPercent(btc, 0, 40),
      withSeries(btc, 0, "KXETH15M"),
      withStrategy(btc, FAVORITE, growing),
      withStrategy(btc, HOURLY, growing),
    ])
      expect(changed.markets[0]?.grows).toBe(true)
    expect(addLeg([btc], growing).at(-1)?.markets[0]?.grows).toBe(true)
    // With a whole stake it means nothing and is not sent. A lower share has it again.
    const whole = withPercent(btc, 0, 100)
    expect(parseEdit([whole], growing)).toMatchObject({
      legs: [{ markets: [{ series: "KXBTC15M", share: 1 }] }],
    })
    expect(JSON.stringify(parseEdit([whole], growing))).not.toContain("grows")
    expect(withPercent(whole, 0, 50).markets[0]?.grows).toBe(true)
    // Switched off, and on again.
    const off = withGrows(btc, 0, false)
    expect(off.markets[0]).not.toHaveProperty("grows")
    expect(withGrows(off, 0, true)).toEqual(btc)
  })

  it("names every new strategy after its coin, and sends names of rules, never a rule", () => {
    const edit = addLeg(addLeg(editOf(planFor(FAVORITES_PAY_MORE)), null), null)
    const halves = edit.map((leg) => withPercent(leg, 0, 50))
    const parsed = parseEdit(halves, planFor(FAVORITES_PAY_MORE))
    expect(parsed).toEqual({
      ok: true,
      legs: [
        {
          id: "btc",
          strategy: PAY_MORE,
          markets: [{ series: "KXBTC15M", share: 0.5 }],
        },
        {
          id: "eth",
          strategy: PAY_MORE,
          markets: [{ series: "KXETH15M", share: 0.5 }],
        },
        {
          id: "sol",
          strategy: PAY_MORE,
          markets: [{ series: "KXSOL15M", share: 0.5 }],
        },
      ],
      plan: set(
        ...["btc", "eth", "sol"].map((id) => ({
          id,
          rule: FAVORITES_PAY_MORE,
          markets: [{ series: `KX${id.toUpperCase()}15M`, share: 0.5 }],
        }))
      ),
    })
    expect(JSON.stringify(parsed.ok ? parsed.legs : null)).not.toContain(
      "schemaVersion"
    )
  })

  it("gives a second strategy on a coin a name of its own, and leaves the names of the plan alone", () => {
    const edit: EditLeg[] = [
      ...editOf(SET),
      { id: null, strategy: FAVORITE, markets: [line("KXBTC15M", 20, null)] },
      { id: null, strategy: FAVORITE, markets: [line("KXBTC15M", 10, null)] },
    ]
    const parsed = parseEdit(edit, SET)
    expect(parsed.ok && parsed.legs.map(({ id }) => id)).toEqual([
      "btc",
      "mine",
      "btc2",
      "btc3",
    ])
  })

  it("is a plan with one rule when one strategy is left on Bitcoin with the whole stake", () => {
    const [btc] = editOf(SET)
    if (btc === undefined) throw new Error("The set has no strategy.")
    expect(parseEdit([withPercent(btc, 0, 100)], SET)).toMatchObject({
      ok: true,
      plan: planFor(FAVORITES_PAY_MORE),
    })
    // With half the stake it stays a set of one.
    expect(parseEdit([btc], SET)).toMatchObject({
      ok: true,
      plan: set({
        id: "btc",
        rule: FAVORITES_PAY_MORE,
        markets: [{ series: "KXBTC15M", share: 0.5 }],
      }),
    })
  })

  it("says which share is no share, and takes more than the whole stake", () => {
    const [btc, mine] = editOf(SET)
    if (btc === undefined || mine === undefined)
      throw new Error("The set has two strategies.")
    for (const none of [null, 0, -1])
      expect(parseEdit([btc, withPercent(mine, 0, none)], SET)).toEqual({
        ok: false,
        shares: [[null], [BAD_SHARE]],
        problem: null,
      })
    expect(parseEdit([withPercent(btc, 0, 250), mine], SET)).toMatchObject({
      ok: true,
      legs: [{ markets: [{ share: 2.5 }] }, {}],
    })
  })

  it("says in the bot's own words what else is wrong", () => {
    expect(parseEdit([], SET)).toEqual({
      ok: false,
      shares: [],
      problem: "The set has no strategy. Add one.",
    })
    const [btc] = editOf(SET)
    if (btc === undefined) throw new Error("The set has no strategy.")
    const twice: EditLeg = {
      ...btc,
      markets: [line("KXBTC15M", 50, 0.5), line("KXBTC15M", 25, null)],
    }
    expect(parseEdit([twice], SET)).toEqual({
      ok: false,
      shares: [[null, null]],
      problem:
        "Strategy 1 names the series KXBTC15M twice. Keep one of the two.",
    })
    // The plan lost the rule while the editor was open.
    const [, mine] = editOf(SET)
    if (mine === undefined) throw new Error("The set has two strategies.")
    expect(parseEdit([btc, mine], planFor(FAVORITES))).toEqual({
      ok: false,
      shares: [[null], [null]],
      problem:
        "Strategy 2 names a rule that is not there any more. Choose another one.",
    })
  })
})
