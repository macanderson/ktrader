/** The `data` and `id` of each server-sent event of a body, as they arrive. */
export async function* readEvents(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<{ id: string | null; data: string }> {
  let rest = ""
  let id: string | null = null
  let data: string[] = []
  const decoder = new TextDecoder()
  const reader = body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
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
    // Whoever stops reading early gives the connection back.
    await reader.cancel().catch(() => undefined)
  }
}
