import { expect, it } from "vitest"

import { deletedWords, keepsWords } from "./deleting-words"

const row = (
  title: string,
  bots: Partial<
    Pick<Parameters<typeof deletedWords>[0][number], "assigned" | "trading">
  > = {}
) => ({ title, assigned: [], trading: [], ...bots })

it("names what was deleted, and the bots that keep it", () => {
  expect(deletedWords([row("Mine")])).toBe("Deleted Mine.")
  expect(deletedWords([row("Mine", { assigned: ["paper"] })])).toBe(
    "Deleted Mine. The paper bot keeps it."
  )
  expect(
    deletedWords([
      row("Mine", { trading: ["real"] }),
      row("Other", { assigned: ["paper"] }),
    ])
  ).toBe(
    "Deleted 2 strategies. The real-money bot and the paper bot keep what they trade."
  )
  expect(keepsWords([])).toBeNull()
  expect(keepsWords(["paper"], 2)).toBe("The paper bot keeps what it trades")
})
