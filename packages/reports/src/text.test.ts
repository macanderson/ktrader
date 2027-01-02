import { expect, it } from "vitest"

import { partsOf } from "./text"

it("knows paragraphs, entries of a list and bold words, and nothing else", () => {
  const said = partsOf(
    "One line\nand its end.\n\nWhat counts:\n- **first** thing\n- second\n\n# not a heading, 2 ** 3"
  ).map(({ kind, runs }) => [
    kind,
    runs.map(({ text, strong }) => (strong ? `<${text}>` : text)).join(""),
  ])
  expect(said).toEqual([
    ["paragraph", "One line and its end."],
    ["paragraph", "What counts:"],
    ["entry", "<first> thing"],
    ["entry", "second"],
    ["paragraph", "# not a heading, 2 ** 3"],
  ])
})
