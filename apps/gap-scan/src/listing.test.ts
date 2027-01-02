import { expect, it } from "vitest"

import { marketFrom } from "./listing"
import { linesFrom } from "./rules/lines"
import { event } from "./testing"

const SENTENCE = (strike: string): string =>
  `If there is a 60 second average of CF Benchmarks' Dogecoin Real-Time Index (DOGEUSD_RTI) before 5 PM EST is ${strike} at 5 PM EST on Jan 8, 2027, then the market resolves to Yes.`

const row = (at: string, floor = at) => ({
  ticker: `KXDOGED-27JAN0817-T${at}`,
  rules_primary: SENTENCE(`above ${at}`),
  strike_type: "custom",
  custom_strike: {
    strike_type: "greater",
    floor_strike: floor,
    cap_strike: "",
    round_digits: "7",
  },
  open_time: "2027-01-01T22:00:00Z",
  close_time: "2027-01-08T22:00:00Z",
})

const linesOf = (rows: readonly unknown[]) =>
  linesFrom([
    event(
      "KXDOGED-27JAN0817",
      "DOGE",
      rows.flatMap((one) => marketFrom(one) ?? [])
    ),
  ])

it("reads the strike of Dogecoin from the field of its own", () => {
  const { lines } = linesOf([row("0.1549999"), row("0.1599999")])
  expect(lines).toHaveLength(1)
  expect(lines[0]?.line.rules).toMatchObject({
    family: "doge-average",
    inside: { certainty: "sure" },
  })
})

it("leaves out a contract whose words and field differ by a tenth of a cent", () => {
  const { lines, leftOut } = linesOf([
    row("0.1549999"),
    row("0.1599999", "0.1589999"),
  ])
  expect(lines).toEqual([])
  expect(leftOut).toEqual({ unread: 1, alone: 1 })
})
