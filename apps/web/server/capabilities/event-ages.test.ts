/** `event_ages_read`, as an agent gets it: from what the bot saved to the ages that it picks. */
import { AGE_MS, type AgeRow } from "@ktrader/core/records/event-ages"
import { eventAgesFileOf, type Viewer } from "@ktrader/db"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, invoke } from "./invoke"

const HOUR = 3_600_000
const DAY = Date.UTC(2027, 0, 4)

let tools: TestTools
let asker: Asker

const row = (
  series: string,
  stream: AgeRow["stream"],
  /** Seconds that are wrong at the ages up to 1 second, in one hour. */
  spoiled: number
): AgeRow => ({
  ...{ series, stream, watched: 3_600, gap: false, cutFromTs: null },
  ...{ events: 100, late: AGE_MS.map(() => 0) },
  spoiled: AGE_MS.map((age) => (age <= 1_000 ? spoiled : 0)),
})

/** Three whole days of records, as one thread saves them. */
async function saveDays(rows: AgeRow[], viewer: Viewer = OWNER) {
  for (let hour = 0; hour < 72; hour++) {
    const hourTs = DAY + hour * HOUR
    await tools.store.write(
      eventAgesFileOf(viewer, hourTs + HOUR + 301_000),
      `${JSON.stringify({ watcher: "paper-1", hourTs, agesMs: AGE_MS, rows })}\n`
    )
  }
}

beforeEach(async () => {
  tools = testTools()
  tools.now = () => DAY + 72 * HOUR
  asker = { viewer: OWNER, tools, via: "cli", conversation: null }
})

const read = async (input: object = {}) => {
  const answer = await invoke(
    "event_ages_read",
    { lastDay: "2027-01-06", days: 3, ...input },
    asker
  )
  if (!answer.ok) throw new Error(answer.refusal.error)
  return (answer.value as { value: object }).value
}

describe("event_ages_read", () => {
  it("gives the days of each series and the smallest good age", async () => {
    // 100 wrong seconds an hour are 2,400 a day: more than one in a hundred.
    await saveDays([row("KXETH15M", "book", 100), row("KXETH15M", "trades", 1)])
    const value = await read()
    expect(value).toMatchObject({
      from: "2027-01-04",
      to: "2027-01-06",
      pick: {
        book: { ageMs: 1_500, wholeDays: 3, tornDays: 0 },
        trades: { ageMs: 250, wholeDays: 3 },
      },
      series: [
        { series: "KXETH15M", stream: "book" },
        { series: "KXETH15M", stream: "trades" },
      ],
    })
    expect(value).not.toHaveProperty("sealed")
    const [book] = (value as { series: { days: object[] }[] }).series
    expect(book?.days[0]).toMatchObject({
      day: "2027-01-04",
      watcher: "paper-1",
      isWhole: true,
      watched: 86_400,
      events: 2_400,
    })
    expect(book?.days).toHaveLength(3)
  })

  it("leaves out what is sealed for agents, also in the pick, and says so", async () => {
    await saveDays([
      row("KXBTC15M", "book", 3_000),
      row("KXBTC15M", "trades", 3_000),
      row("BRTI", "index", 3_000),
      // Nothing says on whose price or how long: it may be sealed.
      row("KXS", "book", 3_000),
      row("KXETH15M", "book", 1),
      row("ETHUSD_RTI", "index", 1),
    ])
    const value = await read()
    expect(value).toMatchObject({
      sealed: expect.stringContaining("kept unseen") as string,
      pick: { book: { ageMs: 250 }, trades: { ageMs: null, wholeDays: 0 } },
    })
    const { series } = value as { series: { series: string }[] }
    expect(series.map((one) => one.series)).toEqual(["ETHUSD_RTI", "KXETH15M"])
    expect(JSON.stringify(value)).not.toMatch(/KXBTC|BRTI|KXS/)
  })

  it("is refused to another tenant, and reads nothing of one", async () => {
    const other: Viewer = { userId: "b", role: "member", accountId: "tenant-b" }
    await saveDays([row("KXETH15M", "book", 1)], other)
    expect(await read()).toMatchObject({ series: [] })
    asker = { viewer: other, tools, via: "cli", conversation: null }
    const list = vi.spyOn(tools.store, "list")
    const answer = await invoke("event_ages_read", {}, asker)
    expect(answer).toMatchObject({ ok: false, status: 403 })
    expect(list).not.toHaveBeenCalled()
  })
})
