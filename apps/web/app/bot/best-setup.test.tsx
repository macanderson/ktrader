import {
  type BotControl,
  type BotStatus,
  type BotStatusDetails,
  DEFAULT_EDGE,
  DEFAULT_MONEY,
  PAPER_LIMITS,
  planFor,
} from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import {
  PAPER_RUN_LIMITS,
  PAPER_RUN_PLAN,
  paperRunMoney,
} from "@ktrader/core/go-live/paper-run"
import { moneyPreset, REAL_LIMITS, REAL_MONEY } from "@ktrader/core/money"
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
import { describe, expect, it, vi } from "vitest"

import type { BotReading, SetupTest, SetupTests } from "./api"
import { BestSetup } from "./best-setup"
import { planEditLines } from "./plan-words"
import { readingOf } from "./reading"
import { setupWords } from "./setup-words"
import { planOfSetup } from "./setups"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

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
const [SEVEN, FIVE, BOTH] = BEST_SETUPS
const [ALONE] = BEST_SETUPS.filter(({ forOldBots }) => forOldBots)
/** What a bot that can trade every setup is offered. */
const OFFERED = BEST_SETUPS.filter(({ forOldBots }) => !forOldBots)
if (!SEVEN || !FIVE || !BOTH || !ALONE || OFFERED.length !== 3)
  throw new Error("There are three setups, and one for old bots.")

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
  plan: planOf(SEVEN),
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

/** The setups as the Strategies page draws them for one bot. */
const drawn = (one: BotReading, tests: SetupTests | null = {}): string => {
  const words = setupWords(one, NOW, tests)
  return renderToStaticMarkup(
    <>
      {words?.description}
      <BestSetup
        side={one.side}
        words={words}
        scores={{}}
        onCommand={() => Promise.reject(new Error("Nobody pressed it."))}
      />
    </>
  )
}

/** What it reads out, with what stands behind the icons in its place. */
const card = (one: BotReading, tests: SetupTests | null = {}): string =>
  drawn(one, tests)
    .replace(/<[^>]*>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim()

const keyOf = (setup: StrategySetup, status = STATUS): string =>
  planOfSetup(setup, status)?.key ?? ""
/** A nightly test of 61 days, from one midnight in UTC to another. The amounts are made up. */
const scored = (
  profit: number,
  safety: number,
  middle = 200
): Extract<SetupTest, { days: number }> => ({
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
      middle: middle * DOLLAR,
      high: 2 * middle * DOLLAR,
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
/** How many times a text stands on the card. */
const count = (text: string, part: string): number =>
  text.split(part).length - 1
/** A test for each setup, in the order of the list. Null for one that no night has tested. */
const testsOf = (...each: (SetupTest | null)[]): SetupTests =>
  Object.fromEntries(
    OFFERED.flatMap((setup, at) => {
      const test = each[at]
      return test ? [[keyOf(setup), test]] : []
    })
  )

describe("our best setup", () => {
  it.each(OFFERED.map((setup) => [setup.name, setup] as const))(
    "marks %s once the bot is on with it, and offers the others",
    (name, setup) => {
      const on = reading({ plan: planOf(setup) })
      const words = setupWords(on, NOW, {})
      expect(
        words?.choices.map((choice) => [choice.name, choice.has !== null])
      ).toEqual(OFFERED.map((one) => [one.name, one.name === name]))
      const text = card(on)
      expect(text).toContain("The bot is on with this.")
      expect(count(text, "Start over with $100")).toBe(OFFERED.length - 1)
      // What the account is worth changes with every trade, and what was put in does not matter.
      const larger = {
        ...DEFAULT_MONEY,
        bankroll: 900_000_000,
        openedTs: OPENED,
      }
      expect(card(reading({ plan: planOf(setup), money: larger }))).toBe(text)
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
        ?.choices.filter((choice) => choice.has !== null)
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
    expect(count(card(one), "Start over with $100")).toBe(OFFERED.length)
  })

  it("stays the bot's own while the run before it makes room", () => {
    const before = { oldSizes: true, paperOpenedTs: OPENED - MINUTE }
    expect(card(reading({}, before))).toContain("The bot is on with this.")
  })

  it("is not offered on the demo exchange, and while nobody can read the commands", () => {
    const off = { enabled: false }
    expect(setupWords(reading({ ...off, mode: "demo" }), NOW, {})).toBeNull()
    expect(
      setupWords(reading(off, {}, { controlProblem: "unreachable" }), NOW, {})
    ).toBeNull()
  })

  it("says what it is and what the button does", () => {
    const text = card(reading({ enabled: false }))
    for (const part of [
      "The strategies that did best in our tests",
      ...OFFERED.flatMap(({ name, note }) => [name, note]),
      "Bitcoin, 100% of the stake: Learned odds 12: favorites with nightly numbers, bid just below the offer",
      "Bitcoin, 50% of the stake to start with: Favorites above 98¢ 2: once a window, bid just below the offer",
      "Bitcoin, 25% of the stake to start with: Learned odds 13: ",
      "Bitcoin (hourly levels, last 15 minutes), 25% of the stake to start with: Hourly levels above 98¢ 1: once an hour",
      "Ethereum, Solana, and XRP, 25% of the stake each to start with: Learned odds 12: ",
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
    const sent = setupWords(reading({ enabled: false }), NOW, {}, [
      ...OFFERED,
      only("learned-odds@12"),
    ])?.choices.map(({ command }) => command)
    const learned = "version:learned-odds@12"
    const bitcoin = [
      {
        id: "btc",
        strategy: learned,
        markets: [{ series: "KXBTC15M", share: 1 }],
      },
      {
        id: "btc2",
        strategy: "version:above-98@2",
        markets: [{ series: "KXBTC15M", share: 0.5, grows: true }],
      },
    ]
    const more = [
      {
        id: "btc3",
        strategy: "version:learned-odds@13",
        markets: [{ series: "KXBTC15M", share: 0.25, grows: true }],
      },
      {
        id: "btc4",
        strategy: "version:ladder-above-98@1",
        markets: [{ series: "KXBTCD", share: 0.25, grows: true }],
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
      { kind: "start_over", legs: [...bitcoin, ...more, ...others] },
      { kind: "start_over", legs: [...bitcoin, ...others] },
      { kind: "start_over", legs: bitcoin },
      { kind: "start_over", strategy: learned },
    ])
  })

  it("says which coins wait for their first nightly numbers", () => {
    const waitsWith = (
      nights?: Record<string, number | null>,
      setups: StrategySetup[] = [...OFFERED, only("learned-odds@12")]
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
    expect(waitsWith()).toEqual([all, all, all, all])
    const on = (coins: string) =>
      `On ${coins} it buys nothing until the first nightly numbers are there, and begins by itself then.`
    const bitcoin = { KXBTC15M: NOW - 60 * MINUTE }
    // The hourly rule needs the night of Bitcoin alone, and a bot on the 15-minute contracts has it.
    expect(waitsWith(bitcoin)).toEqual([
      on("Ethereum, Solana, and XRP"),
      on("Ethereum, Solana, and XRP"),
      null,
      null,
    ])
    const coins = { ...bitcoin, KXETH15M: NOW, KXSOL15M: NOW, KXXRP15M: null }
    expect(waitsWith(coins)).toEqual([on("XRP"), on("XRP"), null, null])
    // The rules on the 15-minute contracts need the trust in their odds too, of which the hourly levels say nothing.
    expect(waitsWith({ KXBTC15M: null, KXBTCD: NOW })).toEqual([
      on("Bitcoin, Ethereum, Solana, and XRP"),
      all,
      all,
      all,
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
      'A newer version of the bot trades "Four coins, seven strategies", "Four coins, five strategies", "Bitcoin, both rules", and "Learned odds 12: favorites with nightly numbers, bid just below the offer". Press "Move both bots" on the Bot page first, and start over after that.'
    )
    // An engine that is new enough for each rule, in a bot that trades one at a time.
    const single = setupWords(reading(off, { sets: undefined }), NOW, {})
    expect(single?.choices.map(({ name }) => name)).toEqual([ALONE.name])
    expect(single?.newer).toContain(
      '"Four coins, seven strategies", "Four coins, five strategies", and "Bitcoin, both'
    )
    const none = [only("above-98@1")]
    expect(setupWords(reading(off, BEFORE), NOW, {}, none)).toBeNull()
  })

  it("offers a bot that is one step behind the older versions, and names each better one once", () => {
    // The first engine with nightly numbers and sets, before the bid below the offer and the hourly levels.
    const words = setupWords(
      reading({ enabled: false }, { engine: 5 }, { release: READY }),
      NOW,
      {}
    )
    expect(words?.choices.map(({ name }) => name)).toEqual(
      [FIVE, BOTH].map(({ name }) => name)
    )
    expect(words?.choices[0]?.strategies.join()).toContain("Learned odds 10: ")
    expect(words?.newer).toBe(
      'A newer version of the bot trades "Four coins, seven strategies", "Learned odds 12: favorites with nightly numbers, bid just below the offer", and "Favorites above 98¢ 2: once a window, bid just below the offer". Press "Move both bots" on the Bot page first, and start over after that.'
    )
  })

  it("offers the one for old bots to nobody else", () => {
    const names = (status: Partial<BotStatusDetails>) =>
      setupWords(reading({ enabled: false }, status), NOW, {})?.choices.map(
        ({ name }) => name
      )
    expect(names({})).not.toContain(ALONE.name)
    expect(names(BEFORE)).toEqual([ALONE.name])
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
      'A newer version of the bot buys parts of a contract and follows what its own trades make. Press "Move both bots" on the Bot page first, and start over after that.'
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
    ).toContain(
      'Press "Move both bots" on the Bot page first, and start over after that.'
    )
  })

  it("trades the best version of the favorites alone, on the engine of today", () => {
    expect(planOf(ALONE)).toEqual(
      planFor(findVersion(BEST_VERSIONS[0] ?? "")?.rule ?? EVERY_MINUTE)
    )
  })
})

describe("our best setup with real money", () => {
  /** Another size and another limit than those of a first start. */
  const OWN: Pick<BotControl, "money" | "limits"> = {
    money: { ...REAL_MONEY, sizing: { kind: "contracts", contracts: 10 } },
    limits: { ...REAL_LIMITS, maxDailyLoss: 60 * DOLLAR },
  }
  /** The bot with real money. It is on with another strategy. */
  const real = (
    control: Partial<BotControl> = {},
    status: Partial<BotStatusDetails> | null = {},
    parts: Partial<BotReading> = {}
  ): BotReading =>
    reading(
      {
        mode: "live",
        plan: planFor(EVERY_MINUTE),
        money: REAL_MONEY,
        limits: REAL_LIMITS,
        ...control,
      },
      status,
      { side: "real", ...parts }
    )
  const OFF = { enabled: false }

  it("offers the same setups with the same scores in the same order as on paper", () => {
    const shown = (one: BotReading, tests: SetupTests) =>
      setupWords(one, NOW, tests)?.choices.map(
        ({ name, note, strategies, scores, scoresLine }) => ({
          ...{ name, note, strategies, scores, scoresLine },
        })
      )
    for (const tests of [
      testsOf(scored(20, 90), scored(60, 10), scored(40, 50)),
      testsOf(scored(20, 90), TOO_SHORT, null),
    ]) {
      const onPaper = shown(reading(OFF), tests)
      expect(onPaper).toHaveLength(OFFERED.length)
      expect(shown(real(), tests)).toEqual(onPaper)
      expect(shown(real(OFF), tests)).toEqual(onPaper)
    }
  })

  it("gives each one a button that says whose money it is", () => {
    const markup = drawn(
      real(OFF),
      testsOf(...[scored(20, 90), scored(60, 10), scored(40, 50)])
    )
    const buttons = [
      ...markup.matchAll(/<button[^>]*aria-label="([^"]*)"[^>]*>([^<]*)</g),
    ].map(([, label, text]) => [label, text])
    expect(buttons).toEqual(
      [FIVE, BOTH, SEVEN].map(({ name }) => [
        `Trade this setup with real money: ${name}`,
        "Trade this setup",
      ])
    )
  })

  it("says in the editor's words what the button does, and that a start is the owner's", () => {
    const off = card(real(OFF))
    expect(drawn(real(OFF))).toContain('data-explain="What the button does"')
    for (const part of [
      "The setup takes the place of every strategy that the bot has now.",
      "The bot trades the setup with the trading settings of the Bot page, which stay as they are.",
      ...planEditLines(real(OFF)).slice(0, -1),
      "It begins when you start the bot.",
    ])
      expect(off).toContain(part)
    // Said once, and nothing of what only the paper bot does.
    expect(off).not.toContain("The next start trades them.")
    expect(off).not.toContain("paper account")
    expect(off).not.toContain("Start over")
    const on = card(real())
    expect(on).toContain("The bot changes over within seconds.")
    expect(on).not.toContain("It begins when you start the bot.")
  })

  it("does not say of a bot that is off that a strategy begins by itself", () => {
    const waits = (one: BotReading) =>
      setupWords(one, NOW, {})?.choices.map((choice) => choice.waits)
    const first = "It buys nothing until the first nightly numbers are there"
    const each = (words: string) => OFFERED.map(() => words)
    const begins = each(`${first}, and begins by itself then.`)
    expect(waits(real(OFF))).toEqual(each(`${first}.`))
    expect(waits(real())).toEqual(begins)
    // On paper the button is the start.
    expect(waits(reading(OFF))).toEqual(begins)
  })

  it("names the settings of the tests where the owner's are others", () => {
    const words =
      'The K scores come from tests with the settings "No limits": half of the Kelly stake, no smallest and no largest trade, and no loss limit.'
    expect(card(real(OFF))).not.toContain(words)
    expect(card(real({ ...OFF, ...OWN }))).toContain(words)
    // Those of a first start, of the tests, and of the preset are the same.
    const { sizing, minTrade, maxTrade } = DEFAULT_ACCOUNT.money
    expect(DEFAULT_MONEY).toMatchObject({ sizing, minTrade, maxTrade })
    expect(
      moneyPreset("no_limits", 0, REAL_LIMITS, "shares").money
    ).toMatchObject({ sizing, minTrade, maxTrade })
  })

  it("does not speak of settings while the commands have none", () => {
    const text = card(real({ money: null }))
    expect(text).not.toContain("with the trading settings of the Bot page")
    expect(text).toContain("the size that is written in the rule")
  })

  it.each(OFFERED.map((setup) => [setup.name, setup] as const))(
    "marks %s once the bot has it, on or off, with any settings",
    (name, setup) => {
      const plan = planOf(setup)
      for (const [control, words] of [
        [{}, "The bot is on with this."],
        [OFF, "The next start trades this."],
        [{ armedUntil: NOW - 1 }, "The next start trades this."],
      ] as const) {
        const one = real({ ...OWN, ...control, plan })
        expect(
          setupWords(one, NOW, {})?.choices.map((choice) => [
            choice.name,
            choice.has,
          ])
        ).toEqual(
          OFFERED.map((each) => [each.name, each.name === name ? words : null])
        )
        const text = card(one)
        expect(text).toContain(words)
        expect(count(text, "Trade this setup")).toBe(OFFERED.length - 1)
      }
    }
  )

  it("is offered where nothing was chosen yet, and where the commands were damaged", () => {
    const none = { ...OFF, plan: null }
    for (const one of [
      real(none, null, { controlProblem: "missing" }),
      real(none, {}, { controlProblem: "damaged", lost: ["plan"] }),
    ]) {
      expect(count(card(one), "Trade this setup")).toBe(OFFERED.length)
      // There is nothing that it could take the place of.
      expect(card(one)).not.toContain("takes the place")
    }
  })

  it("is not there on another exchange, and while nobody can read the commands", () => {
    const none = /^No setup for this bot now/
    expect(card(real({ mode: "demo" }))).toMatch(none)
    expect(card(real({}, {}, { controlProblem: "unreachable" }))).toMatch(none)
  })

  it("asks to move an older bot first, in the words of the card on paper", () => {
    const words = (one: BotReading) => setupWords(one, NOW, {})
    const newer = (one: BotReading) => words(one)?.newer
    const old = [BEFORE, { release: READY }] as const
    expect(words(real(OFF, ...old))?.choices).toMatchObject([
      {
        name: ALONE.name,
        command: { kind: "assign", strategy: "version:learned-odds@5" },
      },
    ])
    expect(newer(real(OFF, ...old))).toBe(
      newer(reading(OFF, ...old))?.replace(
        "and start over after that.",
        "and trade it after that."
      )
    )
    expect(newer(real(OFF, ...old))).toContain(
      'Press "Move both bots" on the Bot page first'
    )
    // A bot that cannot read its settings has no button, as on paper.
    const text = card(real(OFF, { money: undefined }))
    expect(text).toContain(
      "The bot on your server is too old for this setup. Update the bot on its server first."
    )
    expect(text).not.toContain("Trade this setup")
  })
})

describe("the K scores of our setups", () => {
  const OFF = reading({ enabled: false })
  const namesOf = (tests: SetupTests | null): string[] | undefined =>
    setupWords(OFF, NOW, tests)?.choices.map(({ name }) => name)
  const LIST = OFFERED.map(({ name }) => name)

  it("stand on each one, with how many days they come from", () => {
    const text = card(
      OFF,
      testsOf(scored(40, 70), scored(30, 80), scored(20, 60))
    )
    for (const part of [
      "K Profit Score: 40 out of 100",
      "K Safety Score: 70 out of 100",
      "K Profit Score: 30 out of 100",
      "K Safety Score: 80 out of 100",
      "K Profit Score: 20 out of 100",
      "K Safety Score: 60 out of 100",
      "$100 became $200 in 90 days.",
      // The days of New York, where the first one begins on the evening before.
      "These scores come from 61 days of prices, Oct 28 to Dec 28.",
    ])
      expect(text).toContain(part)
    expect(count(text, "These scores come from")).toBe(OFFERED.length)
    expect(text).not.toContain("K scores:")
  })

  it("say which strategies are in the test only from a later day on", () => {
    const DAY = 24 * 60 * MINUTE
    const test = scored(40, 70)
    const lineWith = (setup: StrategySetup, ...joined: (number | null)[]) => {
      const tests = { [keyOf(setup)]: { ...test, joined } }
      return setupWords(OFF, NOW, tests, [setup])?.choices[0]?.scoresLine
    }
    const days = "These scores come from 61 days of prices, Oct 28 to Dec 28."
    expect(lineWith(FIVE)).toBe(days)
    expect(lineWith(FIVE, null, null, null, null, null)).toBe(days)
    // A test by day of New York, where the data begins on the evening before.
    const [first, later] = [test.from + 10 * DAY, test.from + 20 * DAY]
    expect(lineWith(FIVE, null, null, null, null, first)).toBe(
      `${days} XRP is in the test only from Nov 7 on. Its data begins there.`
    )
    expect(lineWith(FIVE, null, null, first, later, first)).toBe(
      `${days} Ethereum and XRP are in the test only from Nov 7 on and Solana only from Nov 17 on. Their data begins there.`
    )
    // The strategies stand in the order of the setup, and the hourly levels are not the 15-minute contracts.
    expect(lineWith(SEVEN, null, null, null, later)).toBe(
      `${days} Bitcoin (hourly levels, last 15 minutes) is in the test only from Nov 17 on. Its data begins there.`
    )
  })

  it.each<[string, SetupTests, string[]]>([
    [
      "the highest K Profit Score first",
      testsOf(scored(20, 90), scored(60, 10), scored(40, 50)),
      [FIVE.name, BOTH.name, SEVEN.name],
    ],
    [
      "the one that made more first where both have the highest score there is",
      testsOf(
        scored(100, 40, 20_000),
        scored(100, 30, 90_000),
        scored(100, 60, 10_000)
      ),
      [FIVE.name, SEVEN.name, BOTH.name],
    ],
    [
      "the safer one first where they make the same",
      testsOf(scored(50, 40), scored(50, 60), scored(50, 50)),
      [FIVE.name, BOTH.name, SEVEN.name],
    ],
    [
      "the list as it is where both scores are the same",
      testsOf(scored(50, 50), scored(50, 50), scored(50, 50)),
      LIST,
    ],
  ])("put %s", (_name, tests, names) => {
    expect(namesOf(tests)).toEqual(names)
    const text = card(OFF, tests)
    expect(text).toContain(
      "The strategies that did best in our tests, the highest K Profit Score first"
    )
    // They decide nothing else: every setup keeps its button.
    expect(count(text, "Start over with $100")).toBe(OFFERED.length)
    // The setup that is on stands by its score among the others too.
    const on = reading({ plan: planOf(FIVE) })
    expect(setupWords(on, NOW, tests)?.choices.map(({ name }) => name)).toEqual(
      names
    )
  })

  it("give the first one the main button", () => {
    const markup = drawn(
      OFF,
      testsOf(...[scored(20, 90), scored(60, 10), scored(40, 50)])
    )
    const buttons = [...markup.matchAll(/<button[^>]*>/g)].flatMap(([tag]) => {
      const [, name] =
        /aria-label="Start over with \$100 on ([^"]*)"/.exec(tag) ?? []
      // The colour of the main button. The other buttons open a row.
      return name === undefined ? [] : [[name, / bg-primary /.test(tag)]]
    })
    expect(buttons).toEqual([
      [FIVE.name, true],
      [BOTH.name, false],
      [SEVEN.name, false],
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
      const tests = testsOf(...[scored(20, 90), scored(60, 10), test])
      expect(namesOf(tests)).toEqual(LIST)
      const text = card(OFF, tests)
      expect(text).toContain(words)
      expect(text).toContain(
        "The strategies that did best in our tests, with all of their settings"
      )
      // The others show theirs.
      expect(text).toContain("K Profit Score: 60 out of 100")
      expect(count(text, "Start over with $100")).toBe(OFFERED.length)
    }
  )

  it("say so when they could not be read, which is not the same as no test", () => {
    const text = card(OFF, null)
    expect(namesOf(null)).toEqual(LIST)
    expect(text).toContain(
      "K scores: they could not be read. Load this page again to see them."
    )
    expect(text).not.toContain("not tested yet")
  })

  it("are those of the strategies that this very bot would trade", () => {
    const older = reading({ enabled: false }, BEFORE)
    // The newest version was tested. This bot trades an older one, of which that says nothing.
    const newest = testsOf(...OFFERED.map(() => scored(50, 50)))
    expect(card(older, newest)).toContain("K scores: not tested yet.")
    const own = {
      ...newest,
      [keyOf(ALONE, { ...STATUS, ...BEFORE })]: scored(33, 44),
    }
    const text = card(older, own)
    expect(text).toContain("K Profit Score: 33 out of 100")
    // One setup alone is in no order.
    expect(text).toContain("with all of their settings")
  })
})
