/** The tabs of the Lab with what the server told them, also when it told them that something is missing. */
import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { memoryStore, type Viewer } from "@ktrader/db"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { readSearch, type SearchSummary } from "@ktrader/live/search/summary"
import { ALL_EXPERIMENTS } from "@/lib/lab/experiments/address"
import {
  practiceExperiment,
  practiceExperiments,
  practiceResults,
} from "@/lib/lab/experiments/practice"
import { practiceSearch } from "@/lib/lab/search/practice"
import {
  type LabStrategyWhole,
  type LabVersionWhole,
  readLabStrategies,
  readLabStrategy,
} from "@/lib/lab/strategies/load"
import { NO_REGISTRY } from "@/server/capabilities/experiments-read"

import { LabExperiment, LabExperiments, LabNewExperiment } from "./experiments"
import { LabPlace } from "./place"
import { LabResults } from "./results"
import { LabSearch } from "./search"
import { LabStrategies, LabStrategyDetail } from "./strategies"

const { place, pageReading } = vi.hoisted(() => ({
  place: { path: "/lab", search: "" },
  pageReading: vi.fn<(name: string, asked: unknown) => Promise<unknown>>(),
}))
vi.mock("@/server/pages/ask", () => ({ pageReading }))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => place.path,
  useSearchParams: () => new URLSearchParams(place.search),
  notFound: () => {
    throw new Error("not found")
  },
}))

const told = (value: unknown): void => {
  pageReading.mockResolvedValue({ ok: true, value })
}
const asking = (params: Record<string, string> = {}) => ({
  searchParams: Promise.resolve(params),
})
const one = (id: string, params: Record<string, string> = {}) => ({
  params: Promise.resolve({ id }),
  ...asking(params),
})
const html = async (page: Promise<React.ReactElement>): Promise<string> =>
  renderToStaticMarkup(await page)
const hrefs = (page: string): string[] =>
  [...page.matchAll(/href="([^"]*)"/g)].map(([, href]) => href ?? "")

const viewer: Viewer = { userId: "owner", role: "owner" }
const tools = {
  ...{ viewer, store: memoryStore(), caller: "person" as const },
  openDb: () => Promise.resolve(null),
}

beforeEach(() => {
  pageReading.mockReset()
})

describe("the tabs", () => {
  const at = (path: string, search = ""): string => {
    Object.assign(place, { path, search })
    return renderToStaticMarkup(<LabPlace />)
  }

  it("say which one is open, also on the page of one experiment or strategy", () => {
    for (const [path, label] of [
      ["/lab", "Results"],
      ["/lab/experiments", "Experiments"],
      ["/lab/experiments/sample-exit", "Experiments"],
      ["/lab/search", "Search"],
      ["/lab/changes", "Changes"],
      ["/lab/strategies", "Strategies"],
      ["/lab/strategies/learned-odds", "Strategies"],
      ["/lab/bench", "Bench"],
      ["/lab/gaps", "Gaps"],
      ["/lab/odds", "Odds"],
    ] as const) {
      const open = at(path).match(/<a[^>]*aria-current="page"[^>]*>([^<]*)/g)
      expect(open, path).toHaveLength(1)
      expect(open?.[0], path).toMatch(new RegExp(`>${label}$`))
    }
  })

  it("keep the practice mode, which the odds do not have", () => {
    expect(hrefs(at("/lab"))).toEqual([
      "/lab",
      "/lab/experiments",
      "/lab/search",
      "/lab/changes",
      "/lab/strategies",
      "/lab/bench",
      "/lab/gaps",
      "/lab/odds",
    ])
    expect(hrefs(at("/lab", "practice="))).toEqual([
      "/lab?practice=",
      "/lab/experiments?practice=",
      "/lab/search?practice=",
      "/lab/changes?practice=",
      "/lab/strategies?practice=",
      "/lab/bench?practice=",
      "/lab/gaps?practice=",
      "/lab/odds",
    ])
  })
})

describe("the results", () => {
  const overview = practiceResults()
  const shownAs = async (value: unknown): Promise<string> => {
    told({ ok: true, value })
    return html(LabResults(asking()))
  }
  /** The part of the page below a heading. */
  const below = (page: string, heading: string): string =>
    page.split(">" + heading + "</h2>")[1]?.split("<h2")[0] ?? ""

  it("begin with what held up and is not used, and every line leads to its experiment", async () => {
    const page = await shownAs(overview)
    expect(pageReading).toHaveBeenCalledWith("labResults", {
      isUnusedWhole: false,
    })
    const headings = [...page.matchAll(/<h2[^>]*>([^<]*)/g)].map(([, h]) => h)
    expect(headings).toEqual([
      "Held up and not used yet",
      "Running and waiting",
      "Newest results",
      "By subject",
    ])
    for (const [heading, group] of [
      ["Held up and not used yet", overview.unused],
      ["Running and waiting", overview.open],
      ["Newest results", overview.newest],
    ] as const) {
      const links = hrefs(below(page, heading))
      expect(links, heading).toEqual(
        expect.arrayContaining(
          group.first.map(({ id }) => `/lab/experiments/${id}`)
        )
      )
    }
    expect(hrefs(below(page, "By subject"))).toEqual(
      overview.subjects.first.map(
        ({ subject }) => `/lab/experiments?subject=${subject}`
      )
    )
  })

  it("have luck beside the growth, and mark what was not written down before", async () => {
    const page = below(await shownAs(overview), "Held up and not used yet")
    const [measured, old] = page.split("<article").slice(1)
    expect(measured).toContain("Two sample signals at once")
    expect(measured).toMatch(
      /Growth<\/dt><dd[^>]*>\+0\.2% a day[^<]*<\/dd><\/div><div[^>]*><dt[^>]*>Luck alone<\/dt><dd[^>]*>4\.0% of the time, after 3 versions/
    )
    expect(measured).not.toContain("from the old record")
    expect(measured).toContain("measured by the lab")
    // What was found comes before every number.
    expect(measured).toMatch(
      /<\/div><p[^>]*>It earned 1\.2 cents a contract on made-up books\.<\/p>/
    )
    expect(old).toContain("The sample rule at weekends")
    expect(old).toContain("from the old record")
  })

  it("say what is overdue and what waits for the owner", async () => {
    const [first, second] = overview.open.first
    const page = await shownAs({
      ...overview,
      open: {
        all: 2,
        first: [
          {
            ...first,
            state: "running",
            until: { day: "2026-12-20", what: "step", isOver: true },
          },
          { ...second, state: "owner", until: null },
        ],
      },
    })
    const open = below(page, "Running and waiting")
    expect(open).toContain("2 experiments")
    expect(open).toContain("Next step was due on Dec 20, 2026")
    expect(open).toContain("Waits for the owner")
  })

  it("say until when something runs or waits, and what proves nothing", async () => {
    const page = await shownAs(overview)
    const open = below(page, "Running and waiting")
    expect(open).toContain("Next step on Jan 5, 2027 or later")
    expect(open).toContain("Begins on Feb 1, 2027 or later")
    expect(below(page, "Newest results")).toContain(
      "Not measured by the lab, so it proves nothing"
    )
  })

  it("say how many there are when not all of them are here", async () => {
    const page = await shownAs({
      ...overview,
      unused: { ...overview.unused, all: 40 },
    })
    expect(below(page, "Held up and not used yet")).toContain("2 of 40 results")
    expect(hrefs(page)).toContain("/lab?show=unused")
  })

  it("have all that waits to be used at an address of its own", async () => {
    told({ ok: true, value: overview })
    const page = await html(LabResults(asking({ show: "unused" })))
    expect(pageReading).toHaveBeenCalledWith("labResults", {
      isUnusedWhole: true,
    })
    expect([...page.matchAll(/<h2/g)]).toHaveLength(1)
    expect(below(page, "Held up and not used yet")).toContain("2 results")
    expect(hrefs(page)).toEqual([
      "/lab",
      ...overview.unused.first.map(({ id }) => `/lab/experiments/${id}`),
    ])
  })

  it("say that there is none, and what is wrong", async () => {
    const none = { all: 0, first: [] }
    expect(await shownAs({ ...overview, subjects: none })).toContain(
      "No result yet"
    )
    const page = await shownAs({
      ...overview,
      ...{ unused: none, open: none, newest: none },
    })
    for (const words of ["Nothing waits", "Nothing runs", "No experiment is"])
      expect(page).toContain(words)
    told({ ok: false, problem: "A problem." })
    expect(await html(LabResults(asking()))).toContain("A problem.")
  })
})

describe("the experiments", () => {
  const page = { ...practiceExperiments(ALL_EXPERIMENTS), older: "next" }

  it("are all there in the order of the registry, and every link leads to one of them", async () => {
    told({ ok: true, value: page })
    const shown = await html(LabExperiments(asking({ state: "done" })))
    expect(pageReading).toHaveBeenCalledWith("experiments", {
      ...ALL_EXPERIMENTS,
      status: "done",
    })
    expect(hrefs(shown)).toEqual([
      "/lab/experiments/new",
      ...page.experiments.map(({ id }) => `/lab/experiments/${id}`),
      "/lab/experiments?state=done&amp;before=next",
    ])
    expect(shown).toContain("Held up")
    expect(shown).toContain("Running")
  })

  it("lead from a line of the old record to its study and back", async () => {
    const study = "sample-round-prices"
    const line = "sample-old-round-prices-cents"
    told({ ok: true, value: practiceExperiment(line) })
    expect(hrefs(await html(LabExperiment(one(line))))).toEqual([
      "/lab/experiments",
      "/lab/experiments?subject=sample-books",
      `/lab/experiments/${study}`,
      `/lab/experiments/new?follows=${line}`,
    ])
    told({ ok: true, value: practiceExperiment(study) })
    expect(hrefs(await html(LabExperiment(one(study))))).toEqual([
      "/lab/experiments",
      "/lab/experiments?subject=sample-books",
      `/lab/experiments/new?follows=${study}`,
      `/lab/experiments?study=${study}`,
    ])
    const asked = { ...ALL_EXPERIMENTS, partOf: study }
    told({ ok: true, value: practiceExperiments(asked) })
    expect(hrefs(await html(LabExperiments(asking({ study }))))).toEqual([
      "/lab/experiments/new",
      `/lab/experiments/${study}`,
      `/lab/experiments/${line}`,
    ])
    expect(pageReading).toHaveBeenLastCalledWith("experiments", asked)
  })

  it("say that the registry is not there yet", async () => {
    if (NO_REGISTRY.ok) throw new Error("This is a refusal.")
    const problem = NO_REGISTRY.refusal.error
    told({ ok: false, problem })
    for (const shown of [
      await html(LabExperiments(asking())),
      await html(LabExperiment(one("sample-early-exit"))),
    ]) {
      expect(shown).toContain(
        "The experiment registry is not in the database yet."
      )
    }
  })

  it("show the plan, each reading against its bar and the steps, and nothing of them where there are none", async () => {
    told({ ok: true, value: practiceExperiment("sample-two-signals") })
    const shown = await html(LabExperiment(one("sample-two-signals")))
    for (const words of [
      "Made-up traders are slow when two signals agree.",
      "Net of each contract. At least 0.5 cents.",
      "1.2 cents, give or take 0.6",
      "Reached the bar",
      "4.0% of the time, after 3 versions",
      "Judge it once.",
    ])
      expect(shown, words).toContain(words)
    const [look, judge] = shown.split("<h4").slice(1)
    expect(look).toContain("so it proves nothing")
    expect(look).not.toContain("The verdict rests on this reading.")
    expect(judge).toContain("The verdict rests on this reading.")
    expect(judge).not.toContain("so it proves nothing")

    told({ ok: true, value: practiceExperiment("sample-early-exit") })
    const without = await html(LabExperiment(one("sample-early-exit")))
    for (const title of ["Plan", "Readings", "Steps"]) {
      expect(shown).toContain(`>${title}</h3>`)
      expect(without).not.toContain(`>${title}</h3>`)
    }
  })

  it("have a page each, and none for an id that is not registered", async () => {
    told({ ok: true, value: practiceExperiment("sample-early-exit") })
    const shown = await html(LabExperiment(one("sample-early-exit")))
    expect(hrefs(shown)).toEqual([
      "/lab/experiments",
      "/lab/experiments?subject=sample-rule",
      "/lab/experiments/new?follows=sample-early-exit",
      "https://example.com/pull/1",
    ])
    told({ ok: true, value: null })
    await expect(LabExperiment(one("nobody"))).rejects.toThrow("not found")
    await expect(
      LabExperiment(one("nobody", { practice: "" }))
    ).rejects.toThrow("not found")
  })
})

describe("the form of a new experiment", () => {
  const list = { ok: true, value: practiceExperiments(ALL_EXPERIMENTS) }
  const form = (params: Record<string, string> = {}) =>
    html(LabNewExperiment(asking(params)))

  it("is empty, and filled in from the experiment that it goes on from", async () => {
    const before = practiceExperiment("sample-early-exit")
    const hypothesis = before?.hypothesis ?? "There is none."
    pageReading.mockImplementation((name) =>
      Promise.resolve({
        ok: true,
        value: name === "experiments" ? list : { ok: true, value: before },
      })
    )
    const empty = await form()
    expect(empty).toContain("New experiment")
    expect(empty).not.toContain(hypothesis)
    expect(pageReading).toHaveBeenCalledTimes(1)
    expect(await form({ follows: "sample-early-exit" })).toContain(hypothesis)
    expect(pageReading).toHaveBeenLastCalledWith(
      "experiment",
      "sample-early-exit"
    )
  })

  it("shows made-up data when the page before it did", async () => {
    told({ ok: false, problem: "It sleeps." })
    const before = practiceExperiment("sample-early-exit")
    const page = await form({ follows: "sample-early-exit", practice: "" })
    expect(page).toContain("These records are made up for a test.")
    expect(page).toContain(before?.hypothesis ?? "There is none.")
    expect(page).not.toContain("It sleeps.")
    const params = { practice: "" }
    for (const [from, to] of [
      [LabExperiments(asking(params)), "/lab/experiments/new?practice="],
      [
        LabExperiment(one("sample-early-exit", params)),
        "/lab/experiments/new?follows=sample-early-exit&amp;practice=",
      ],
    ] as const)
      expect(hrefs(await html(from))).toContain(to)
  })

  it("is there when the registry does not answer, and for the account holder only", async () => {
    told({ ok: false, problem: "It sleeps." })
    const page = await form()
    expect(page).toContain("It sleeps.")
    expect(page).toContain("New subject")
    told(null)
    expect(await form()).toContain("for the account holder only")
  })
})

it("offers what can still be done with an experiment", async () => {
  const offered = async (more: object) => {
    told({
      ok: true,
      value: { ...practiceExperiment("sample-early-exit"), ...more },
    })
    const page = await html(LabExperiment(one("sample-early-exit")))
    return [
      "Let an agent work on it",
      "Run its study",
      "Change the plan",
      "Add a reading",
      "Write down how it stands",
      "Write down what followed",
      "Link a strategy version",
    ].filter((name) => page.includes(name))
  }
  expect(
    await offered({ status: "planned", readings: undefined, imported: null })
  ).toHaveLength(7)
  expect(await offered({ status: "done", imported: null })).toEqual([
    ...["Add a reading", "Write down how it stands"],
    ...["Write down what followed", "Link a strategy version"],
  ])
  const imported = { file: "notes/sample.md", line: 1, date: "2026-12-30" }
  expect(await offered({ status: "done", imported })).toEqual([
    "Write down what followed",
    "Link a strategy version",
  ])
})

const sampleVersion = (
  n: number,
  more: Partial<LabVersionWhole> = {}
): LabVersionWhole => ({
  ...{ id: `sample@${n}`, n, name: `Sample ${n}`, note: "A sample." },
  ...{ rule: "Buys a sample.", isDeleted: false, isInCode: true },
  ...{ changes: [], published: null, withdrawn: null, experiments: [] },
  ...more,
})
const sampleStrategy = (
  id: string,
  versions: LabVersionWhole[],
  more: Partial<LabStrategyWhole> = {}
): LabStrategyWhole => ({
  ...{ id, name: id, note: "A sample.", markets: ["Samples"] },
  ...{ payer: null, retired: null, versions },
  ...more,
})

describe("the strategies", () => {
  it("are those of the catalog, and practice goes along", async () => {
    told({ sample: null, ...(await readLabStrategies(tools)) })
    const shown = await html(LabStrategies(asking({ practice: "" })))
    expect(hrefs(shown)).toEqual([
      "/strategies",
      ...STRATEGIES.map(({ id }) => `/lab/strategies/${id}?practice=`),
    ])
  })

  it("have a page each that leads to the tests of every version, and none for an unknown id", async () => {
    told({ sample: null, ...(await readLabStrategy("above-98", tools)) })
    const shown = await html(LabStrategyDetail(one("above-98")))
    for (const { id, versions } of STRATEGIES)
      for (const version of versions)
        expect(hrefs(shown).includes(`/strategies/${version.id}`)).toBe(
          id === "above-98"
        )
    told({ sample: null, found: null, problems: [] })
    await expect(LabStrategyDetail(one("nobody"))).rejects.toThrow("not found")
  })

  it("tell the history of each version, and lead to its experiments", async () => {
    const found = sampleStrategy(
      "sample",
      [
        sampleVersion(2, {
          isInCode: false,
          ...{ published: "2026-11-02", withdrawn: "2026-11-05" },
          changes: [
            { part: "Sells", from: "Never.", to: "At 50¢." },
            { part: "Only with", from: "", to: "A sample filter." },
          ],
          experiments: [
            {
              ...{ id: "sample-exit", title: "A sample exit", role: "tests" },
              ...{ status: "done", verdict: "fails", result: "It lost." },
            },
            { id: "sample-gone" },
          ],
        }),
        sampleVersion(1),
      ],
      {
        payer: "Sample traders.",
        retired: { day: "2026-11-06", why: "A sample reason." },
      }
    )
    told({ sample: null, found, problems: [] })
    const page = await html(LabStrategyDetail(one("sample")))
    for (const words of [
      "Published Nov 2, 2026, withdrawn Nov 5, 2026",
      "New since version 1",
      "Before: Never.",
      "Before: nothing",
      "A sample exit",
      "Did not hold up",
      "Tests this version. It lost.",
      "Bots cannot trade it yet",
      "Sample traders.",
      "Given up on Nov 6, 2026. A sample reason.",
    ])
      expect(page).toContain(words)
    expect(page.match(/New since/g)).toHaveLength(1)
    expect(hrefs(page)).toEqual([
      "/lab/strategies",
      "/lab/experiments/sample-exit",
      "/lab/experiments/sample-gone",
      "/strategies/sample@1",
    ])
    const practice = await html(
      LabStrategyDetail(one("sample", { practice: "" }))
    )
    expect(practice).not.toContain("sample-exit")
  })

  it("say in words which versions the owner deleted", async () => {
    const strategy = (id: string, isDeleted: boolean) =>
      sampleStrategy(id, [
        sampleVersion(2, { isDeleted: true }),
        sampleVersion(1, { isDeleted }),
      ])
    const part = strategy("part", false)
    const gone = strategy("gone", true)
    told({ sample: null, strategies: [part, gone], problems: ["A problem."] })
    const list = await html(LabStrategies(asking()))
    expect(list).toContain("2 strategies, 4 versions, 3 deleted")
    expect(list).toContain(">2 versions, 1 deleted<")
    expect(list).toContain(">Deleted<")
    expect(list).toContain("A problem.")
    for (const [found, marks] of [
      [part, 1],
      // Beside its name too.
      [gone, 3],
    ] as const) {
      told({ sample: null, found, problems: [] })
      const page = await html(LabStrategyDetail(one(found.id)))
      expect(page.match(/>Deleted</g)).toHaveLength(marks)
    }
  })
})

it("says that the server does not answer or is older than the page, or that the account has no such page", async () => {
  const pages = [
    () => LabResults(asking()),
    () => LabExperiments(asking()),
    () => LabExperiment(one("sample-early-exit")),
    () => LabStrategies(asking()),
    () => LabStrategyDetail(one("learned-odds")),
  ]
  for (const page of pages) {
    pageReading.mockResolvedValue({ ok: false, why: "silent" })
    expect(await html(page())).toContain("server does not answer")
    pageReading.mockResolvedValue({ ok: false, why: "older" })
    const older = await html(page())
    expect(older).toContain("This page is newer than ktrader&#x27;s server")
    expect(older).not.toContain("server does not answer")
    told(null)
    expect(await html(page())).toContain("for the account holder only")
  }
})

describe("the search", () => {
  const shownAs = (search: SearchSummary | null): Promise<string> => {
    told({ search })
    return html(LabSearch(asking()))
  }
  const store = memoryStore()

  it("says that it is off and that nothing was tried", async () => {
    const page = await shownAs(await readSearch(store, Date.UTC(2027, 0, 2)))
    expect(pageReading).toHaveBeenCalledWith("labSearch", null)
    expect(page).toContain("Off")
    expect(page).toContain("No rule passed yet")
  })

  it("shows every tier, what passed and what it waits for", async () => {
    const page = await shownAs(practiceSearch)
    for (const words of [
      "46,980",
      "It waits for the time of the next round.",
      "Passed the check",
      "+0.90¢ a contract",
      "Candidate 2.",
      "0.18 (0.02 to 0.33)",
      // Too few days have trades of both, and that is not the same as independent.
      "Unknown",
    ])
      expect(page, words).toContain(words)
    expect(hrefs(page)).toContain("/lab/experiments/sample-search-3")
  })

  it("says why it cannot run, and when nothing could be read", async () => {
    expect(
      await shownAs({ ...practiceSearch, problem: "It has no plan." })
    ).toContain("It has no plan.")
    expect(await shownAs(null)).toContain("could not be read")
  })
})
