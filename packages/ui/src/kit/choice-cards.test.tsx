import { renderToStaticMarkup } from "react-dom/server"
import { expect, it } from "vitest"

import { ChoiceCards } from "@ktrader/ui/kit/choice-cards"

const draw = (disabled = false) =>
  renderToStaticMarkup(
    <ChoiceCards
      label="Size"
      hint="Pick one."
      choices={[
        { value: "careful", label: "Careful", detail: "Half." },
        { value: "standard", label: "Standard", detail: "All." },
      ]}
      value="standard"
      onChange={() => undefined}
      disabled={disabled}
    />
  )

it("is a named group of radio buttons with one of them chosen", () => {
  const markup = draw()
  // The name is the label alone, although the legend holds the icon of the hint too.
  const [, name] = /<fieldset[^>]*aria-labelledby="([^"]+)"/.exec(markup) ?? []
  expect(markup).toContain(`<span id="${name}">Size</span>`)
  const radios = markup.match(/<input[^>]*type="radio"[^>]*>/g) ?? []
  expect(radios).toHaveLength(2)
  expect(radios.map((radio) => radio.includes("checked"))).toEqual([
    false,
    true,
  ])
  // Both share one name, so the arrow keys move between them.
  expect(
    new Set(radios.map((radio) => /name="([^"]+)"/.exec(radio)?.[1])).size
  ).toBe(1)
  for (const words of ["Half.", "All.", "Pick one."])
    expect(markup).toContain(words)
})

it("cannot be changed while it is disabled", () => {
  expect(draw()).not.toMatch(/<fieldset[^>]*disabled/)
  expect(draw(true)).toMatch(/<fieldset[^>]*disabled/)
})
