import { describe, expect, it } from "vitest"

import { horizonOf } from "./families"
import { Following, LEAD, listedFrom, TAIL, UNLISTED_FOR } from "./following"
import type { Listed } from "./following"
import { MINUTE, SECOND } from "./format"

const T = Date.parse("2027-01-05T17:00:00Z")
const QUARTER = 15 * MINUTE
const HOUR = 60 * MINUTE

const market = (ticker: string, openTs: number, closeTs: number): Listed => ({
  ticker,
  openTs,
  closeTs,
  ended: false,
})
const tickers = (following: Following, now: number): string[] =>
  following
    .wanted(now)
    .map(({ ticker }) => ticker)
    .sort()

describe("reading Kalshi's list of markets", () => {
  it("takes the ticker, the times and whether the result is known", () => {
    expect(
      listedFrom({
        ticker: "KXETH15M-A",
        open_time: "2027-01-05T17:00:00Z",
        close_time: "2027-01-05T17:15:00Z",
        status: "active",
        something_new: { nested: true },
      })
    ).toEqual({
      ticker: "KXETH15M-A",
      openTs: T,
      closeTs: T + QUARTER,
      ended: false,
    })
    expect(listedFrom({ ticker: "KXETH15M-A", status: "finalized" })).toEqual({
      ticker: "KXETH15M-A",
      openTs: null,
      closeTs: null,
      ended: true,
    })
  })

  it("does not stumble over a row it cannot read", () => {
    expect(listedFrom({})).toBeNull()
    expect(listedFrom({ ticker: 7 })).toBeNull()
    expect(listedFrom({ ticker: "KXETH15M-A", open_time: "soon" })).toEqual({
      ticker: "KXETH15M-A",
      openTs: null,
      closeTs: null,
      ended: false,
    })
  })
})

describe("which markets to record", () => {
  it("follows a market from two minutes before it opens until two minutes after it closed", () => {
    const following = new Following(["KXBTC15M"])
    following.list("KXBTC15M", [market("KXBTC15M-B", T, T + QUARTER)], T - HOUR)
    expect(tickers(following, T - LEAD - 1)).toEqual([])
    expect(tickers(following, T - LEAD)).toEqual(["KXBTC15M-B"])
    expect(tickers(following, T + QUARTER + TAIL - 1)).toEqual(["KXBTC15M-B"])
    expect(tickers(following, T + QUARTER + TAIL)).toEqual([])
    expect(following.size).toBe(0)
  })

  it("follows new markets as they open and drops closed ones, quarter after quarter", () => {
    const following = new Following(["KXBTC15M", "KXBTCD"])
    const seen: string[][] = []
    for (let i = 0; i < 8; i++) {
      const now = T + i * QUARTER
      following.list(
        "KXBTC15M",
        // Kalshi lists the one that just closed, the running one and the next.
        [-1, 0, 1].map((k) =>
          market(
            `KXBTC15M-${i + k}`,
            now + k * QUARTER,
            now + (k + 1) * QUARTER
          )
        ),
        now
      )
      seen.push(tickers(following, now + MINUTE))
    }
    expect(seen[0]).toEqual(["KXBTC15M--1", "KXBTC15M-0"])
    // Just after a close the market that ended is still followed, for its last news.
    expect(seen[3]).toEqual(["KXBTC15M-2", "KXBTC15M-3"])
    expect(seen[7]).toEqual(["KXBTC15M-6", "KXBTC15M-7"])
    expect(following.size).toBeLessThanOrEqual(3)
  })

  it("never misses a window of five minutes, though it lists only what is open", () => {
    const window = 5 * MINUTE
    const following = new Following(["KXBTC5M"])
    let listedTs = T
    const unseen: string[] = []
    for (let now = T; now < T + HOUR; now += SECOND) {
      const i = Math.floor((now - T) / window)
      const open = `KXBTC5M-${i}`
      if (now === T || now >= following.nextList("KXBTC5M", listedTs, window)) {
        const start = T + i * window
        following.list("KXBTC5M", [market(open, start, start + window)], now)
        listedTs = now
      }
      // Two seconds after the close the list is read again.
      if (
        (now - T) % window >= 3 * SECOND &&
        !tickers(following, now).includes(open)
      )
        unseen.push(open)
    }
    expect(unseen).toEqual([])
  })

  it("follows a market at once when the news names it, before any list has it", () => {
    const following = new Following(["KXSOL15M"])
    const news = { event_type: "created", market_ticker: "KXSOL15M-NEW" }
    expect(following.announce(news, T)).toBe("KXSOL15M")
    expect(tickers(following, T)).toEqual(["KXSOL15M-NEW"])
    // Told twice, it is news only once.
    expect(following.announce(news, T + 1)).toBeNull()
  })

  it("takes the opening and closing time from the news when it has them", () => {
    const following = new Following(["KXSOL15M"])
    following.announce(
      {
        event_type: "created",
        market_ticker: "KXSOL15M-NEW",
        open_ts: (T + QUARTER) / SECOND,
        close_ts: (T + 2 * QUARTER) / SECOND,
      },
      T
    )
    expect(following.wanted(T)).toEqual([])
    expect(following.wanted(T + QUARTER - LEAD)).toEqual([
      { ticker: "KXSOL15M-NEW", openTs: T + QUARTER, closeTs: T + 2 * QUARTER },
    ])
  })

  it("ignores news about other families and about markets that are already over", () => {
    const following = new Following(["KXSOL15M"])
    expect(
      following.announce(
        { event_type: "created", market_ticker: "KXDOGE-A" },
        T
      )
    ).toBeNull()
    expect(
      following.announce(
        { event_type: "settled", market_ticker: "KXSOL15M-OLD" },
        T
      )
    ).toBeNull()
    expect(following.announce({ event_type: "created" }, T)).toBeNull()
    expect(following.wanted(T)).toEqual([])
  })

  it("drops a market two minutes after its result was announced", () => {
    const following = new Following(["KXBTCD"])
    following.list(
      "KXBTCD",
      [{ ...market("KXBTCD-A", T, T), closeTs: null }],
      T
    )
    following.announce(
      { event_type: "determined", market_ticker: "KXBTCD-A" },
      T + MINUTE
    )
    expect(tickers(following, T + MINUTE + TAIL - 1)).toEqual(["KXBTCD-A"])
    expect(tickers(following, T + MINUTE + TAIL)).toEqual([])
  })

  it("forgets a market that Kalshi no longer lists", () => {
    const following = new Following(["KXBTCD"])
    following.list("KXBTCD", [market("KXBTCD-A", T, T + HOUR)], T)
    following.list("KXBTCD", [], T + MINUTE)
    expect(following.wanted(T + MINUTE)).toEqual([])
  })

  it("keeps a market that was just announced even when the list does not have it yet", () => {
    const following = new Following(["KXBTCD"])
    following.announce({ event_type: "created", market_ticker: "KXBTCD-N" }, T)
    following.list("KXBTCD", [], T + 5 * SECOND)
    expect(tickers(following, T + 5 * SECOND)).toEqual(["KXBTCD-N"])
    // A list that still lacks it a minute later settles it.
    following.list("KXBTCD", [], T + 61 * SECOND)
    expect(following.wanted(T + 61 * SECOND)).toEqual([])
  })

  it("forgets a market that was announced but never listed, so nothing piles up", () => {
    const following = new Following(["KXBTCD"])
    following.announce({ event_type: "created", market_ticker: "KXBTCD-N" }, T)
    expect(tickers(following, T + UNLISTED_FOR - 1)).toEqual(["KXBTCD-N"])
    expect(tickers(following, T + UNLISTED_FOR)).toEqual([])
    expect(following.size).toBe(0)
  })

  it("follows the hourly contracts of a ladder and those of a day or a week only in their last hour, wherever it heard of them", () => {
    const following = new Following(["KXETHD"])
    const hourly = market("KXETHD-HOUR", T, T + HOUR)
    const daily = market("KXETHD-DAY", T - 23 * HOUR, T + 2 * HOUR)
    following.list("KXETHD", [hourly, daily], T)
    following.announce(
      {
        event_type: "created",
        market_ticker: "KXETHD-NEWS",
        open_ts: T / SECOND,
        close_ts: (T + 20 * HOUR) / SECOND,
      },
      T
    )
    expect(tickers(following, T)).toEqual(["KXETHD-HOUR"])
    expect(tickers(following, T + HOUR - LEAD - 1)).toEqual(["KXETHD-HOUR"])
    expect(tickers(following, T + HOUR - LEAD)).toEqual([
      "KXETHD-DAY",
      "KXETHD-HOUR",
    ])
    expect(tickers(following, T + 2 * HOUR + TAIL - 1)).toEqual(["KXETHD-DAY"])
    expect(tickers(following, T + 19 * HOUR - LEAD - 1)).toEqual([])
    expect(tickers(following, T + 19 * HOUR - LEAD)).toEqual(["KXETHD-NEWS"])
  })

  it.each(["KXETHD", "KXSOLD"])(
    "has contracts of %s to record at every minute of a week, though Kalshi lists no hourly one for 17:00 in New York",
    (family) => {
      // The contract of the day closes then, and on Friday that of the week. New York is five hours behind UTC.
      const midnight = Date.parse("2027-01-04T05:00:00Z")
      const listed: Listed[] = []
      for (let hour = 1; hour <= 9 * 24; hour++) {
        const closeTs = midnight + hour * HOUR
        const isDaily = hour % 24 === 17
        const isWeekly = isDaily && Math.floor(hour / 24) % 7 === 4
        const length = isWeekly ? 169 : isDaily ? 25 : 1
        listed.push(
          market(`${family}-${hour}`, closeTs - length * HOUR, closeTs)
        )
      }
      const following = new Following([family])
      const most: number[] = []
      const empty: string[] = []
      for (let now = midnight; now < midnight + 7 * 24 * HOUR; now += MINUTE) {
        if ((now - midnight) % (5 * MINUTE) === 0)
          following.list(
            family,
            listed.filter(
              ({ closeTs }) =>
                closeTs !== null &&
                closeTs >= now - TAIL &&
                closeTs <= now + horizonOf(family)
            ),
            now
          )
        const open = following
          .wanted(now)
          .filter(({ closeTs }) => closeTs !== null && closeTs > now)
        if (open.length === 0) empty.push(new Date(now).toISOString())
        most.push(open.length)
      }
      expect(empty).toEqual([])
      // The next hour's from two minutes before, and never a contract of a day for the whole day.
      expect(Math.max(...most)).toBe(2)
    }
  )

  it.each([
    { event_type: "activated" },
    { event_type: "deactivated" },
    { event_type: "close_date_updated", close_ts: (T + 5 * HOUR) / SECOND },
    { event_type: "price_level_structure_updated" },
    { event_type: "metadata_updated" },
  ])(
    "waits for the list when $event_type names a ladder's contract that no list had",
    (news) => {
      // The lists of this ladder reach three hours ahead, so no list had the contracts of a day.
      const following = new Following(["KXETHD"])
      following.list("KXETHD", [market("KXETHD-HOUR", T, T + HOUR)], T)
      for (const ticker of ["KXETHD-DAY", "KXETHD-NEW"])
        expect(
          following.announce({ ...news, market_ticker: ticker }, T + SECOND)
        ).toBe("KXETHD")
      for (const now of [T + SECOND, T + 4 * MINUTE])
        expect(tickers(following, now)).toEqual(["KXETHD-HOUR"])
      // The list has the hourly one, which is followed from then on.
      following.list(
        "KXETHD",
        [
          market("KXETHD-HOUR", T, T + HOUR),
          market("KXETHD-NEW", T, T + 2 * HOUR),
        ],
        T + 4 * MINUTE
      )
      expect(tickers(following, T + 4 * MINUTE)).toEqual([
        "KXETHD-HOUR",
        "KXETHD-NEW",
      ])
    }
  )

  it("follows a contract at once on any news in a ladder whose lists reach every contract", () => {
    const following = new Following(["KXINXU"])
    const news = { event_type: "activated", market_ticker: "KXINXU-NEW" }
    expect(following.announce(news, T)).toBe("KXINXU")
    expect(tickers(following, T)).toEqual(["KXINXU-NEW"])
  })

  it("follows a ladder's contract that Kalshi lists without its times", () => {
    const following = new Following(["KXETHD"])
    const row = listedFrom({ ticker: "KXETHD-NEW", status: "active" })
    following.list("KXETHD", row ? [row] : [], T)
    expect(tickers(following, T)).toEqual(["KXETHD-NEW"])
  })

  it("keeps a list's row of another family out", () => {
    const following = new Following(["KXBTCD"])
    following.list("KXBTCD", [market("KXETH15M-A", T, T + HOUR)], T)
    expect(following.wanted(T)).toEqual([])
  })
})

describe("when to read a family's list again", () => {
  const EVERY = 5 * MINUTE

  it("reads it every five minutes when nothing is about to close", () => {
    const following = new Following(["KXBTCD"])
    following.list("KXBTCD", [market("KXBTCD-A", T, T + HOUR)], T)
    expect(following.nextList("KXBTCD", T, EVERY)).toBe(T + EVERY)
  })

  it("reads it a minute before a market closes, to learn about the next one", () => {
    const following = new Following(["KXBTC15M"])
    following.list("KXBTC15M", [market("KXBTC15M-A", T, T + QUARTER)], T)
    const at = T + QUARTER - 3 * MINUTE
    expect(following.nextList("KXBTC15M", at, EVERY)).toBe(T + QUARTER - MINUTE)
  })

  it("reads it again right after the close until the next market is known", () => {
    const following = new Following(["KXBTC15M"])
    const close = T + QUARTER
    following.list("KXBTC15M", [market("KXBTC15M-A", T, close)], T)
    expect(following.nextList("KXBTC15M", close - MINUTE, EVERY)).toBe(
      close + 2 * SECOND
    )
    expect(following.nextList("KXBTC15M", close + 2 * SECOND, EVERY)).toBe(
      close + 10 * SECOND
    )
    following.list(
      "KXBTC15M",
      [
        market("KXBTC15M-A", T, close),
        market("KXBTC15M-B", close, close + QUARTER),
      ],
      close + 10 * SECOND
    )
    // The next one is known. The following check is the one before it closes.
    expect(following.nextList("KXBTC15M", close + 10 * SECOND, EVERY)).toBe(
      close + 10 * SECOND + EVERY
    )
  })
})
