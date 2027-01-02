/**
 * The `data` and `id` of each server-sent event of a body, as they arrive, until `signal` aborts.
 *
 * Give the signal that the request was made with. The `fetch` of Node holds its own end of it weakly:
 * once the memory was cleaned up it no longer hears an abort, and a body that is being read stays
 * open for ever. So the reader listens as well.
 */
export async function* readEvents(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal
): AsyncGenerator<{ id: string | null; data: string }> {
  let rest = ""
  let id: string | null = null
  let data: string[] = []
  const decoder = new TextDecoder()
  const reader = body.getReader()
  const leave = (): void =>
    void reader.cancel(signal?.reason).catch(() => undefined)
  signal?.addEventListener("abort", leave, { once: true })
  try {
    for (;;) {
      signal?.throwIfAborted()
      const { done, value } = await reader.read()
      // A reader that was cancelled says `done`, as at the end of a whole answer.
      signal?.throwIfAborted()
      if (done) return
      rest += decoder.decode(value, { stream: true })
      const lines = rest.split("\n")
      rest = lines.pop() ?? ""
      for (const raw of lines) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw
        if (line === "") {
          if (data.length > 0) yield { id, data: data.join("\n") }
          data = []
          id = null
        } else if (line.startsWith("data:"))
          data.push(line.slice(line[5] === " " ? 6 : 5))
        else if (line.startsWith("id:")) id = line.slice(3).trim()
      }
    }
  } finally {
    signal?.removeEventListener("abort", leave)
    // Whoever stops reading early gives the connection back.
    await reader.cancel().catch(() => undefined)
  }
}
