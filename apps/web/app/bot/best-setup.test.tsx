import {
  type BotControl,
  type BotStatus,
  type BotStatusDetails,
  DEFAULT_EDGE,
  DEFAULT_MONEY,
  PAPER_LIMITS,
  planFor,
} from "@ktrader/core"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
} from "@ktrader/core/go-live/paper-run"
import type { BotRelease } from "@ktrader/core/release"
import { EVERY_MINUTE } from "@ktrader/core/rules/learned-odds"
import {
  BEST_SETUPS,
  BEST_VERSIONS,
  findVersion,
  type StrategySetup,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION } from "@ktrader/core/strategy/version"
import { DOLLAR } from "@ktrader/core/units"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { BotReading, SetupTest, SetupTests } from "./api"
import { BestSetup } from "./best-setup"
import { setupWords } from "./setup-words"
import { readingOf } from "./reading"
import { planOfSetup } from "./setups"

const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)
const MINUTE = 60_000
const OPENED = NOW - 30 * MINUTE

/** A bot that knows everything the newest one knows. */
const STATUS: BotStatus & BotStatusDetails = {
  runId: "run-1",
  heartbeatTs: NOW - 3_000,
  revision: OPENED,
  mode: "paper",
  state: "running",
  stopReason: null,
  note: "Trading on paper money.",
  limits: PAPER_LIMITS,
  cash: 100_000_000,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  openOrders: [],
  positions: [],
  armedUntil: null,
  rule: null,
  shift: {
    holder: "shift-1",
    startedTs: OPENED,
    endsTs: null,
    leaseUntil: NOW + 87_000,
  },
  signals: { seq: 0, hash: "0".repeat(64) },
  problem: null,
  money: null,
  openEnds: true,
  shares: true,
  engine: ENGINE_VERSION,
  sets: true,
  grows: true,
  paperOpenedTs: OPENED,
}

/** Of a bot from before several strategies and nightly numbers. */
const BEFORE = { engine: undefined, sets: undefined }

const planOf = (setup: StrategySetup, status = STATUS) => {
  const found = planOfSetup(setup, status)
  if (found === null) throw new Error(`Nobody can trade "${setup.name}".`)
  return found.plan
}
const [FOUR_COINS, BOTH, ALONE] = BEST_SETUPS
if (!FOUR_COINS || !BOTH || !ALONE) throw new Error("There are three setups.")

/** One strategy on Bitcoin, whatever its version. */
const only = (...versions: string[]): StrategySetup => ({
  name: "Only one",
  note: "One strategy.",
  strategies: [{ versions, coin: "BTC", share: 1 }],
})

/** The commands as the first button leaves them. */
const RUNS: BotControl = {
  revision: OPENED,
  updatedTs: OPENED,
  enabled: true,
  mode: "paper",
  plan: planOf(FOUR_COINS),
  limits: PAPER_LIMITS,
  money: { ...DEFAULT_MONEY, openedTs: OPENED },
  armedTs: OPENED,
  armedUntil: null,
  flattenOnStop: false,
  clearedOrders: [],
}

const reading = (
  control: Partial<BotControl> = {},
  status: Partial<BotStatus & BotStatusDetails> | null = {},
  parts: Partial<BotReading> = {}
): BotReading => ({
  ...readingOf({
    sample: null,
    now: NOW,
    storage: "blob",
    commit: null,
    control: { ...RUNS, ...control },
    controlProblem: null,
    status: status === null ? null : { ...STATUS, ...status },
    statusUnreachable: false,
  }),
  ...parts,
})

const READY: BotRelease = {
  checkedTs: NOW,
  current: { commit: "a".repeat(40), ts: OPENED },
  ready: {
    commit: "b".repeat(40),
    ts: NOW,
    readyTs: NOW,
    changes: ["One"],
    count: 1,
  },
  previous: null,
  strategies: {},
  move: null,
  problem: null,
}

/** What the card reads out at a place of the page. Empty when there is none. */
const card = (
  one: BotReading,
  place: "top" | "setup" = "top",
  tests: SetupTests | null = {}
): string =>
  renderToStaticMarkup(
    <BestSetup
      reading={one}
      tests={tests}
      now={NOW}
      place={place}
      onCommand={() => Promise.reject(new Error("Nobody pressed it."))}
    />
  )
    .replace(/<[^>]*>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim()

describe("our best setup", () => {
  it.each(BEST_SETUPS.map((setup) => [setup.name, setup] as const))(
    "makes room on top once the bot is on with %s, and offers the others under Setup",
    (name, setup) => {
      const on = reading({ plan: planOf(setup) })
      expect(card(on)).toBe("")
      const words = setupWords(on, NOW, {})
      expect(
        words?.choices.map((choice) => [choice.name, choice.isOn])
      ).toEqual(BEST_SETUPS.map((one) => [one.name, one.name === name]))
      const text = card(on, "setup")
      expect(text).toContain("The bot is on with this.")
      expect(text.split("Start over with $100")).toHaveLength(3)
      // What the account is worth changes with every trade, and what was put in does not matter.
      const larger = {
        ...DEFAULT_MONEY,
        bankroll: 900_000_000,
        openedTs: OPENED,
      }
      expect(card(reading({ plan: planOf(setup), money: larger }))).toBe("")
    }
  )

  it("knows a setup by what it trades, not by the names and the order of its strategies", () => {
    const plan = planOf(BOTH)
    if (plan.kind !== "set") throw new Error("This setup has two strategies.")
    const legs = [...plan.legs]
      .reverse()
      .map((leg, at) => ({ ...leg, id: `mine${at}` }))
    const isOn = (one: typeof legs) =>
      setupWords(reading({ plan: { kind: "set", legs: one } }), NOW, {})
        ?.choices.filter((choice) => choice.isOn)
        .map(({ name }) => name)
    expect(isOn(legs)).toEqual([BOTH.name])
    const [first, ...rest] = legs
    if (first === undefined) throw new Error("The set is empty.")
    const markets = first.markets.map((market) => ({ ...market, share: 0.75 }))
    expect(isOn([{ ...first, markets }, ...rest])).toEqual([])
  })

  it.each<[string, BotReading]>([
    ["is off", reading({ enabled: false })],
    ["was on until a moment ago", reading({ armedUntil: NOW - 1 })],
    ["trades another strategy", reading({ plan: planFor(EVERY_MINUTE) })],
    ["trades nothing yet", reading({ plan: null, money: null }, null)],
    [
      "has another size",
      reading({
        money: { ...DEFAULT_MONEY, sizing: { kind: "percent", percent: 2 } },
      }),
    ],
    [
      "does not follow its measured edge",
      reading({
        money: { ...DEFAULT_MONEY, edge: { ...DEFAULT_EDGE, follows: false } },
      }),
    ],
    [
      "has a limit for its loss",
      reading({ limits: { ...PAPER_LIMITS, maxDailyLoss: 10_000_000 } }),
    ],
    [
      "keeps the sizes of an older version in this account",
      reading({}, { oldSizes: true }),
    ],
    [
      "has commands that cannot be used",
      reading({ enabled: false }, {}, { controlProblem: "damaged" }),
    ],
  ])("is offered when the paper bot %s", (_name, one) => {
    expect(card(one).split("Start over with $100")).toHaveLength(4)
    expect(card(one, "setup")).toBe("")
  })

  it("does not come back while the run before it makes room", () => {
    const before = { oldSizes: true, paperOpenedTs: OPENED - MINUTE }
    expect(card(reading({}, before))).toBe("")
  })

  it("is not offered with real money, away from paper, and while nobody can read the commands", () => {
    const off = { enabled: false }
    expect(card(reading(off, {}, { side: "real" }))).toBe("")
    expect(setupWords(reading({ ...off, mode: "demo" }), NOW, {})).toBeNull()
    expect(
      setupWords(reading(off, {}, { controlProblem: "unreachable" }), NOW, {})
    ).toBeNull()
  })

  it("says what it is and what the button does", () => {
    const text = card(reading({ enabled: false }))
    for (const part of [
      "Our best setup",
      ...BEST_SETUPS.flatMap(({ name, note }) => [name, note]),
      "Bitcoin, 100% of the stake: Learned odds 10: favorites with nightly numbers",
      "Bitcoin, 50% of the stake to start with: Favorites above 98¢ 1: once a window",
      "Ethereum, Solana, and XRP, 25% of the stake each to start with: Learned odds 10: ",
      "It opens a new paper account with $100.",
      "The edge picks the size of each trade, at 50% of the Kelly stake.",
      "The stake follows the edge that the bot's own trades bring in.",
      "There is no smallest and no largest trade. There is no limit on a loss. It trades until you stop it.",
      "The trade record stays.",
    ])
      expect(text).toContain(part)
    expect(text).not.toContain("newer version")
    expect(text).not.toContain("paper run")
  })

  it("says that a paper run ends with it", () => {
    const text = card(
      reading({
        plan: PAPER_RUN_PLAN,
        limits: PAPER_RUN_LIMITS,
        money: paperRunMoney(OPENED),
      })
    )
    expect(text).toContain(
      "It ends the paper run, which cannot be taken up again. The trade record stays."
    )
  })

  it("sends the strategies that it shows, one alone by its name", () => {
    const sent = setupWords(reading({ enabled: false }), NOW, {})?.choices.map(
      ({ command }) => command
    )
    const learned = "version:learned-odds@10"
    const bitcoin = [
      {
        id: "btc",
        strategy: learned,
        markets: [{ series: "KXBTC15M", share: 1 }],
      },
      {
        id: "btc2",
        strategy: "version:above-98@1",
        markets: [{ series: "KXBTC15M", share: 0.5, grows: true }],
      },
    ]
    const others = ["eth", "sol", "xrp"].map((id) => ({
      id,
      strategy: learned,
      markets: [
        { series: `KX${id.toUpperCase()}15M`, share: 0.25, grows: true },
      ],
    }))
    expect(sent).toEqual([
      { kind: "start_over", legs: [...bitcoin, ...others] },
      { kind: "start_over", legs: bitcoin },
      { kind: "start_over", strategy: learned },
    ])
  })

  it("says which coins wait for their first nightly numbers", () => {
    const waitsWith = (
      nights?: Record<string, number | null>,
      setups?: StrategySetup[]
    ) =>
      setupWords(
        reading({ enabled: false }, { nights }),
        NOW,
        {},
        setups
      )?.choices.map(({ waits }) => waits)
    const all =
      "It buys nothing until the first nightly numbers are there, and begins by itself then."
    // Before the bot trades by such numbers it does not say which there are.
    expect(waitsWith()).toEqual([all, all, all])
    const bitcoin = { KXBTC15M: NOW - 60 * MINUTE }
    expect(waitsWith(bitcoin)).toEqual([
      "On Ethereum, Solana, and XRP it buys nothing until the first nightly numbers are there, and begins by itself then.",
      null,
      null,
    ])
    expect(
      waitsWith({ ...bitcoin, KXETH15M: NOW, KXSOL15M: NOW, KXXRP15M: null })
    ).toEqual([
      "On XRP it buys nothing until the first nightly numbers are there, and begins by itself then.",
      null,
      null,
    ])
    // Other strategies do not go by them.
    expect(waitsWith({}, [only("learned-odds@5")])).toEqual([null])
  })

  it("offers an older bot only what its engine can trade, and says what a newer one trades", () => {
    const off = { enabled: false }
    const words = setupWords(reading(off, BEFORE, { release: READY }), NOW, {})
    expect(words?.choices).toMatchObject([
      {
        name: ALONE.name,
        command: { kind: "start_over", strategy: "version:learned-odds@5" },
      },
    ])
    expect(words?.newer).toBe(
      'A newer version of the bot trades "Four coins, five strategies", "Bitcoin, both rules", and "Learned odds 10: favorites with nightly numbers, pays up to 10¢ more". Press "Move both bots" first, and start over after that.'
    )
    // An engine that is new enough for each rule, in a bot that trades one at a time.
    const single = setupWords(reading(off, { sets: undefined }), NOW, {})
    expect(single?.choices.map(({ name }) => name)).toEqual([ALONE.name])
    expect(single?.newer).toContain(
      '"Four coins, five strategies" and "Bitcoin, both'
    )
    const none = [only("above-98@1")]
    expect(setupWords(reading(off, BEFORE), NOW, {}, none)).toBeNull()
  })

  it("asks to move an older bot first, and does not promise what that bot cannot do", () => {
    const old = { ...BEFORE, shares: undefined }
    // The same strategy for both, so this is about the bot alone.
    const setups = [only("learned-odds@5")]
    const words = setupWords(
      reading({ enabled: false }, old, { release: READY }),
      NOW,
      {},
      setups
    )
    expect(words?.lines.join(" ")).not.toContain("The stake follows")
    expect(words?.newer).toBe(
      'A newer version of the bot buys parts of a contract and follows what its own trades make. Press "Move both bots" first, and start over after that.'
    )
    // The server has no newer version to move to yet.
    expect(
      setupWords(reading({ enabled: false }, old), NOW, {}, setups)?.newer
    ).toContain("It is not ready on your server yet.")
  })

  it.each([
    ["money settings", { money: undefined }],
    ["a permission without an end", { openEnds: undefined }],
  ])("has no button for a bot that cannot read %s", (_name, old) => {
    const text = card(reading({ enabled: false }, old))
    expect(text).toContain(
      "The bot on your server is too old for this setup. Update the bot on its server first."
    )
    expect(text).not.toContain("Start over with $100")
    expect(
      card(reading({ enabled: false }, old, { release: READY }))
    ).toContain('Press "Move both bots" first, and start over after that.')
  })

  it("trades the best version of the favorites alone, on the engine of today", () => {
    expect(planOf(ALONE)).toEqual(
      planFor(findVersion(BEST_VERSIONS[0] ?? "")?.rule ?? EVERY_MINUTE)
    )
  })
})

describe("the K scores of our setups", () => {
  const OFF = reading({ enabled: false })
  const keyOf = (setup: StrategySetup, status = STATUS): string =>
    planOfSetup(setup, status)?.key ?? ""
  /** A nightly test of 61 days, from one midnight in UTC to another. The amounts are made up. */
  const scored = (profit: number, safety: number): SetupTest => ({
    days: 61,
    from: Date.UTC(2026, 9, 29),
    through: Date.UTC(2026, 11, 29),
    account: {
      start: 100 * DOLLAR,
      end: 150 * DOLLAR,
      days: 61,
      kScores: {
        profit,
        safety,
        days: 90,
        paths: 2_000,
        start: 100 * DOLLAR,
        low: 80 * DOLLAR,
        middle: 200 * DOLLAR,
        high: 400 * DOLLAR,
        profitable: 0.7,
        dead: 0,
        fall: 0.2,
      },
    },
  })
  const TOO_SHORT: SetupTest = {
    days: 12,
    from: Date.UTC(2026, 11, 17),
    through: Date.UTC(2026, 11, 29),
    account: {
      start: 100 * DOLLAR,
      end: 110 * DOLLAR,
      days: 12,
      kScores: null,
    },
  }
  /** A test for each setup, in the order of the list. Null for one that no night has tested. */
  const testsOf = (...each: (SetupTest | null)[]): SetupTests =>
    Object.fromEntries(
      BEST_SETUPS.flatMap((setup, at) => {
        const test = each[at]
        return test ? [[keyOf(setup), test]] : []
      })
    )
  const namesOf = (tests: SetupTests | null): string[] | undefined =>
    setupWords(OFF, NOW, tests)?.choices.map(({ name }) => name)
  const LIST = BEST_SETUPS.map(({ name }) => name)

  it("stand on each one, with how many days they come from", () => {
    const text = card(
      OFF,
      "top",
      testsOf(scored(40, 70), scored(30, 80), scored(20, 60))
    )
    for (const part of [
      "K Profit Score 40 out of 100",
      "K Safety Score 70 out of 100",
      "K Profit Score 30 out of 100",
      "K Safety Score 80 out of 100",
      "K Profit Score 20 out of 100",
      "K Safety Score 60 out of 100",
      "$100 became $200 in 90 days.",
      // The days of New York, where the first one begins on the evening before.
      "These scores come from 61 days of prices, Oct 28 to Dec 28.",
    ])
      expect(text).toContain(part)
    expect(text.split("These scores come from")).toHaveLength(4)
    expect(text).not.toContain("K scores:")
  })

  it.each<[string, SetupTests, string[]]>([
    [
      "the highest K Profit Score first",
      testsOf(scored(20, 90), scored(60, 10), scored(40, 50)),
      [BOTH.name, ALONE.name, FOUR_COINS.name],
    ],
    [
      "the safer one first where they make the same",
      testsOf(scored(50, 40), scored(50, 60), scored(50, 50)),
      [BOTH.name, ALONE.name, FOUR_COINS.name],
    ],
    [
      "the list as it is where both scores are the same",
      testsOf(scored(50, 50), scored(50, 50), scored(50, 50)),
      LIST,
    ],
  ])("put %s", (_name, tests, names) => {
    expect(namesOf(tests)).toEqual(names)
    const text = card(OFF, "top", tests)
    expect(text).toContain(
      "The strategies that did best in our tests, the highest K Profit Score first"
    )
    // They decide nothing else: every setup keeps its button.
    expect(text.split("Start over with $100")).toHaveLength(4)
    // The setup that is on stands by its score among the others too.
    const on = reading({ plan: planOf(FOUR_COINS) })
    expect(setupWords(on, NOW, tests)?.choices.map(({ name }) => name)).toEqual(
      names
    )
  })

  it("give the first one the main button", () => {
    const markup = renderToStaticMarkup(
      <BestSetup
        reading={OFF}
        tests={testsOf(scored(20, 90), scored(60, 10), scored(40, 50))}
        now={NOW}
        place="top"
        onCommand={() => Promise.reject(new Error("Nobody pressed it."))}
      />
    )
    const buttons = [...markup.matchAll(/<button[^>]*>/g)].map(([tag]) => [
      /aria-label="Start over with \$100 on ([^"]*)"/.exec(tag)?.[1],
      // The colour of the main button.
      / bg-primary /.test(tag),
    ])
    expect(buttons).toEqual([
      [BOTH.name, true],
      [ALONE.name, false],
      [FOUR_COINS.name, false],
    ])
  })

  it.each<[string, SetupTest | null, string]>([
    ["no night has tested it", null, "K scores: not tested yet."],
    [
      "its test has too few days",
      TOO_SHORT,
      "K scores: too few days to score.",
    ],
    [
      "it cannot be tested",
      { problem: "On Ethereum: no day has our odds." },
      "K scores: none. On Ethereum: no day has our odds.",
    ],
  ])(
    "leave the order of the list while one setup has none, because %s",
    (_name, test, words) => {
      const tests = testsOf(scored(20, 90), scored(60, 10), test)
      expect(namesOf(tests)).toEqual(LIST)
      const text = card(OFF, "top", tests)
      expect(text).toContain(words)
      expect(text).toContain(
        "The strategies that did best in our tests, with all of their settings"
      )
      // The others show theirs.
      expect(text).toContain("K Profit Score 60 out of 100")
      expect(text.split("Start over with $100")).toHaveLength(4)
    }
  )

  it("say so when they could not be read, which is not the same as no test", () => {
    const text = card(OFF, "top", null)
    expect(namesOf(null)).toEqual(LIST)
    expect(text).toContain(
      "K scores: they could not be read. Load this page again to see them."
    )
    expect(text).not.toContain("not tested yet")
  })

  it("are those of the strategies that this very bot would trade", () => {
    const older = reading({ enabled: false }, BEFORE)
    // The newest version was tested. This bot trades an older one, of which that says nothing.
    const newest = testsOf(scored(50, 50), scored(50, 50), scored(50, 50))
    expect(card(older, "top", newest)).toContain("K scores: not tested yet.")
    const own = {
      ...newest,
      [keyOf(ALONE, { ...STATUS, ...BEFORE })]: scored(33, 44),
    }
    const text = card(older, "top", own)
    expect(text).toContain("K Profit Score 33 out of 100")
    // One setup alone is in no order.
    expect(text).toContain("with all of their settings")
  })
})
