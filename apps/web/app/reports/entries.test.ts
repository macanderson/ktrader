import { describe, expect, it } from "vitest"

import { entriesOfFile, type Entry, transfersOf } from "./entries"

const TODAY = "2027-01-02"
const entry = (more: Partial<Entry> = {}): Entry => ({
  ...{ day: "2026-12-31", kind: "interest", amount: "1.25", note: "December" },
  ...more,
})

describe("a line of the cash that somebody enters", () => {
  it("is a completed line on its New York day that says it was entered", () => {
    expect(transfersOf([entry()], TODAY)).toEqual({
      transfers: [
        {
          ...{ id: "entered:2026-12-31:interest:1250000:December" },
          ...{ kind: "interest", amount: 1_250_000, fee: 0, state: "done" },
          ...{ method: "December", source: "entered" },
          // Noon in New York.
          ts: Date.parse("2026-12-31T17:00:00Z"),
        },
      ],
    })
    // In summer the clocks of New York are an hour ahead.
    expect(transfersOf([entry({ day: "2026-07-01" })], TODAY)).toMatchObject({
      transfers: [{ ts: Date.parse("2026-07-01T16:00:00Z") }],
    })
  })

  it("knows which way a move goes", () => {
    const read = transfersOf(
      [entry({ kind: "move_out" }), entry({ kind: "move_in" })],
      TODAY
    )
    expect(read).toMatchObject({
      transfers: [
        { kind: "move", way: "out" },
        { kind: "move", way: "in" },
      ],
    })
  })

  it("is the same line when it comes again, and two equal lines of one file are two", () => {
    const ids = (entries: Entry[]): string[] => {
      const read = transfersOf(entries, TODAY)
      return "problem" in read ? [] : read.transfers.map(({ id }) => id)
    }
    expect(ids([entry()])).toEqual(ids([entry({ amount: "$1.250" })]))
    expect(new Set(ids([entry(), entry()])).size).toBe(2)
    expect(ids([entry(), entry()])).toEqual(ids([entry(), entry()]))
  })

  it.each([
    [{ day: "2026-02-31" }, /no day 2026-02-31/],
    [{ day: "2027-01-03" }, /has not begun/],
    [{ amount: "-3" }, /-3 is no amount/],
    [{ amount: "0" }, /0 is no amount/],
    [{ amount: "1e3" }, /is no amount/],
    [{ amount: "" }, /Nothing is no amount/],
  ])("is refused with %o", (more, problem) => {
    expect(transfersOf([entry(more)], TODAY)).toMatchObject({
      problem: expect.stringMatching(problem) as string,
    })
  })
})

describe("a file of such lines", () => {
  it("is read by the names of its columns, with quotes and commas", () => {
    expect(
      entriesOfFile(
        '\uFEFFKind,Amount,Day,Note\r\nInterest,"1,250.50",2026-12-31,"For ""December"", paid"\r\n\r\nmove in,3,2026-12-30,\r\n'
      )
    ).toEqual({
      entries: [
        {
          ...{ day: "2026-12-31", kind: "interest", amount: "1,250.50" },
          note: 'For "December", paid',
        },
        { day: "2026-12-30", kind: "move_in", amount: "3", note: "" },
      ],
    })
  })

  it("is refused as a whole with the line that is wrong", () => {
    expect(entriesOfFile("a,b\n1,2")).toHaveProperty("problem")
    expect(
      entriesOfFile("day,kind,amount\n2026-12-31,interest,1\n2026-12-31,gift,1")
    ).toEqual({
      problem: expect.stringMatching(/^Line 3: gift is no kind/) as string,
    })
    const read = entriesOfFile("day,kind,amount\n2026-12-31,interest,x")
    if ("problem" in read) throw new Error(read.problem)
    expect(transfersOf([entry(), ...read.entries], TODAY)).toMatchObject({
      problem: expect.stringMatching(/^Entry 2: x is no amount/) as string,
    })
  })
})
