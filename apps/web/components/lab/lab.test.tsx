/** The tabs of the Lab with what the server told them, also when it told them that something is missing. */
import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { memoryStore, type Viewer } from "@ktrader/db"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ALL_EXPERIMENTS } from "@/lib/lab/experiments/address"
import {
  practiceExperiment,
  practiceExperiments,
} from "@/lib/lab/experiments/practice"
import {
  type LabStrategy,
  readLabStrategies,
  readLabStrategy,
} from "@/lib/lab/strategies/load"
import { NO_REGISTRY } from "@/server/capabilities/experiments-read"

import { LabExperiment, LabExperiments } from "./experiments"
import { LabPlace } from "./place"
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
const tools = { viewer, store: memoryStore() }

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
      ["/lab/changes", "Changes"],
      ["/lab/strategies", "Strategies"],
      ["/lab/strategies/learned-odds", "Strategies"],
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
      "/lab/changes",
      "/lab/strategies",
      "/lab/odds",
    ])
    expect(hrefs(at("/lab", "practice="))).toEqual([
      "/lab?practice=",
      "/lab/experiments?practice=",
      "/lab/changes?practice=",
      "/lab/strategies?practice=",
      "/lab/odds",
    ])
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
    ])
    told({ ok: true, value: practiceExperiment(study) })
    expect(hrefs(await html(LabExperiment(one(study))))).toEqual([
      "/lab/experiments",
      "/lab/experiments?subject=sample-books",
      `/lab/experiments?study=${study}`,
    ])
    const asked = { ...ALL_EXPERIMENTS, partOf: study }
    told({ ok: true, value: practiceExperiments(asked) })
    expect(hrefs(await html(LabExperiments(asking({ study }))))).toEqual([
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

  it("have a page each, and none for an id that is not registered", async () => {
    told({ ok: true, value: practiceExperiment("sample-early-exit") })
    const shown = await html(LabExperiment(one("sample-early-exit")))
    expect(hrefs(shown)).toEqual([
      "/lab/experiments",
      "/lab/experiments?subject=sample-rule",
      "https://example.com/pull/1",
    ])
    told({ ok: true, value: null })
    await expect(LabExperiment(one("nobody"))).rejects.toThrow("not found")
    await expect(
      LabExperiment(one("nobody", { practice: "" }))
    ).rejects.toThrow("not found")
  })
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

  it("say in words which versions the owner deleted", async () => {
    const version = (n: number, isDeleted: boolean) => ({
      ...{ id: `sample@${n}`, n, name: `Sample ${n}`, note: "A sample." },
      ...{ rule: "Buys a sample.", isDeleted },
    })
    const strategy = (id: string, isDeleted: boolean): LabStrategy => ({
      ...{ id, name: id, note: "A sample.", markets: ["Samples"] },
      versions: [version(2, true), version(1, isDeleted)],
    })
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

it("says that the server does not answer, or that the account has no such page", async () => {
  const pages = [
    () => LabExperiments(asking()),
    () => LabExperiment(one("sample-early-exit")),
    () => LabStrategies(asking()),
    () => LabStrategyDetail(one("learned-odds")),
  ]
  for (const page of pages) {
    pageReading.mockResolvedValue({ ok: false })
    expect(await html(page())).toContain("server does not answer")
    told(null)
    expect(await html(page())).toContain("for the account holder only")
  }
})
