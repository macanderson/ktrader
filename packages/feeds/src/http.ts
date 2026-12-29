/** One careful GET: a time limit, a size limit and errors that a person can read. */

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

/** Says what we are and nothing about who runs this. For the server: a browser sends its own. */
const USER_AGENT = "feedreader/1.0"

/** Sites that refuse a reader that does not say how to reach its owner. Nobody else is told. */
const ASK_FOR_CONTACT: ReadonlySet<string> = new Set(["www.bls.gov"])

/** An address and nothing else: it goes into a header. */
const CONTACT = /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/

/** What we call ourselves at this address. `contact` is the owner's email address, if there is one. */
export function userAgentFor(url: string, contact?: string): string {
  const address = contact?.trim() ?? ""
  return ASK_FOR_CONTACT.has(new URL(url).host) && CONTACT.test(address)
    ? `${USER_AGENT} (${address})`
    : USER_AGENT
}

/** A failure with a message for the page. */
export class SourceError extends Error {
  constructor(
    message: string,
    /** How long the source asked us to stay away. */
    readonly retryAfterMs = 0
  ) {
    super(message)
  }
}

/** The sentence to show for any failure, ours or not. */
export function explain(error: unknown): string {
  return error instanceof SourceError
    ? error.message
    : "The answer could not be read."
}

export interface GetOptions {
  /** The platform's own fetch unless given. */
  fetch?: Fetch
  headers?: Record<string, string>
  maxBytes?: number
}

export interface Answer {
  /** False when the source says nothing changed since the last time. */
  changed: boolean
  body: string
  headers: Headers
}

const TIMEOUT_MS = 8_000

export async function getText(
  url: string,
  {
    fetch = globalThis.fetch,
    headers = {},
    maxBytes = 1_000_000,
  }: GetOptions = {}
): Promise<Answer> {
  try {
    const response = await fetch(url, {
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (response.status === 304)
      return { changed: false, body: "", headers: response.headers }
    if (!response.ok) {
      await response.body?.cancel()
      throw new SourceError(
        `Answered with HTTP ${response.status}.`,
        waitOf(response.headers.get("retry-after"))
      )
    }
    const body = await readBody(response, maxBytes)
    return { changed: true, body, headers: response.headers }
  } catch (error) {
    if (error instanceof SourceError) throw error
    const isTimeout = error instanceof Error && error.name === "TimeoutError"
    throw new SourceError(
      isTimeout ? "No answer within 8 seconds." : "The connection failed."
    )
  }
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ""
  const decoder = new TextDecoder()
  let text = ""
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return text + decoder.decode()
    size += value.byteLength
    if (size > maxBytes) {
      await reader.cancel()
      throw new SourceError("The answer is larger than expected.")
    }
    text += decoder.decode(value, { stream: true })
  }
}

/** `Retry-After` is a number of seconds or a date. */
function waitOf(value: string | null): number {
  if (value === null) return 0
  const ms = /^\d+$/.test(value)
    ? Number(value) * 1_000
    : Date.parse(value) - Date.now()
  return ms > 0 ? ms : 0
}
