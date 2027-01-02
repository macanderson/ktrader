import type * as React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import {
  BrandMark,
  KaiMark,
  KaiName,
  LoadingSteps,
} from "@ktrader/ui/kit/brand"
import { InlineSelect } from "@ktrader/ui/kit/field"

it("names kAI, and leaves the name of a button to its words", () => {
  expect(renderToStaticMarkup(<KaiName />)).toContain(
    'role="img" aria-label="kAI"'
  )
  for (const mark of [<KaiMark />, <LoadingSteps />])
    expect(renderToStaticMarkup(mark)).toContain('aria-hidden="true"')
})

it("draws kAI as the k of the logo with a mint bolt, in the colours of the theme", () => {
  const paths = (mark: React.ReactElement): string[] =>
    renderToStaticMarkup(mark).match(/ d="[^"]+"/g) ?? []
  const [stem, , leg] = paths(<BrandMark />)
  for (const mark of [<KaiMark />, <KaiName />]) {
    expect(paths(mark)[0]).toBe(stem)
    expect(paths(mark)[2]).toBe(leg)
    const markup = renderToStaticMarkup(mark)
    expect(markup.match(/fill-up-mark/g)).toHaveLength(1)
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
