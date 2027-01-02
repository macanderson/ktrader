import { artifactInput } from "@ktrader/capabilities/artifact"
import { SEALED_WORDS, sealedNote } from "@ktrader/live/jobs/seal"
import { originWords } from "@ktrader/reports/words"
import { describe, expect, it } from "vitest"

import { fillBlocks } from "./fill"

const source = { tool: "journal_read", input: {} }
const { blocks } = artifactInput.parse({
  ...{ title: "A report", kind: "other" },
  blocks: [
    { type: "figures", source, items: [{ label: "All", field: "count" }] },
    {
      ...{ type: "table", source, list: "days" },
      columns: [{ label: "Day", field: "day" }],
    },
  ],
})
/** What stands below the key figures and below the table when a tool answers this as well. */
const below = async (more: object): Promise<string[]> => {
  const filled = await fillBlocks(blocks, {
    read: () =>
      Promise.resolve({
        ok: true,
        value: {
          ...{ title: "Read the journal", readTs: 0 },
          value: { count: 3, days: [{ day: "2026-12-01" }], ...more },
        },
      }),
    draw: () => Promise.reject(new Error("There is no chart.")),
  })
  if (!filled.ok) throw new Error(filled.refusal.error)
  return filled.value.flatMap((one) =>
    "origin" in one ? [originWords(one.origin)] : []
  )
}

describe("what stands below figures and a table", () => {
  it("says that the sealed weeks are left out, as a chart does", async () => {
    // The field that every reader with sealed markets has, while there is a seal.
    expect(Object.keys(sealedNote()).every((one) => one === "sealed")).toBe(
      true
    )
    const said = await below({ sealed: SEALED_WORDS })
    expect(said).toHaveLength(2)
    for (const one of said) expect(one).toContain(SEALED_WORDS)
  })

  it("says what could not be read, and nothing when all was there", async () => {
    for (const one of await below({
      problems: ["No list."],
      problem: "No day.",
    }))
      expect(one).toContain("Not all of it could be read: No day. No list.")
    for (const one of await below({ problems: [], problem: null }))
      expect(one).not.toContain("Not all of it")
  })
})
