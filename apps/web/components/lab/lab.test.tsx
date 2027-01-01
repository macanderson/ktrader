/** The tabs of the Lab with what the server told them, also when it told them that something is missing. */
import { STRATEGIES } from "@ktrader/core/strategy/catalog"
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { ALL_EXPERIMENTS } from "@/app/research/address"
import {
  practiceExperiment,
  practiceExperiments,
} from "@/app/research/practice"
import { readLabStrategies, readLabStrategy } from "@/lib/lab/strategies/load"
import { NO_REGISTRY } from "@/server/capabilities/experiments-read"

import { LabExperiment, LabExperiments } from "./experiments"
import { LabStrategies, LabStrategyDetail } from "./strategies"

const { pageReading } = vi.hoisted(() => ({
  pageReading: vi.fn<(name: string, asked: unknown) => Promise<unknown>>(),
}))
vi.mock("@/server/pages/ask", () => ({ pageReading }))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: () => undefined }),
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

beforeEach(() => {
  pageReading.mockReset()
})

const TABS = ["/lab", "/lab/strategies", "/lab/odds"]

describe("the experiments", () => {
  const page = { ...practiceExperiments(ALL_EXPERIMENTS), older: "next" }

  it("are all there in the order of the registry, and every link stays in the Lab", async () => {
    told({ ok: true, value: page })
    const shown = await html(LabExperiments(asking({ state: "done" })))
    expect(pageReading).toHaveBeenCalledWith("experiments", {
      ...ALL_EXPERIMENTS,
      status: "done",
    })
    expect(hrefs(shown)).toEqual([
      ...TABS,
      ...page.experiments.map(({ id }) => `/lab/experiments/${id}`),
      "/lab?state=done&amp;before=next",
    ])
    expect(shown).toContain("Held up")
    expect(shown).toContain("Running")
  })

  it("say that the registry is not there yet, under tabs that go on working", async () => {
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
      expect(hrefs(shown)).toEqual(TABS)
    }
  })

  it("have a page each, and none for an id that is not registered", async () => {
    told({ ok: true, value: practiceExperiment("sample-early-exit") })
    const shown = await html(LabExperiment(one("sample-early-exit")))
    expect(hrefs(shown)).toEqual([
      ...TABS,
      "/lab",
      "/lab?subject=sample-rule",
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
    told(readLabStrategies())
    const shown = await html(LabStrategies(asking({ practice: "" })))
    expect(hrefs(shown)).toEqual([
      "/lab?practice=",
      "/lab/strategies?practice=",
      "/lab/odds",
      "/strategies",
      ...STRATEGIES.map(({ id }) => `/lab/strategies/${id}?practice=`),
    ])
  })

  it("have a page each that leads to the tests of every version, and none for an unknown id", async () => {
    told({ found: readLabStrategy("above-98") })
    const shown = await html(LabStrategyDetail(one("above-98")))
    for (const { id, versions } of STRATEGIES)
      for (const version of versions)
        expect(hrefs(shown).includes(`/strategies/${version.id}`)).toBe(
          id === "above-98"
        )
    told({ found: null })
    await expect(LabStrategyDetail(one("nobody"))).rejects.toThrow("not found")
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
