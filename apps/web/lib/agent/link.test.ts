/** How the page reads a short answer. `server/agent/run.test.ts` has the rest, with a server. */
import { expect, it, vi } from "vitest"

import type { ChatSent } from "./conversation"
import { openLink } from "./link"

it("reads the answer that there is no chat to its end", async () => {
  // e2e/agent.e2e.ts cannot tell: Chrome may call such a request cancelled all the same.
  const line = `data: ${JSON.stringify({ type: "none" } satisfies ChatSent)}\n\n`
  const seen: string[] = []
  const body = new ReadableStream<Uint8Array>(
    {
      pull(on) {
        if (seen.length > 0) {
          on.close()
          seen.push("end")
          return
        }
        on.enqueue(new TextEncoder().encode(line))
        seen.push("line")
      },
      cancel: () => void seen.push("left"),
    },
    { highWaterMark: 0 }
  )
  const link = openLink({
    ask: async () => new Response(body),
    thread: { id: "fresh", items: [], isFresh: true },
    keep: () => undefined,
    newId: () => "new",
  })
  link.open()
  await vi.waitFor(() => expect(seen).toHaveLength(2))
  link.close()
  expect(seen).toEqual(["line", "end"])
})
