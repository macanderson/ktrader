import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

import { CheckList } from "@ktrader/ui/kit/check-list"
import type { CheckLine } from "@ktrader/ui/kit/check-list"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

const lines: CheckLine[] = [
  {
    id: "luck",
    name: "Luck in the results",
    answer: "holds",
    title: "The rule beat 998 of 1,000 runs on luck alone",
    detail: "In 9 of 10 runs a contract made between $0.012 and $0.034.",
  },
  {
    id: "later",
    name: "Orders a second later",
    answer: "fails",
    title: "With every order a second later the rule made no money",
    detail: "Then the rule lost $0.004 a contract in 950 trades.",
  },
  {
    id: "newest",
    name: "The newest 30 days",
    answer: "open",
    title: "Too few days to set the newest 30 against the days before them",
    detail: "Each side needs 5 days with a trade.",
  },
]

/** The words a reader gets from each line, without the markup around them. */
const rowsOf = (markup: string): string[] =>
  markup
    .split("</li>")
    .slice(0, -1)
    .map((row) =>
      row
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim()
    )

describe("CheckList", () => {
  const markup = renderToStaticMarkup(<CheckList lines={lines} />)

  it("has one row for each question, with its answer as a word", () => {
    expect(rowsOf(markup)).toEqual([
      "Luck in the results Holds The rule beat 998 of 1,000 runs on luck alone In 9 of 10 runs a contract made between $0.012 and $0.034.",
      "Orders a second later Fails With every order a second later the rule made no money Then the rule lost $0.004 a contract in 950 trades.",
      "The newest 30 days Open Too few days to set the newest 30 against the days before them Each side needs 5 days with a trade.",
    ])
  })

  it("marks each answer with its own sign, hidden from a screen reader that has the word", () => {
    const marks = [...markup.matchAll(/<svg[^>]*>/g)].map(([tag]) => tag)
    expect(marks).toHaveLength(3)
    for (const mark of marks) expect(mark).toContain('aria-hidden="true"')
    const signs = marks.map((mark) => /lucide-([a-z-]+)/.exec(mark)?.[1])
    expect(new Set(signs).size).toBe(3)
  })

  it("colours what holds and what fails, and leaves the open one plain", () => {
    const tones = [
      ...markup.matchAll(/<span class="([^"]+)">(Holds|Fails|Open)</g),
    ]
    expect(tones.map(([, tone, word]) => [word, tone])).toEqual([
      ["Holds", "text-up"],
      ["Fails", "text-down"],
      ["Open", "text-muted-foreground"],
    ])
  })

  it("is an empty list without questions", () => {
    expect(rowsOf(renderToStaticMarkup(<CheckList lines={[]} />))).toEqual([])
  })
})
