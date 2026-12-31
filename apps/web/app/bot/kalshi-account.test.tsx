import {
  type BotAccounts,
  type BotControl,
  type BotStatus,
  type BotStatusDetails,
  defaultPlan,
} from "@ktrader/core"
import { REAL_LIMITS, REAL_MONEY } from "@ktrader/core/money"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import type { BotReading } from "./api"
import { accountPick } from "./kalshi-account"
import { PickAccount } from "./pick-account"
import { readingOf } from "./reading"

const NOW = Date.UTC(2026, 11, 28, 19, 22, 30)
const MAIN = { subaccount: 0, cash: 500_000_000, cashElsewhere: 0 }
const OTHER = { subaccount: 3, cash: 100_250_000, cashElsewhere: 0 }

const STATUS: BotStatus & BotStatusDetails = {
  runId: null,
  heartbeatTs: NOW - 3_000,
  revision: 1,
  mode: "live",
  state: "off",
  stopReason: null,
  note: "The bot is switched off.",
  limits: REAL_LIMITS,
  cash: MAIN.cash,
  atRisk: 0,
  pnlToday: 0,
  pnlTotal: 0,
  feesTotal: 0,
  drawdown: 0,
  openOrders: [],
  positions: [],
  armedUntil: 0,
  rule: null,
  shift: {
    holder: "a",
    startedTs: NOW - 60_000,
    endsTs: null,
    leaseUntil: NOW + 87_000,
  },
  signals: { seq: 0, hash: "0".repeat(64) },
  problem: null,
  money: null,
  openEnds: true,
}
const CONTROL: BotControl = {
  updatedTs: 0,
  revision: 1,
  enabled: false,
  mode: "live",
  plan: defaultPlan(),
  limits: REAL_LIMITS,
  money: REAL_MONEY,
  armedTs: 0,
  armedUntil: 0,
  flattenOnStop: false,
  clearedOrders: [],
}

/** The bot with real money, whose key can use the main account and subaccount 3. */
const reading = (
  accounts: Partial<BotAccounts> | null = {},
  control: Partial<BotControl> = {}
): BotReading =>
  readingOf({
    side: "real",
    sample: null,
    now: NOW,
    storage: "blob",
    commit: null,
    control: { ...CONTROL, ...control },
    controlProblem: null,
    status: {
      ...STATUS,
      ...(accounts && {
        accounts: {
          used: 0,
          usable: [MAIN, OTHER],
          isBound: false,
          ...accounts,
        },
      }),
    },
    statusUnreachable: false,
    release: null,
  })

const drawn = (shown: BotReading): string =>
  renderToStaticMarkup(
    <PickAccount
      reading={shown}
      onCommand={() => Promise.resolve({ ok: true, text: "" })}
    />
  )

describe("the choice of the account at Kalshi", () => {
  it("lists the accounts by number with their cash, and the one in use is chosen", () => {
    expect(accountPick(reading())).toEqual({
      choices: [
        { subaccount: 0, label: "Main account: $500.00 in cash" },
        { subaccount: 3, label: "Subaccount 3: $100.25 in cash" },
      ],
      chosen: 0,
      locked: null,
      note: "The next start trades with the cash of the account that you pick.",
    })
    const page = drawn(reading())
    expect(page).toContain(
      '<option value="0" selected="">Main account: $500.00 in cash</option>'
    )
    expect(page).toContain("Trade in this account")
  })

  it("counts all predictions cash of an account, and says what the bot can't use of it", () => {
    // Money that a person moved into the subaccount, and not yet to the exchange with the crypto markets.
    const empty = { subaccount: 3, cash: 0, cashElsewhere: 100_000_000 }
    // Less than a cent is not worth a word.
    const crumbs = { ...MAIN, cashElsewhere: 4_900 }
    const shown = reading({ usable: [crumbs, empty] })
    expect(accountPick(shown)).toMatchObject({
      choices: [
        { subaccount: 0, label: "Main account: $500.00 in cash" },
        { subaccount: 3, label: "Subaccount 3: $100.00 in cash" },
      ],
      note: "The next start trades with the cash of the account that you pick. The bot can't use $100.00 in subaccount 3 yet: Kalshi keeps it ready for other contracts.",
    })
  })

  it.each([
    { about: "with only one account", shown: reading({ usable: [MAIN] }) },
    { about: "before Kalshi has listed any", shown: reading({ usable: null }) },
    { about: "for an older bot", shown: reading(null) },
  ])("is not there $about", ({ shown }) => {
    expect(accountPick(shown)).toBeNull()
    expect(drawn(shown)).toBe("")
  })

  it("is there when the key can use one account only, and it is not the one in use", () => {
    expect(accountPick(reading({ usable: [OTHER] }))).toMatchObject({
      choices: [
        { subaccount: 0, label: "Main account: your key can't use it" },
        { subaccount: 3 },
      ],
      locked: null,
    })
  })

  it("is locked while the bot has something open, and says so", () => {
    const shown = reading({ isBound: true })
    expect(accountPick(shown)?.locked).toBe(
      "The bot still has orders, or contracts without a result, in the main account. You can pick another account once they have ended."
    )
    const page = drawn(shown)
    // In sight, and not behind the icon of a hint.
    expect(page).toMatch(
      /<p [^>]*>[^<]*You can pick another account once they have ended\.<\/p>/
    )
    expect(page).not.toContain('sr-only">The bot still has')
    expect(page).toMatch(/<select[^>]* disabled=""/)
    expect(page).not.toContain("Trade in this account")
  })

  it("shows a choice that the bot has not followed yet, and lets it be taken back", () => {
    expect(
      accountPick(reading({ isBound: true }, { subaccount: 3 }))
    ).toMatchObject({
      chosen: 3,
      locked: null,
      note: "The bot goes to subaccount 3 as soon as nothing of its own is open in the main account.",
    })
  })

  it("says what a change does to a bot that is on", () => {
    const on = { enabled: true, armedTs: NOW - 60_000, armedUntil: null }
    expect(accountPick(reading({}, on))?.note).toMatch(/ends its run/)
  })
})
