import { expect, it } from "vitest"

import { inWords } from "./words"

it("reads the unit of a number from the name of its field", () => {
  expect(
    inWords({
      profitDollars: -1234.5,
      feesDollars: 0.000031,
      winPercent: 68.4,
      priceCents: 41,
      largestFall: { dollars: 66.4, fromTime: "2026-12-28T13:30:00.000Z" },
      trades: 12_000,
      isOn: true,
      stopped: null,
      left: undefined,
    })
  ).toBe(
    `Profit: -$1,234.50
Fees: $0.000031
Win: 68.4%
Price: 41¢
Largest fall:
  Dollars: $66.40
  From time: 2026-12-28 13:30 UTC
Trades: 12,000
Is on: yes
Stopped: none`
  )
})

it("knows the growth of a day, alone and behind another word", () => {
  expect(inWords({ percentADay: 0.5, expectedPercentADay: 2 })).toBe(
    "Percent a day: 0.5% a day\nExpected: 2% a day"
  )
})

it("sets a list of like entries as a table", () => {
  expect(
    inWords({
      byDay: [
        { day: "2026-12-28", trades: 20, profitDollars: -4 },
        { day: "2026-12-27", trades: 5, profitDollars: 56, note: "Half a day" },
      ],
    })
  ).toBe(
    `By day:
  Day         Trades  Profit  Note
  2026-12-28      20  -$4.00  none
  2026-12-27       5  $56.00  Half a day`
  )
})

it("sets entries one below the other when they hold more, or are too wide", () => {
  expect(
    inWords([
      { name: "a", markets: ["KXBTC15M", "KXETH15M"] },
      { name: "b", markets: [] },
    ])
  ).toBe(
    `- Name: a
  Markets:
    - KXBTC15M
    - KXETH15M
- Name: b
  Markets: none`
  )
  const long = "word ".repeat(30).trim()
  expect(inWords([{ text: long }, { text: long }])).toBe(
    `- Text: ${long}\n- Text: ${long}`
  )
})

it("says a single value, nothing at all, and a name that is no word", () => {
  expect(inWords("Started the bot.")).toBe("Started the bot.")
  expect([inWords(null), inWords({}), inWords([])]).toEqual([
    "none",
    "none",
    "none",
  ])
  expect(inWords({ KXBTC15M: 2 })).toBe("KXBTC15M: 2")
})

it("lets no text from elsewhere steer the terminal", () => {
  expect(
    inWords({ title: "Up\u001b[2J\nand\u202e down", "\u001b[1mx": "y" })
  ).toBe("Title: Up [2J and  down\n[1mx: y")
})
