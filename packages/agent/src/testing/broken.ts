/** The body of an answer that breaks off after `text`, as when a connection is lost. */
export function brokenStream(text: string): ReadableStream<Uint8Array> {
  let isSent = false
  return new ReadableStream({
    pull(controller) {
      if (isSent) controller.error(new TypeError("terminated"))
      else controller.enqueue(new TextEncoder().encode(text))
      isSent = true
    },
  })
}
