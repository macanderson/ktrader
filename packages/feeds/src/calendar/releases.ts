/** The few official numbers that matter for Bitcoin. Hundreds of others are left out. */
import { newYorkTime, type Plan } from "./event"
import type { CalendarEntry } from "./ics"

interface Release extends Omit<Plan, "ts" | "minutes"> {
  /** What its office calls it on the schedule. */
  name: RegExp
  /** New York time. */
  clock: string
  /**
   * As published in December 2026. They fill in for a schedule that cannot be read or
   * does not reach that far yet, so that it leaves no hole in the quiet times. Extend
   * once a year.
   */
  days2027: string
}

const BLS = { source: "Bureau of Labor Statistics", clock: "08:30" }
const BEA = {
  source: "Bureau of Economic Analysis",
  url: "https://www.bea.gov/news/schedule",
  clock: "08:30",
}

const RELEASES: readonly Release[] = [
  {
    ...BLS,
    kind: "cpi",
    name: /^Consumer Price Index$/,
    title: "Consumer prices (CPI)",
    url: "https://www.bls.gov/schedule/news_release/cpi.htm",
    impact: 3,
    topic: "inflation",
    days2027:
      "01-13 02-11 03-10 04-13 05-12 06-10 07-14 08-11 09-14 10-14 11-10 12-10",
  },
  {
    ...BLS,
    kind: "jobs",
    name: /^Employment Situation$/,
    title: "Jobs report",
    url: "https://www.bls.gov/schedule/news_release/empsit.htm",
    impact: 3,
    topic: "jobs",
    days2027:
      "01-08 02-05 03-05 04-02 05-07 06-04 07-02 08-06 09-03 10-08 11-05 12-03",
  },
  {
    ...BLS,
    kind: "ppi",
    name: /^Producer Price Index$/,
    title: "Producer prices (PPI)",
    url: "https://www.bls.gov/schedule/news_release/ppi.htm",
    impact: 2,
    topic: "inflation",
    days2027:
      "01-14 02-12 03-12 04-14 05-13 06-11 07-15 08-10 09-10 10-15 11-12 12-15",
  },
  {
    ...BLS,
    kind: "jolts",
    name: /^Job Openings and Labor Turnover Survey$/,
    title: "Job openings (JOLTS)",
    url: "https://www.bls.gov/schedule/news_release/jolts.htm",
    impact: 1,
    topic: "jobs",
    clock: "10:00",
    days2027:
      "01-05 02-02 03-09 03-30 05-04 06-02 06-29 08-03 08-31 10-05 11-02 12-01",
  },
  {
    ...BEA,
    kind: "pce",
    name: /^Personal Income and Outlays/,
    title: "Consumer spending and prices (PCE)",
    impact: 2,
    topic: "inflation",
    days2027:
      "01-28 02-25 03-31 04-29 05-27 06-25 07-29 08-25 09-30 10-28 11-24 12-22",
  },
  {
    ...BEA,
    kind: "gdp",
    name: /^(?:GDP|Gross Domestic Product)\b.*\(Advance Estimate\)/,
    title: "Economic growth (GDP), first estimate",
    impact: 2,
    topic: "market",
    days2027: "01-28 04-29 07-29 10-28",
  },
]

/** The entries of an office's schedule that matter here. */
export function findReleases(entries: readonly CalendarEntry[]): Plan[] {
  return entries.flatMap(({ ts, title }) => {
    const release = RELEASES.find(({ name }) => name.test(title))
    return release ? [toPlan(release, ts)] : []
  })
}

export const KNOWN_RELEASES: readonly Plan[] = RELEASES.flatMap((release) =>
  release.days2027
    .split(" ")
    .map((day) => toPlan(release, newYorkTime(`2027-${day}`, release.clock)))
)

function toPlan(
  { kind, title, source, url, impact, topic }: Release,
  ts: number
): Plan {
  return { kind, ts, title, source, url, impact, topic }
}
