import { existsSync, readdirSync, readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { BULK_PACE } from "@ktrader/live/jobs/kalshi"
import { LATE_AFTER_MS } from "@ktrader/live/jobs/health"
import { STARTS_EVERY } from "@ktrader/live/jobs/record/plan"
import { JOBS } from "@ktrader/live/jobs/runs"
import { LATEST_END, PACK_AFTER } from "recorder/shift"
import { describe, expect, it, vi } from "vitest"

vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))

/** The folder Vercel builds: `apps/web`. */
const ROOT = new URL("../../../", import.meta.url)
const inRoot = (path: string): string => fileURLToPath(new URL(path, ROOT))

interface VercelSettings {
  buildCommand: string
  crons: { path: string; schedule: string }[]
  functions: Record<
    string,
    { maxDuration: number; supportsCancellation?: boolean }
  >
}
const read = (name: string): Partial<VercelSettings> =>
  JSON.parse(readFileSync(inRoot(name), "utf8")) as Partial<VercelSettings>
/** The jobs are planned in `jobs.json`, which systemd's timers follow. Vercel starts none. */
const settings = {
  ...read("vercel.json"),
  ...read("jobs.json"),
} as VercelSettings

/** The longest the Pro plan lets a function run, in seconds. */
const LONGEST = 800

const LIMITS: Record<string, () => Promise<{ maxDuration: number }>> = {
  "app/api/agent/chat/route.ts": () => import("../agent/chat/route"),
  "app/api/agent/message/route.ts": () => import("../agent/message/route"),
  "app/api/agent/queue/route.ts": () => import("../agent/queue/route"),
  "app/api/agent/stop/route.ts": () => import("../agent/stop/route"),
  "app/api/backtest/jobs/route.ts": () => import("../backtest/jobs/route"),
  "app/api/capabilities/[name]/route.ts": () =>
    import("../capabilities/[name]/route"),
  "app/api/mcp/route.ts": () => import("../mcp/route"),
  "app/api/stream/route.ts": () => import("../stream/route"),
  "app/api/cron/minute/route.ts": () => import("./minute/route"),
  "app/api/cron/news/route.ts": () => import("./news/route"),
  "app/api/cron/history/route.ts": () => import("./history/route"),
  "app/api/cron/nights/route.ts": () => import("./nights/route"),
  "app/api/cron/archive/route.ts": () => import("./archive/route"),
  "app/api/cron/record/route.ts": () => import("./record/route"),
  "app/api/cron/pack/route.ts": () => import("./pack/route"),
  "app/api/cron/repair/route.ts": () => import("./repair/route"),
  "app/api/cron/books/route.ts": () => import("./books/route"),
  "app/api/cron/scores/route.ts": () => import("./scores/route"),
  "app/api/cron/odds-skill/route.ts": () => import("./odds-skill/route"),
  "app/api/cron/track/route.ts": () => import("./track/route"),
  "app/api/cron/bot-records/route.ts": () => import("./bot-records/route"),
  "app/api/cron/bench-moves/route.ts": () => import("./bench-moves/route"),
  "app/api/cron/statements/route.ts": () => import("./statements/route"),
  "app/api/cron/watch/route.ts": () => import("./watch/route"),
  "app/api/cron/candidates/route.ts": () => import("./candidates/route"),
  "app/api/cron/factory/route.ts": () => import("./factory/route"),
  "app/api/cron/shepherd/route.ts": () => import("./shepherd/route"),
  "app/api/cron/underlying-values/route.ts": () =>
    import("./underlying-values/route"),
  "app/api/cron/search/route.ts": () => import("./search/route"),
}

describe("vercel.json and jobs.json", () => {
  it("starts no migration: the backend's server applies them", () => {
    // What that step does and when it stops is tested in packages/db/src/migrate-live.test.ts.
    expect(settings.buildCommand).not.toContain("migrate")
  })

  const jobs = readdirSync(inRoot("app/api/cron"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort()

  it("starts every job there is, and no address without a job", () => {
    expect(settings.crons.map(({ path }) => path).sort()).toEqual(
      jobs.map((job) => `/api/cron/${job}`)
    )
    for (const { path } of settings.crons)
      expect(existsSync(inRoot(`app${path}/route.ts`))).toBe(true)
  })

  it("starts exactly the jobs whose health is watched, under the names they give", () => {
    expect([...JOBS].sort()).toEqual(jobs)
    expect(Object.keys(LATE_AFTER_MS).sort()).toEqual(jobs)
    for (const job of jobs)
      expect(
        readFileSync(inRoot(`app/api/cron/${job}/route.ts`), "utf8")
      ).toContain(`cronJob("${job}", maxDuration,`)
  })

  it("learns the numbers of a new night minutes after midnight", () => {
    const nights = settings.crons.find(({ path }) => path.endsWith("/nights"))
    expect(nights?.schedule).toBe("2,17,32,47 * * * *")
  })

  it("starts the archive as often as the other jobs that read in bulk, on minutes of its own", () => {
    // An hourly run that found others reading waited a whole hour for its next chance.
    const minutes = ["history", "nights", "archive"].flatMap(
      (job) =>
        settings.crons
          .find(({ path }) => path.endsWith(`/${job}`))
          ?.schedule.split(" ")[0]
          ?.split(",") ?? []
    )
    expect(minutes).toHaveLength(12)
    expect(new Set(minutes).size).toBe(12)
  })

  it("tests the strategies twice an hour, after the data has its new day", () => {
    const scores = settings.crons.find(({ path }) => path.endsWith("/scores"))
    expect(scores?.schedule).toBe("27,57 * * * *")
  })

  it("writes the track of the strategies down once an hour, after a start of their tests", () => {
    // The score of a line is the newest one, and a run of the tests that has something to do ends in the hour.
    const track = settings.crons.find(({ path }) => path.endsWith("/track"))
    expect(track?.schedule).toBe("31 * * * *")
  })

  it("feeds the watch twice an hour, four minutes after a round of the bots closed", () => {
    // By then the bots have written their last line of it, and the minute job, which
    // copies the journal at a quarter of an hour, has woken the database.
    const watch = settings.crons.find(({ path }) => path.endsWith("/watch"))
    expect(watch?.schedule).toBe("4,34 * * * *")
  })

  it("judges the candidates twice an hour, on minutes that it shares with no job but the two that run every minute", () => {
    // A day waits half a day for its data without a word, so the minute itself matters little.
    const judge = settings.crons.find(({ path }) =>
      path.endsWith("/candidates")
    )
    expect(judge?.schedule).toBe("19,49 * * * *")
    const hour = Array.from({ length: 60 }, (_, minute) => minute)
    /** The minutes of the hour on which a schedule starts. It fails on a part that it cannot read, so that no minute is passed over. */
    const minutesOf = (schedule: string): number[] =>
      (schedule.split(" ")[0] ?? "").split(",").flatMap((part) => {
        const read = /^(?:\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
        if (!read)
          throw new Error(
            `Cannot read the minutes "${part}" of the schedule "${schedule}".`
          )
        const [, first, last, step] = read
        const from = first === undefined ? 0 : Number(first)
        // A lone minute is itself. With a step it begins a row to the end of the hour.
        const to = Number(last ?? (first === undefined || step ? 59 : first))
        const every = step === undefined ? 1 : Number(step)
        return hour.filter(
          (minute) =>
            minute >= from && minute <= to && (minute - from) % every === 0
        )
      })
    expect(minutesOf("* * * * *")).toEqual(hour)
    expect(minutesOf("*/20 * * * *")).toEqual([0, 20, 40])
    expect(minutesOf("15-17,40 * * * *")).toEqual([15, 16, 17, 40])
    expect(minutesOf("10-50/20 * * * *")).toEqual([10, 30, 50])
    expect(minutesOf("19/20 * * * *")).toEqual([19, 39, 59])
    expect(() => minutesOf("MON * * * *")).toThrow(/Cannot read/)
    const others = settings.crons
      .filter(({ path }) => !path.endsWith("/candidates"))
      .map(({ schedule }) => minutesOf(schedule))
      .filter((minutes) => minutes.length < hour.length)
      .flat()
    expect(others).toContain(7)
    expect(others).toContain(55)
    expect(minutesOf(judge?.schedule ?? "")).toEqual([19, 49])
    for (const minute of [19, 49]) expect(others).not.toContain(minute)
  })

  it("asks four times an hour whether the shepherd has to wake", () => {
    // An alarm of the watch waits a quarter of an hour at most, and a wake is over before the next question.
    const shepherd = settings.crons.find(({ path }) =>
      path.endsWith("/shepherd")
    )
    expect(shepherd?.schedule).toBe("9,24,39,54 * * * *")
    expect(LONGEST).toBeLessThan(15 * 60)
  })

  it("saves the prices of the underlyings twice an hour, half an hour apart", () => {
    // Some charts only show the hour before the request. So every second is in the charts of
    // two runs, the last ones before the close at 4 PM in New York in those of 3:56 and 4:26.
    const underlyings = settings.crons.find(({ path }) =>
      path.endsWith("/underlying-values")
    )
    expect(underlyings?.schedule).toBe("26,56 * * * *")
  })

  it("looks for missing results a minute after the journal is copied", () => {
    // The database is awake then, and is not woken once more.
    const repair = settings.crons.find(({ path }) => path.endsWith("/repair"))
    expect(repair?.schedule).toBe("16 * * * *")
  })

  it("compares the books two minutes after that, with the results that came late", () => {
    // The database is still awake then.
    const books = settings.crons.find(({ path }) => path.endsWith("/books"))
    expect(books?.schedule).toBe("18 * * * *")
  })

  it("has schedules of five fields, the two fast jobs every minute", () => {
    for (const { schedule } of settings.crons)
      expect(schedule).toMatch(/^([\d*/,-]+ ){4}[\d*/,-]+$/)
    const every = Object.fromEntries(
      settings.crons.map(({ path, schedule }) => [path, schedule])
    )
    expect(every["/api/cron/minute"]).toBe("* * * * *")
    expect(every["/api/cron/news"]).toBe("* * * * *")
  })

  it("starts a shift of the recorder every five minutes and packs ten past every hour", () => {
    const every = Object.fromEntries(
      settings.crons.map(({ path, schedule }) => [path, schedule])
    )
    // The shifts' length and the packer's waiting time are built on these two.
    expect(every["/api/cron/record"]).toBe("*/5 * * * *")
    expect(every["/api/cron/pack"]).toBe("10 * * * *")
    expect(STARTS_EVERY).toBe(5 * 60_000)
    // The packer starts after every shift of the hour has ended and written its last part.
    expect(10 * 60_000).toBeGreaterThan(PACK_AFTER)
    expect(PACK_AFTER).toBeGreaterThan(LATEST_END)
  })

  it("gives every function the time limit its route asks for", async () => {
    expect(Object.keys(settings.functions).sort()).toEqual(
      Object.keys(LIMITS).sort()
    )
    for (const [file, load] of Object.entries(LIMITS)) {
      expect(existsSync(inRoot(file))).toBe(true)
      const { maxDuration } = await load()
      expect(settings.functions[file]?.maxDuration).toBe(maxDuration)
      expect(maxDuration).toBeLessThanOrEqual(LONGEST)
    }
  })

  it("gives the three ways in that run a backtest as a job all the time there is", async () => {
    // The job goes on in the function that answered. `cutOffTs` in `server/capabilities/tools.ts` counts on the same.
    for (const route of [
      "app/api/backtest/jobs/route.ts",
      "app/api/capabilities/[name]/route.ts",
      "app/api/mcp/route.ts",
    ])
      expect((await LIMITS[route]?.())?.maxDuration, route).toBe(LONGEST)
  })

  it("gives the jobs that read whole days the time a day takes", async () => {
    // A day of hourly contracts, the largest there is, in Kalshi's tokens.
    const seconds = 5_400 / BULK_PACE.perSecond
    for (const job of [
      "app/api/cron/history/route.ts",
      "app/api/cron/archive/route.ts",
    ]) {
      const maxDuration = (await LIMITS[job]?.())?.maxDuration ?? 0
      // Refused requests and slow answers come on top.
      expect(maxDuration).toBeGreaterThan(1.5 * seconds)
    }
  })

  it("lets the two streams hear when their reader is gone, and nothing that has to finish", () => {
    const cancellable = Object.entries(settings.functions)
      .filter(([, { supportsCancellation }]) => supportsCancellation)
      .map(([file]) => file)
    // The first only reads what was saved. The answer itself is never tied to a reader.
    expect(cancellable.sort()).toEqual([
      "app/api/agent/chat/route.ts",
      "app/api/stream/route.ts",
    ])
  })
})
