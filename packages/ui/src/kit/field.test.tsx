import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  Field,
  NumberField,
  numberOf,
  SelectField,
  SwitchField,
  TextField,
} from "@ktrader/ui/kit/field"

const nothing = (): void => undefined

/** The first tag with this name, with its attributes. */
const tag = (markup: string, name: string): string =>
  new RegExp(`<${name}\\b[^>]*>`).exec(markup)?.[0] ?? ""
const attribute = (element: string, name: string): string | null =>
  new RegExp(` ${name}="([^"]*)"`).exec(element)?.[1] ?? null

describe("Field", () => {
  it("ties the control to its label, and reads out the hint that stands behind the icon", () => {
    const markup = renderToStaticMarkup(
      <Field label="Name" hint="Up to 80 letters.">
        {(control) => <input {...control} />}
      </Field>
    )
    const input = tag(markup, "input")
    const id = attribute(input, "id")
    expect(id).not.toBeNull()
    expect(attribute(tag(markup, "label"), "for")).toBe(id)
    expect(attribute(input, "aria-describedby")).toBe(`${id}-hint`)
    expect(markup).toMatch(
      new RegExp(`<span id="${id}-hint" class="sr-only">Up to 80 letters\\.<`)
    )
    expect(attribute(tag(markup, "button"), "aria-label")).toBe("About Name")
    expect(attribute(input, "aria-invalid")).toBeNull()
    // Nothing else takes room below the control.
    expect(markup).not.toMatch(/<p[ >]/)
    // Tab gets to the control first, and then to the icon that explains it.
    expect(markup.indexOf("<input")).toBeLessThan(markup.indexOf("<button"))
  })

  it("shows what is wrong in the place of what follows from the value, and marks the control", () => {
    const field = (error: string | null) =>
      renderToStaticMarkup(
        <Field
          label="Name"
          hint="Up to 80 letters."
          fact="5 letters"
          error={error}
        >
          {(control) => <input {...control} />}
        </Field>
      )
    expect(field(null)).toMatch(/<p id="([^"]+)-note"[^>]*>5 letters</)
    const wrong = field("Give it a name.")
    expect(wrong).toMatch(/<p id="([^"]+)-note"[^>]*>Give it a name\.</)
    expect(wrong).not.toContain("5 letters")
    const input = tag(wrong, "input")
    const id = attribute(input, "id")
    expect(attribute(input, "aria-invalid")).toBe("true")
    expect(attribute(input, "aria-describedby")).toBe(`${id}-note`)
  })

  it("points at no line when there is none", () => {
    const markup = renderToStaticMarkup(
      <Field label="Name">{(control) => <input {...control} />}</Field>
    )
    expect(attribute(tag(markup, "input"), "aria-describedby")).toBeNull()
    expect(markup).not.toMatch(/<p[ >]/)
  })
})

describe("NumberField", () => {
  it("shows the number and its unit, and is empty for none", () => {
    const filled = renderToStaticMarkup(
      <NumberField label="Stop" value={2.5} unit="¢" onChange={nothing} />
    )
    expect(attribute(tag(filled, "input"), "value")).toBe("2.5")
    expect(attribute(tag(filled, "input"), "inputMode")).toBe("decimal")
    expect(filled).toContain("¢")
    const empty = renderToStaticMarkup(
      <NumberField label="Stop" value={null} onChange={nothing} />
    )
    expect(attribute(tag(empty, "input"), "value")).toBe("")
  })

  it("tells an empty field from one that holds no number", () => {
    for (const empty of ["", "  "]) expect(numberOf(empty)).toBeNull()
    for (const wrong of ["abc", "1,5", "1,00", "1,0000", ",100", "1e999", "-"])
      expect(numberOf(wrong)).toBeNaN()
  })

  it("reads a number with or without commas between the thousands", () => {
    expect(numberOf("1.")).toBe(1)
    expect(numberOf(" 2.5 ")).toBe(2.5)
    expect(numberOf("1,000")).toBe(1_000)
    expect(numberOf("12,500.50")).toBe(12_500.5)
    expect(numberOf("-1,000,000")).toBe(-1_000_000)
  })

  it("shows nothing for a value that is no number when nobody typed here yet", () => {
    const markup = renderToStaticMarkup(
      <NumberField label="Stop" value={Number.NaN} onChange={nothing} />
    )
    expect(attribute(tag(markup, "input"), "value")).toBe("")
  })

  it("has a label that names its input", () => {
    const markup = renderToStaticMarkup(
      <NumberField label="Stop" value={1} error="Too far." onChange={nothing} />
    )
    const input = tag(markup, "input")
    expect(attribute(tag(markup, "label"), "for")).toBe(attribute(input, "id"))
    expect(attribute(input, "aria-invalid")).toBe("true")
  })
})

describe("SelectField", () => {
  it("lists the choices under their headings and marks the chosen one", () => {
    const markup = renderToStaticMarkup(
      <SelectField
        label="Rule"
        value="b"
        onChange={nothing}
        choices={[
          { value: "a", label: "Late favorite", group: "Ready-made" },
          { value: "b", label: "Snap back", group: "Ready-made" },
          { value: "c", label: "My own", group: "Your rules" },
          { value: "d", label: "As set below" },
        ]}
      />
    )
    expect(markup.match(/<optgroup/g)).toHaveLength(2)
    expect(markup).toContain('<optgroup label="Ready-made">')
    expect(markup).toMatch(/<option value="b" selected="">Snap back/)
    expect(markup.match(/selected/g)).toHaveLength(1)
    // The one without a heading stands outside both groups.
    expect(markup).toMatch(/<\/optgroup><option value="d">As set below/)
  })
})

describe("TextField and SwitchField", () => {
  it("keeps a day inside its first and last", () => {
    const markup = renderToStaticMarkup(
      <TextField
        label="From"
        type="date"
        value="2026-10-05"
        min="2026-10-05"
        max="2026-10-11"
        onChange={nothing}
      />
    )
    const input = tag(markup, "input")
    expect(attribute(input, "type")).toBe("date")
    expect(attribute(input, "min")).toBe("2026-10-05")
    expect(attribute(input, "max")).toBe("2026-10-11")
  })

  it("names the switch and says whether it is on", () => {
    const markup = renderToStaticMarkup(
      <SwitchField
        label="Stay out around scheduled news"
        hint="Half an hour before and after."
        checked
        onChange={nothing}
      />
    )
    const control = tag(markup, "span")
    const label = tag(markup, "label")
    expect(attribute(control, "role")).toBe("switch")
    expect(attribute(control, "aria-checked")).toBe("true")
    expect(attribute(control, "aria-labelledby")).toBe(attribute(label, "id"))
    // A press on the label reaches the checkbox behind the switch.
    expect(attribute(label, "for")).toBe(attribute(tag(markup, "input"), "id"))
    expect(markup).toContain("Half an hour before and after.")
    expect(attribute(control, "aria-invalid")).toBeNull()
  })

  it("says why a switch cannot be as it is", () => {
    const markup = renderToStaticMarkup(
      <SwitchField
        label="Sell when the signal turns"
        hint="Whatever comes first."
        error="This signal never turns around."
        checked
        onChange={nothing}
      />
    )
    const control = tag(markup, "span")
    expect(attribute(control, "aria-invalid")).toBe("true")
    const note = attribute(tag(markup, "p"), "id")
    expect(attribute(control, "aria-describedby")?.split(" ")[0]).toBe(note)
    expect(markup).toContain("This signal never turns around.")
  })
})
