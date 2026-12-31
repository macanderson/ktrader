import { renderToStaticMarkup } from "react-dom/server"
import { expect, it, vi } from "vitest"

import { fixedSource, LiveSourceContext } from "@/lib/live"
import { PROBLEM_WORDS } from "@/lib/live/problem-words"

import { UpDownLive } from "./up-down-live"

vi.mock("@ktrader/ui/kit/explain", () => import("@ktrader/ui/testing/explain"))

it.each(["unsupported", "broken"] as const)(
  "says in every panel why no prices come when they are %s, and promises none",
  (problem) => {
    const words = renderToStaticMarkup(
      <LiveSourceContext value={fixedSource({ state: "off", problem })}>
        <UpDownLive />
      </LiveSourceContext>
    ).replaceAll(/<[^>]*>/g, " ")
    const { title, detail } = PROBLEM_WORDS[problem]
    const flow = words.slice(words.indexOf("Flow this window"))
    expect(flow).toContain(title)
    expect(flow).toContain(detail)
    expect(words).not.toContain("Trades are not connected")
    expect(words).not.toContain("once live prices arrive")
  }
)
