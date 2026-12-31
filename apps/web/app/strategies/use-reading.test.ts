import { expect, it } from "vitest"

import type { BotReading } from "../bot/api"
import { newestOf } from "./use-reading"

const readAt = (now: number) => ({ now }) as BotReading

it("goes by the reading that was made last, wherever it came from", () => {
  const [old, fresh] = [readAt(1), readAt(2)]
  // The page asked again since it was opened, or the server sent it anew after a command.
  expect(newestOf(fresh, old)).toBe(fresh)
  expect(newestOf(old, fresh)).toBe(fresh)
  expect(newestOf(null, old)).toBe(old)
  expect(newestOf(old, null)).toBe(old)
  expect(newestOf(null, null)).toBeNull()
})
