import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import { holdsMore, ScrollBox } from "@ktrader/ui/kit/scroll-box"

describe("ScrollBox", () => {
  const markup = renderToStaticMarkup(
    <ScrollBox label="Results of a rule" className="border-y">
      <table />
    </ScrollBox>
  )

  it("has a name, and scrolls sideways", () => {
    expect(markup).toContain('role="group"')
    expect(markup).toContain('aria-label="Results of a rule"')
    expect(markup).toMatch(/class="[^"]*\boverflow-x-auto\b[^"]*\bborder-y\b/)
    expect(markup).toContain("<table></table>")
  })

  it("is a stop for the Tab key until it is known not to scroll", () => {
    // The page as the server sends it has not been measured yet.
    expect(markup).toContain('tabindex="0"')
  })

  it("scrolls when it holds more than it shows, in either direction", () => {
    const fits = {
      scrollWidth: 300,
      clientWidth: 300,
      scrollHeight: 80,
      clientHeight: 80,
    }
    expect(holdsMore(fits)).toBe(false)
    expect(holdsMore({ ...fits, scrollWidth: 301 })).toBe(true)
    expect(holdsMore({ ...fits, scrollHeight: 81 })).toBe(true)
    expect(holdsMore({ ...fits, scrollWidth: 120, scrollHeight: 40 })).toBe(
      false
    )
  })
})
