import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { BrandMark, LoadingSteps } from "@ktrader/ui/kit/brand"
import { InlineSelect } from "@ktrader/ui/kit/field"

it("leaves the name of a button to its words", () => {
  for (const mark of [<BrandMark />, <LoadingSteps />])
    expect(renderToStaticMarkup(mark)).toContain('aria-hidden="true"')
})

it("draws the k in the colours of the theme, with a mint arm", () => {
  const markup = renderToStaticMarkup(<BrandMark />)
  expect(markup.match(/fill-up-mark/g)).toHaveLength(1)
  expect(markup).not.toMatch(/#[0-9a-f]{3,6}/i)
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
