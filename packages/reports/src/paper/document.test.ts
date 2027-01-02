import type { Artifact, ArtifactBlock } from "@ktrader/capabilities/artifact"
import type { Mark } from "@ktrader/charts/scene"
import { describe, expect, it } from "vitest"

import { SAMPLE_REPORTS } from "../samples"
import { readPdf } from "../testing/read-pdf"
import { COVER_FROM_PAGES, type Page, paperOf } from "./document"
import { pdfOf } from "./pdf"

const wordsOf = (marks: readonly Mark[]): string[] =>
  marks.flatMap((mark) =>
    mark.kind === "text"
      ? [mark.text]
      : mark.kind === "path"
        ? []
        : wordsOf(mark.marks)
  )
const on = (page: Page | undefined) => wordsOf(page?.marks ?? [])

type Unnamed<T> = T extends unknown ? Omit<T, "id"> : never
const report = (
  blocks: readonly Unnamed<ArtifactBlock>[],
  more: Partial<Artifact> = {}
): Artifact => ({
  ...SAMPLE_REPORTS.short,
  title: "A report",
  ...more,
  blocks: blocks.map((block, at): ArtifactBlock => ({
    id: `b${at + 1}`,
    ...block,
  })),
})
/** So many lines of body, each a paragraph. */
const lines = (count: number) => ({
  type: "text" as const,
  text: Array.from({ length: count }, (_, at) => `Line ${at + 1}.`).join(
    "\n\n"
  ),
})
const table = (rows: number, columns = 3) => ({
  type: "table" as const,
  title: "Rows",
  columns: Array.from({ length: columns }, (_, at) => ({
    label: `Column ${at + 1}`,
    isNumber: at > 0,
  })),
  rows: Array.from({ length: rows }, (_, row) =>
    Array.from({ length: columns }, (_, at) => `r${row + 1}c${at + 1}`)
  ),
  left: 0,
  origin: { source: "a test", readTs: null },
})
/** The fewest lines that take so many pages. */
const linesFor = (pages: number): number => {
  for (let count = 1; ; count++)
    if (paperOf(report([lines(count)])).ownPages >= pages) return count
}

describe("a report with a mark", () => {
  it("says it on every page, the cover and the contents too, and one without it nowhere", () => {
    const mark = "Paper account, simulated trades"
    const of = (more: Partial<Artifact>) =>
      paperOf(report([lines(linesFor(4))], more), { cover: true }).pages
    const pages = of({ mark })
    expect(new Set(pages.map(({ kind }) => kind))).toEqual(
      new Set(["cover", "contents", "report"])
    )
    for (const page of pages) expect(on(page).join(" ")).toContain(mark)
    expect(of({}).flatMap(on).join(" ")).not.toContain(mark)
  })
})

describe("the cover page with a table of contents", () => {
  it("comes by itself from three pages of report on, and not before", () => {
    expect(COVER_FROM_PAGES).toBe(3)
    const least = linesFor(3)
    const two = paperOf(report([lines(least - 1)]))
    expect([two.ownPages, two.hasCover]).toEqual([2, false])
    expect(two.pages.map(({ kind }) => kind)).toEqual(["report", "report"])
    const three = paperOf(report([lines(least)]))
    expect([three.ownPages, three.hasCover]).toEqual([3, true])
    expect(three.pages[0]?.kind).toBe("cover")
    expect(three.pages[1]?.kind).toBe("contents")
  })

  it("does not count itself: switched on or off, the report is as long as before", () => {
    for (const sample of Object.values(SAMPLE_REPORTS)) {
      const [on, off] = [true, false].map((cover) => paperOf(sample, { cover }))
      expect(on?.ownPages).toBe(off?.ownPages)
      expect([on?.hasCover, off?.hasCover]).toEqual([true, false])
    }
  })

  it("follows what the owner asked the agent for, and the checkbox over both", () => {
    const short = [lines(2)]
    expect(paperOf(report(short, { cover: true })).hasCover).toBe(true)
    expect(
      paperOf(report([lines(linesFor(3))], { cover: false })).hasCover
    ).toBe(false)
    expect(
      paperOf(report(short, { cover: true }), { cover: false }).hasCover
    ).toBe(false)
  })

  it("says title, period, account and when it was made, and has no footer", () => {
    const words = on(paperOf(SAMPLE_REPORTS.long).pages[0])
    for (const said of [
      "The sample bot in December",
      "December 2026",
      "Sample account",
      "Dec 31, 2026, 3:15 PM New York time",
    ])
      expect(words).toContain(said)
    expect(words.join(" ")).not.toMatch(/Page \d/)
  })
})

describe("the numbers of the pages", () => {
  it("stand on every page after the cover, with the name and the date", () => {
    for (const cover of [true, false]) {
      const { pages } = paperOf(SAMPLE_REPORTS.long, { cover })
      pages.forEach((page, at) => {
        if (page.kind === "cover") return
        const words = on(page)
        expect(words.at(-1)).toBe(
          `Made Dec 31, 2026, 3:15 PM New York time  ·  Page ${at + 1} of ${pages.length}`
        )
        expect(words.at(-2)).toBe("The sample bot in December")
      })
    }
  })

  it("are those of the contents, also when the contents take pages of their own", () => {
    const headings = Array.from({ length: 70 }, (_, at) => [
      {
        type: "heading" as const,
        text: `Section ${at + 1}`,
        level: at % 3 ? (2 as const) : (1 as const),
      },
      lines((at * 5) % 12 || 1),
    ]).flat()
    const { pages } = paperOf(report(headings))
    const contents = pages.filter(({ kind }) => kind === "contents")
    expect(contents.length).toBeGreaterThan(1)
    const said = contents.flatMap((page) => {
      // Without the title of the first page and the two lines of the footer.
      const words = on(page)
        .slice(0, -2)
        .filter((one) => one !== "Contents")
      return words.flatMap((name, at) =>
        at % 2 ? [] : [{ name, page: Number(words[at + 1]) }]
      )
    })
    expect(said).toHaveLength(70)
    for (const { name, page } of said) {
      expect(pages[page - 1]?.kind).toBe("report")
      expect(on(pages[page - 1])).toContain(name)
    }
    expect(contents.flatMap(({ links }) => links.map(({ to }) => to))).toEqual(
      said.map(({ page }) => page)
    )
  })
})

describe("what stays together", () => {
  it("repeats the head of a table on each page, and splits no row", () => {
    const { pages } = paperOf(report([table(150)]), { cover: false })
    expect(pages.length).toBeGreaterThan(3)
    const rows = pages.map((page) => {
      const words = on(page)
      expect(words.filter((one) => one === "Column 1")).toHaveLength(1)
      const first = words.filter((one) => /^r\d+c1$/.test(one))
      const last = words.filter((one) => /^r\d+c3$/.test(one))
      expect(last.map((one) => one.replace("c3", "c1"))).toEqual(first)
      return first.length
    })
    expect(rows.reduce((sum, one) => sum + one, 0)).toBe(150)
    // The last row never stands alone.
    expect(rows.at(-1)).toBeGreaterThan(1)
  })

  it("never leaves a heading at the foot of a page", () => {
    for (let before = 20; before < 45; before++) {
      const { pages } = paperOf(
        report([
          lines(before),
          { type: "heading", text: "The heading", level: 1 },
          lines(3),
        ]),
        { cover: false }
      )
      const page = pages.map(on).find((words) => words.includes("The heading"))
      const at = page?.indexOf("The heading") ?? -1
      expect(page?.[at + 1]).toBe("Line 1.")
    }
  })

  it("keeps a chart whole, and lets nothing leave the page", () => {
    for (const sample of Object.values(SAMPLE_REPORTS))
      for (const paper of ["letter", "a4"] as const)
        for (const turn of ["portrait", "landscape"] as const) {
          const made = paperOf(sample, { paper, turn })
          for (const { marks } of made.pages)
            for (const mark of marks)
              if (mark.kind === "group")
                expect(mark.by[1]).toBeLessThan(made.height - 72)
          const charts = sample.blocks.filter(({ type }) => type === "chart")
          const titles = made.pages.flatMap((page) =>
            on(page).filter((one) =>
              charts.some(
                (block) => block.type === "chart" && block.chart.title === one
              )
            )
          )
          expect(titles).toHaveLength(charts.length)
        }
  })
})

describe("the sheet", () => {
  it("is US Letter unless A4 is chosen", () => {
    const { width, height } = paperOf(SAMPLE_REPORTS.short)
    expect([width, height]).toEqual([816, 1056])
    const a4 = paperOf(SAMPLE_REPORTS.short, { paper: "a4" })
    expect([Math.round(a4.width), Math.round(a4.height)]).toEqual([794, 1123])
  })

  it("lies on its side for a table that is too wide, and when somebody says so", () => {
    expect(paperOf(SAMPLE_REPORTS.long).isLandscape).toBe(false)
    expect(paperOf(SAMPLE_REPORTS.wide).isLandscape).toBe(true)
    expect(paperOf(SAMPLE_REPORTS.wide, { turn: "portrait" }).isLandscape).toBe(
      false
    )
  })

  it("is white with dark ink: nothing wide is filled, and mint is on the mark alone", () => {
    const colors = new Map<string, number>()
    const look = (marks: readonly Mark[]): void => {
      for (const mark of marks) {
        if (mark.kind === "group" || mark.kind === "clip") look(mark.marks)
        else
          for (const color of [
            mark.kind === "text" ? mark.color : mark.stroke,
            mark.kind === "path" ? mark.fill : undefined,
          ])
            if (color) colors.set(color, (colors.get(color) ?? 0) + 1)
      }
    }
    const { pages } = paperOf(SAMPLE_REPORTS.long)
    for (const { marks } of pages) look(marks)
    const coloured = [...colors].filter(([color]) => {
      const [, red, green, blue] =
        /^#(..)(..)(..)$/.exec(color.toLowerCase()) ?? []
      return !(red === green && green === blue)
    })
    expect(coloured).toEqual([["#008f6e", 1]])
  })
})

describe("the PDF", () => {
  it("has the pages, their words and their links", async () => {
    const paper = paperOf(SAMPLE_REPORTS.long)
    const { title, pages } = await readPdf(await pdfOf(paper))
    expect(title).toBe("The sample bot in December")
    expect(pages).toHaveLength(paper.pages.length)
    expect(pages[0]?.size).toEqual({ width: 612, height: 792 })
    pages.slice(1).forEach(({ words }, at) => {
      expect(words.at(-1)).toMatch(
        new RegExp(`Page ${at + 2} of ${pages.length}$`)
      )
      expect(words.join("")).not.toContain("\ufffd")
    })
    const contents = pages[1]
    expect(contents?.links.length).toBeGreaterThan(4)
    for (const to of contents?.links ?? [])
      expect(contents?.words).toContain(String(to))
    expect(pages[(contents?.links.at(-1) ?? 0) - 1]?.words).toContain(
      "What to try next"
    )
  })

  it("is the same file each time it is made", async () => {
    const [one, two] = [
      await pdfOf(paperOf(SAMPLE_REPORTS.short)),
      await pdfOf(paperOf(SAMPLE_REPORTS.short)),
    ]
    expect(Buffer.from(one).equals(Buffer.from(two))).toBe(true)
  })

  it("is made in time for a thousand rows", () => {
    const began = process.cpuUsage()
    const { pages } = paperOf(report([table(1_000, 12)]))
    expect(pages.length).toBeGreaterThan(20)
    expect(process.cpuUsage(began).user / 1_000).toBeLessThan(10_000)
  })
})
