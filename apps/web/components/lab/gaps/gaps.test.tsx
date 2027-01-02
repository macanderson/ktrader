/** The page of the gap scanner with what the server told it. */
import { renderToStaticMarkup } from "react-dom/server"
import { beforeEach, expect, it, vi } from "vitest"

import { PRACTICE_NOW, practiceGaps } from "@/lib/lab/gaps/practice"
import { lengthWords, middleWords } from "@/lib/lab/gaps/words"

import { LabGaps } from "./gaps"
import { GapsView } from "./view"

const { pageReading } = vi.hoisted(() => ({
  pageReading: vi.fn<(name: string, asked: unknown) => Promise<unknown>>(),
}))
vi.mock("@/server/pages/ask", () => ({ pageReading }))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => undefined }),
}))
beforeEach(() => {
  pageReading.mockReset()
})

const html = async (params: Record<string, string> = {}): Promise<string> =>
  renderToStaticMarkup(await LabGaps({ searchParams: Promise.resolve(params) }))
/** What a person reads of it, one cell after the other. */
const textOf = (page: string): string =>
  page
    .replaceAll(/<[^>]*>/g, "|")
    .replaceAll(/\|+/g, "|")
    .replaceAll("&#x27;", "'")

it("shows what was found with how sure it is, and never adds the two", async () => {
  pageReading.mockResolvedValue({ ok: true, value: null })
  expect(await html()).toContain("The research is the owner")
  pageReading.mockResolvedValue({ ok: true, value: { ok: true } })
  const page = textOf(await html({ practice: "" }))
  for (const words of [
    "made up for a test",
    "|Watching|",
    "|4,187|",
    "|Two levels of one number|Sure|2|",
    "|Two levels of one number|Sure|3|",
    "|Same number in two places|Nearly sure|1|up to 1 min|",
    "|A range and its two levels|Not checked|",
    "|Lone leg|",
    "Yes on SAMPLE-FIFTH-LOW at 30¢",
  ])
    expect(page).toContain(words)
})

it("says what is wrong, and shows nothing old as if it ran", () => {
  const scan = practiceGaps()
  const why = "It is switched on and has not been heard of."
  const page = textOf(
    renderToStaticMarkup(
      <GapsView
        scan={{ ...scan, health: { state: "late", why } }}
        now={PRACTICE_NOW}
      />
    )
  )
  expect(page).toContain("|Not running|")
  expect(page).toContain(why)
  expect(page).not.toContain("4,187")
  expect(page).toContain("|No gap is open|")
})

it("says that the storage did not answer", async () => {
  pageReading.mockResolvedValue({
    ok: true,
    value: { ok: false, problem: "The storage did not answer." },
  })
  expect(await html()).toContain("The storage did not answer.")
})

it("writes a length in the unit that fits", () => {
  expect([250, 2_500, 60_000, 5_400_000].map(lengthWords)).toEqual([
    "250 ms",
    "2.5 s",
    "1 min",
    "1.5 h",
  ])
  expect(middleWords({ middleMs: 3_600_000, isLonger: true })).toBe("over 1 h")
  expect(middleWords({ middleMs: null, isLonger: false })).toBeNull()
})
