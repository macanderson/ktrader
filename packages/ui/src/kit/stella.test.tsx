import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { LoadingSteps } from "@ktrader/ui/kit/brand"
import { InlineSelect } from "@ktrader/ui/kit/field"
import { StellaIcon, StellaLockup } from "@ktrader/ui/kit/stella"

it("names the lockup, and leaves the name of a button to its words", () => {
  const lockup = renderToStaticMarkup(<StellaLockup />)
  expect(lockup).toContain('role="img" aria-label="Stella"')
  for (const mark of [<StellaIcon />, <LoadingSteps />])
    expect(renderToStaticMarkup(mark)).toContain('aria-hidden="true"')
})

it("keeps the star gold and everything else in the colour of the text", () => {
  for (const mark of [<StellaIcon />, <StellaLockup />]) {
    const markup = renderToStaticMarkup(mark)
    expect(markup.match(/stroke-stella/g)).toHaveLength(1)
    expect(markup).toContain("stroke-current")
    expect(markup).not.toMatch(/#[0-9a-f]{3,6}/i)
  }
})

it("names a list that has no label of its own, and groups its choices", () => {
  const markup = renderToStaticMarkup(
    <InlineSelect
      label="Model"
      value="b"
      onChange={() => undefined}
      choices={[
        { value: "a", label: "New" },
        { value: "b", label: "Old", group: "Older versions" },
      ]}
    />
  )
  expect(markup).toContain('aria-label="Model"')
  expect(markup).toContain('<optgroup label="Older versions">')
  expect(markup).toMatch(/<option value="b" selected="">Old/)
})
