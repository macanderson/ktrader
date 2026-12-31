import type { BotStatusDetails } from "@ktrader/core"
import { DOLLAR } from "@ktrader/core"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { CashElsewhere } from "./cash-elsewhere"
import { MOVE_CASH_URL } from "./words"

const shown = (status: Partial<BotStatusDetails>): string =>
  renderToStaticMarkup(<CashElsewhere status={status} />)

const THERE = { cashElsewhere: 25 * DOLLAR }

describe("the cash in other parts of the Kalshi account", () => {
  it("is named with the way to move it by hand, for a bot that leaves it there", () => {
    const cashStuck = "Moving it is switched off in the trading settings."
    for (const status of [
      THERE,
      { ...THERE, movesCash: false },
      { ...THERE, movesCash: true, cashStuck },
    ]) {
      const page = shown(status)
      expect(page).toContain("$25.00 of your balance")
      expect(page).toContain(`href="${MOVE_CASH_URL}"`)
    }
    expect(shown({ ...THERE, movesCash: true, cashStuck })).toContain(cashStuck)
  })

  it("asks nothing of a person while the bot is moving it", () => {
    const page = shown({ ...THERE, movesCash: true })
    expect(page).toContain("The bot is getting $25.00 of your balance ready")
    expect(page).not.toContain("href")
  })

  it("is not mentioned while there is none", () => {
    expect(shown({ movesCash: true })).toBe("")
  })
})
