/** The balance as the bar and the Bot page say it: the whole predictions account. */
import type { BotStatusDetails } from "@ktrader/core"
import { DOLLAR } from "@ktrader/core"
import { defaultPlan } from "@ktrader/core/bot"
import { REAL_LIMITS, REAL_MONEY } from "@ktrader/core/money"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Status } from "@/components/bot/status"

import { totalOf } from "./accounts"
import { readingOf } from "./reading"

const NOW = Date.UTC(2026, 11, 31)
const HERE = 304_342_900
const ELSEWHERE = 194_427_300
const USED = { subaccount: 0, cash: HERE, cashElsewhere: ELSEWHERE }

const reading = (more: Partial<BotStatusDetails> = {}) =>
  readingOf({
    ...{ side: "real", sample: null, now: NOW, storage: "blob", commit: null },
    control: {
      ...{ updatedTs: 0, revision: 1, enabled: false, mode: "live" },
      ...{ plan: defaultPlan(), limits: REAL_LIMITS, money: REAL_MONEY },
      ...{ armedTs: 0, armedUntil: 0, flattenOnStop: false, clearedOrders: [] },
    },
    ...{ controlProblem: null, statusUnreachable: false, release: null },
    status: {
      ...{ runId: null, heartbeatTs: NOW, revision: 1, mode: "live" },
      ...{ state: "off", stopReason: null, note: "The bot is switched off." },
      ...{ limits: REAL_LIMITS, cash: HERE, worth: HERE, atRisk: 0 },
      ...{ pnlToday: 0, pnlTotal: 0, feesTotal: 0, drawdown: 0 },
      ...{ openOrders: [], positions: [], armedUntil: 0, rule: null },
      shift: {
        ...{ holder: "a", startedTs: NOW, endsTs: null },
        leaseUntil: NOW + 87_000,
      },
      signals: { seq: 0, hash: "0".repeat(64) },
      ...{ problem: null, money: null, openEnds: true },
      ...{ cashElsewhere: ELSEWHERE, positionsCheckedTs: NOW },
      accounts: { used: 0, usable: [USED], isBound: false },
      ...more,
    },
  })

const page = (more: Partial<BotStatusDetails> = {}): string =>
  renderToStaticMarkup(
    <Status
      reading={reading(more)}
      now={NOW}
      onCommand={() => Promise.resolve({ ok: true, text: "" })}
    />
  )

describe("the balance with real money", () => {
  it("is all predictions cash, wherever Kalshi keeps it", () => {
    expect(totalOf(reading()).total).toBe(498_770_200)
    const shown = page()
    expect(shown).toContain("$498.77")
    expect(shown).toContain("$498.77 in cash")
    expect(shown).not.toContain("$304.34")
    expect(shown).not.toContain("crypto")
  })

  it("is not a number before Kalshi has told all of it", () => {
    const early: Partial<BotStatusDetails> = {
      cashElsewhere: undefined,
      accounts: { used: 0, usable: null, isBound: false },
    }
    expect(totalOf(reading(early)).total).toBeNull()
    expect(page(early)).toContain("Not known yet")
    expect(page(early)).not.toContain("$304.34")
  })

  it("stands beside the share of a bot that has a part of it", () => {
    const capital = { all: 600 * DOLLAR, of: 1, whole: 2 }
    expect(totalOf(reading({ capital })).total).toBe(794_427_300)
    const shown = page({ capital })
    expect(shown).toContain("Its share")
    expect(shown).toContain("Of $794.43 at Kalshi")
  })
})
