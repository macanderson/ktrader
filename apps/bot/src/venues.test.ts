import type { LiveCheck } from "@ktrader/core/go-live/checks"
import { openAccount } from "@ktrader/core/risk/account"
import { describe, expect, it } from "vitest"

import { openLive, venueOpener } from "./venues"

const NOT_CONNECTED =
  "This version of the bot does not trade with real money. It trades on paper and on the demo exchange."

const check = (ok: boolean, reason: string): LiveCheck => ({
  id: "allowed",
  ok,
  reason,
})

describe("real money", () => {
  it("is refused unless every go-live check has passed", () => {
    expect(() =>
      openLive([check(true, "Fine."), check(false, "The books differ.")])
    ).toThrow(
      "Real money needs every go-live check to pass. The books differ."
    )
    expect(() => openLive([])).toThrow("None was made.")
  })

  it("is refused in this version with every check passed", () => {
    expect(() => openLive([check(true, "Fine.")])).toThrow(NOT_CONNECTED)
  })

  it("cannot be opened around the checks", () => {
    const options = {
      switches: { allowLive: true, allowDemo: false },
      holder: "a",
      demoKey: null,
    }
    const account = openAccount(0)
    expect(() => venueOpener(options)("live", account, 0)).toThrow(
      NOT_CONNECTED
    )
    const failing = venueOpener({
      ...options,
      liveChecks: () => [check(false, "The rehearsal is missing.")],
    })
    expect(() => failing("live", account, 0)).toThrow(
      "The rehearsal is missing."
    )
  })
})
