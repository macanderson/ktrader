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
  bestFor,
  STRATEGY_VERSIONS,
  versionName,
} from "@ktrader/core/strategy/catalog"
import { ENGINE_VERSION, engineNeeded } from "@ktrader/core/strategy/version"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { BotReading } from "./api"
import { BestSetup, setupWords } from "./best-setup"
import { readingOf } from "./reading"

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
  paperOpenedTs: OPENED,
}

const best = bestFor(STATUS)
if (best === null) throw new Error("There is no best setup.")

/** The commands as the button leaves them. */
const RUNS: BotControl = {
  revision: OPENED,
  updatedTs: OPENED,
  enabled: true,
  mode: "paper",
  plan: planFor(best.version.rule),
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

/** What the card reads out. Empty when there is none. */
const card = (one: BotReading): string =>
  renderToStaticMarkup(
    <BestSetup
      reading={one}
      now={NOW}
      onCommand={() => Promise.reject(new Error("Nobody pressed it."))}
    />
  )
    .replace(/<[^>]*>/g, " ")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, " ")
    .trim()

describe("our best setup", () => {
  it("is not offered while the bot is on with exactly that", () => {
    expect(card(reading())).toBe("")
    // What the account is worth changes with every trade, and what was put in does not matter.
    const larger = { ...DEFAULT_MONEY, bankroll: 900_000_000, openedTs: OPENED }
    expect(setupWords(reading({ money: larger }), NOW)).toBeNull()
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
    expect(card(one)).toContain("Start over with $100 on this strategy")
  })

  it("does not come back while the run before it makes room", () => {
    const before = { oldSizes: true, paperOpenedTs: OPENED - MINUTE }
    expect(setupWords(reading({}, before), NOW)).toBeNull()
  })

  it("is not offered with real money, away from paper, and while nobody can read the commands", () => {
    const off = { enabled: false }
    expect(card(reading(off, {}, { side: "real" }))).toBe("")
    expect(setupWords(reading({ ...off, mode: "demo" }), NOW)).toBeNull()
    expect(
      setupWords(reading(off, {}, { controlProblem: "unreachable" }), NOW)
    ).toBeNull()
  })

  it("says what it is and what the button does", () => {
    const text = card(reading({ enabled: false }))
    for (const part of [
      "Our best setup",
      versionName(best.version),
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

  it("says of a strategy on nightly numbers that it waits for the first ones", () => {
    const linesOf = (id: string) =>
      setupWords(reading({ enabled: false }), NOW, bestFor(STATUS, [id]))?.lines
    const waits =
      "It buys nothing until the first nightly numbers are there, and begins by itself then."
    expect(linesOf("learned-odds@10")).toContain(waits)
    expect(linesOf("learned-odds@5")).not.toContain(waits)
  })

  it("asks to move an older bot first, and does not promise what that bot cannot do", () => {
    const old = { shares: undefined, engine: undefined }
    // The same strategy for both, so this is about the bot alone.
    const choice = bestFor({}, ["learned-odds@5"])
    const words = setupWords(
      reading({ enabled: false }, old, { release: READY }),
      NOW,
      choice
    )
    expect(words?.lines.join(" ")).not.toContain("The stake follows")
    expect(words?.newer).toBe(
      'A newer version of the bot buys parts of a contract and follows what its own trades make. Press "Move both bots" first, and start over after that.'
    )
    // The server has no newer version to move to yet.
    expect(
      setupWords(reading({ enabled: false }, old), NOW, choice)?.newer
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

  it("names a better strategy that only a newer bot can trade", () => {
    const newer = STRATEGY_VERSIONS.find(({ rule }) => engineNeeded(rule) > 1)
    if (newer === undefined) throw new Error("There is no such version.")
    const off = reading({ enabled: false }, {}, { release: READY })
    const choice = bestFor({ engine: 1 }, [newer.id, "learned-odds@5"])
    const words = setupWords(off, NOW, choice)
    expect(words?.version.id).toBe("learned-odds@5")
    expect(words?.newer).toContain(`trades "Learned odds ${newer.n}: `)
    expect(setupWords(off, NOW, null)).toBeNull()
  })
})
