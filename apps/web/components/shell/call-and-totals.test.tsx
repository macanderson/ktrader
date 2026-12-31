import { fixedSource, LiveSourceContext } from "@/lib/live"
import type { Live } from "@/lib/live"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { CallAndTotalsRow } from "./call-and-totals"

const bar = (live: Live): string =>
  renderToStaticMarkup(
    <LiveSourceContext value={fixedSource(live)}>
      <CallAndTotalsRow accounts={null} hasCall />
    </LiveSourceContext>
  )

it("does not say that no contract is open before it has heard of one", () => {
  for (const live of [
    { state: "connecting" },
    { state: "off", problem: "broken" },
  ] satisfies Live[]) {
    expect(bar(live)).toContain("No odds yet")
    expect(bar(live)).not.toContain("No contract open")
  }
})
