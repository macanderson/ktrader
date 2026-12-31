import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { Explain } from "@ktrader/ui/kit/explain"
import { Panel } from "@ktrader/ui/kit/panel"
import { StatTile } from "@ktrader/ui/kit/stat-tile"

const buttons = (markup: string): string[] =>
  [...markup.matchAll(/<button\b[^>]*>/g)].map(([tag]) => tag)

// That it opens by pointer, touch and keyboard is checked in a browser: apps/web/e2e/explain.e2e.ts.
describe("Explain", () => {
  it.each([false, true])(
    "shows one named button and none of the text (in a window: %s)",
    (isLong) => {
      const markup = renderToStaticMarkup(
        <Explain about="Lean" isLong={isLong}>
          0% is even.
        </Explain>
      )
      expect(buttons(markup)).toHaveLength(1)
      expect(markup).toContain('aria-label="About Lean"')
      expect(markup).toContain('aria-haspopup="dialog"')
      expect(markup).not.toContain("0% is even.")
    }
  )
})

describe("the parts that take an explanation", () => {
  it("name its icon after themselves, and stay as they are without one", () => {
    const panel = renderToStaticMarkup(
      <Panel title="Orders" explain="By size." fact="2 open">
        ...
      </Panel>
    )
    expect(panel).toContain('aria-label="About Orders"')
    expect(panel).toContain("2 open")
    expect(panel).not.toContain("By size.")
    // The icon is no part of the heading, so a screen reader hears the title alone.
    expect(panel).toMatch(/<h2[^>]*>Orders<\/h2>/)
    expect(
      renderToStaticMarkup(
        <StatTile label="Pace" value="3" explain="A second." />
      )
    ).toContain('aria-label="About Pace"')
    for (const plain of [
      <Panel key="panel" title="Orders">
        ...
      </Panel>,
      <StatTile key="tile" label="Pace" value="3" />,
    ])
      expect(buttons(renderToStaticMarkup(plain))).toEqual([])
  })
})
