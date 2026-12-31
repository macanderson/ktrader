import { addBot, putAway } from "@ktrader/core/bots/list"
import type {
  BooksDay,
  DifferenceKind,
} from "@ktrader/core/records/books-check"
import { changeBotList, memoryStore } from "@ktrader/db"
import { saveBooksCheck } from "@ktrader/db/books-check"
import { describe, expect, it } from "vitest"

import { booksNews, readBooksFound } from "./books-news"
import type { BooksFound } from "./books-news"

const DAY = 24 * 60 * 60_000
const TODAY = "2027-01-05"
/** 3:18 AM in New York on the day after it: the first run that compares it. */
const AFTER = Date.UTC(2027, 0, 6, 8, 18)

describe("what the owner hears", () => {
  const found = (
    { real = [], paper = [] }: Partial<Record<"real" | "paper", BooksDay[]>>,
    cash: BooksFound["cash"] = []
  ): BooksFound => ({ days: { real, paper }, cash })
  const bad = (
    day: string,
    comparedTs = AFTER,
    kind: DifferenceKind = "fee"
  ): BooksDay => ({
    ...{ day, comparedTs, orders: 1, markets: 0, runs: 0, unfollowed: 0 },
    ...{ waiting: 0, totals: null, more: 0 },
    differences: [
      { kind, ticker: "M", orderId: "o", booked: 0, kalshi: 12_345_678 },
    ],
  })
  const cash = { ts: AFTER, booked: 0, kalshi: 12_345_678 }

  const old = { id: "real", name: "Real money" }
  const eth = { id: "b00001", name: "Ether" }

  it("is one thing for each day and each bot's cash, by a name that stays, and no amount", () => {
    const offSince = AFTER - DAY
    const part = { of: 4_000, whole: 10_000 }
    const news = booksNews(
      found(
        {
          real: [bad("2027-01-04"), bad(TODAY)],
          paper: [bad(TODAY, AFTER, "profit")],
        },
        [
          { bot: old, check: { ...cash, offSince } },
          { bot: eth, check: { ...cash, part } },
        ]
      ),
      AFTER
    )
    expect(news.map(({ id }) => id)).toEqual([
      "books-real-2027-01-04",
      `books-real-${TODAY}`,
      `books-paper-${TODAY}`,
      `books-real-cash-${offSince}`,
      `books-b00001-cash-${AFTER}`,
    ])
    expect(news[1]?.title).toBe(
      "the books with real money differ from Kalshi's"
    )
    expect(news[1]?.text).toContain(`with real money on ${TODAY}`)
    expect(news[1]?.text).toContain("the fees")
    expect(news[2]?.text).toContain("the profit that a bot booked")
    expect(news[3]?.title).toContain("the cash of the bot with real money")
    expect(news[3]?.text).toContain("than that of the account at Kalshi")
    expect(news[4]?.title).toContain('the cash of the bot "Ether"')
    expect(news[4]?.text).toContain("its part of the account at Kalshi")
    expect(JSON.stringify(news)).not.toMatch(/12\.34|12345/)
    // The server writes the id into a file name.
    for (const { id } of news) expect(id).toMatch(/^[\w.-]+$/)
  })

  it("is nothing while both sides agree, and once nobody has looked for days", () => {
    const good = found({ real: [{ ...bad(TODAY), differences: [] }] }, [
      { bot: old, check: { ts: AFTER, booked: 9_999, kalshi: 0 } },
    ])
    expect(booksNews(good, AFTER)).toEqual([])
    const both = found({ paper: [bad(TODAY)] }, [{ bot: old, check: cash }])
    const later = (days: number) => booksNews(both, AFTER + days * DAY)
    expect(later(3)).toHaveLength(2)
    expect(later(5)).toEqual([])
  })

  it("is also a day that was compared for the first time long after it ended", () => {
    const late = found({ real: [bad("2026-12-30", AFTER)] })
    expect(booksNews(late, AFTER)).toHaveLength(1)
  })

  it("is read for every bot with real money, also for one that was put away since", async () => {
    const viewer = { userId: "owner", role: "owner" } as const
    const store = memoryStore()
    const real = { ...viewer, side: "real" } as const
    expect(await readBooksFound(store, viewer)).toEqual(found({}))
    await saveBooksCheck(store, viewer, { days: [bad(TODAY)] })
    await saveBooksCheck(store, real, { days: [bad("2027-01-04")] })
    await saveBooksCheck(store, { ...real, botId: eth.id }, { cash })
    // Nobody has heard of that bot, so nothing says that these are its books.
    expect(await readBooksFound(store, viewer)).toEqual(
      found({ real: [bad("2027-01-04")], paper: [bad(TODAY)] })
    )
    await changeBotList(store, viewer, (bots) =>
      putAway(
        addBot(bots, {
          ...{ ...eth, side: "real", series: "KXETH15M", share: 4_000 },
          ...{ version: null, createdTs: AFTER - DAY },
        }),
        eth.id,
        AFTER
      )
    )
    expect((await readBooksFound(store, viewer)).cash).toMatchObject([
      { bot: eth, check: cash },
    ])
  })
})
