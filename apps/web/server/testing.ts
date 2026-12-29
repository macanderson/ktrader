/** For tests only: what the server's log got. */
import { vi } from "vitest"

/** Keeps the log out of the test's output. The answer reads the lines so far. */
export function loggedLines(): () => Record<string, unknown>[] {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined)
  return () =>
    log.mock.calls.map(
      ([line]) => JSON.parse(String(line)) as Record<string, unknown>
    )
}
