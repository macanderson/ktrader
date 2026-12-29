import type { EngineInputs } from "@ktrader/core/live/engine"
import { describe, expect, it } from "vitest"

import { inputNews, learnedMemory } from "./inputs"

type Learned = EngineInputs["learned"][string]

const learned = (day: number): Learned => ({
  first: 1,
  day,
  before: [],
  today: [],
})

describe("what was learned", () => {
  it("is kept when its document is gone, and that is said", () => {
    const remember = learnedMemory()
    const both = { A: learned(5), B: learned(5) }
    expect(remember(both)).toEqual({ learned: both, problem: null })
    const { learned: kept, problem } = remember({ A: learned(6) })
    expect(kept).toEqual({ A: learned(6), B: learned(5) })
    expect(problem).toContain("about B is gone or damaged")
    expect(remember(both).problem).toBe(null)
  })

  it("is missed when there is none at all", () => {
    expect(learnedMemory()({}).problem).toContain("Nothing that was learned")
  })
})

describe("the news about an input", () => {
  it("is told once an hour while it fails, and once when it works again", () => {
    const lines: string[] = []
    const tell = inputNews((level, message) => {
      lines.push(`${level} ${message}`)
    }, "The news calendar")
    tell(null, 0)
    tell("No answer.", 60_000)
    tell("No answer.", 120_000)
    tell("No answer.", 3_660_000)
    tell(null, 3_720_000)
    tell(null, 3_780_000)
    expect(lines).toEqual([
      "warn The news calendar: No answer.",
      "warn The news calendar: No answer.",
      "info The news calendar can be read again.",
    ])
  })
})
