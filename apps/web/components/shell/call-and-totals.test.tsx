import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import type { AccountTotal } from "@/app/bot/api"
import { fixedSource, type Live, LiveSourceContext } from "@/lib/live"

import { Elsewhere, RuleInBar, Total } from "./call-and-totals"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

const ACCOUNT: AccountTotal = { total: 412_380_000, ts: 0, isOld: false }

const wordsOf = (page: React.ReactNode): string =>
  renderToStaticMarkup(page).replaceAll(/<[^>]*>/g, "")

const totalOf = (account: AccountTotal | null) =>
  wordsOf(
    <Total
      {...{ side: "real", label: "Real", name: "Real-money account" }}
      {...{ account, isOld: false }}
    />
  )
const partOf = (account: AccountTotal) =>
  wordsOf(<Elsewhere name="Real-money account" account={account} />)

describe("an account in the bar", () => {
  it("is the total that the server said, whatever part of it lies elsewhere", () => {
    expect(totalOf(ACCOUNT)).toContain("$412.38")
    expect(totalOf({ ...ACCOUNT, elsewhere: 300_000_000 })).toContain("$412.38")
  })

  it("is not known yet without a total, also when a part of it is known", () => {
    for (const account of [
      null,
      { ...ACCOUNT, total: null },
      { ...ACCOUNT, total: null, elsewhere: 300_000_000 },
    ]) {
      const words = totalOf(account)
      expect(words).toContain("not known yet")
      expect(words).not.toContain("$")
    }
  })

  it("explains which part the bot cannot use yet, and only when there is one", () => {
    expect(partOf({ ...ACCOUNT, elsewhere: 300_000_000 })).toBe(
      "$412.38 in all. $300.00 of it is in another part of your predictions account, where the bot can’t use it yet."
    )
    for (const elsewhere of [undefined, 0, 9_999])
      expect(partOf({ ...ACCOUNT, elsewhere })).toBe("")
    expect(partOf({ ...ACCOUNT, total: null, elsewhere: 300_000_000 })).toBe("")
  })
})

it("says nothing about an open contract before it has heard of one", () => {
  for (const live of [
    { state: "connecting" },
    { state: "off", problem: "broken" },
  ] satisfies Live[])
    expect(
      wordsOf(
        <LiveSourceContext value={fixedSource(live)}>
          <RuleInBar signal={null} />
        </LiveSourceContext>
      )
    ).toBe("")
})
