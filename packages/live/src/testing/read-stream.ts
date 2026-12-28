/** Reads a server-sent event stream the way a browser does, for tests and checks. */
import type { LiveEvent } from "@ktrader/core"

export interface StreamReader {
  /** Every event so far. */
  readonly events: LiveEvent[]
  /** Comment lines so far: the opening one and the heartbeats. */
  readonly comments: string[]
  readonly bytes: number
  /** "open" until the server ends the stream or breaks it off. */
  readonly state: "open" | "ended" | "broken"
  cancel(): Promise<void>
}

export function readStream(stream: ReadableStream<Uint8Array>): StreamReader {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  const events: LiveEvent[] = []
  const comments: string[] = []
  let bytes = 0
  let state: StreamReader["state"] = "open"
  let text = ""

  function take(block: string): void {
    for (const line of block.split("\n")) {
      if (line.startsWith(":")) comments.push(line.slice(1).trim())
      if (line.startsWith("data: "))
        events.push(JSON.parse(line.slice("data: ".length)) as LiveEvent)
    }
  }

  async function run(): Promise<void> {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      text += decoder.decode(value, { stream: true })
      const blocks = text.split("\n\n")
      text = blocks.pop() ?? ""
      blocks.forEach(take)
    }
  }
  void run().then(
    () => (state = "ended"),
    () => (state = "broken")
  )

  return {
    events,
    comments,
    get bytes() {
      return bytes
    },
    get state() {
      return state
    },
    cancel: () => reader.cancel(),
  }
}
