/** What the panel asks of the server. Every failure comes back as a sentence for the owner. */
import { ownerFetch } from "../owner/leave"

import type {
  AgentSettingsAsked,
  AgentSettingsShown,
  TestShown,
} from "./provider"

const SETTINGS = "/api/agent/settings"
const UNREACHABLE =
  "ktrader's server did not answer. Check your connection and try again."

export class AgentProblem extends Error {
  constructor(
    message: string,
    /** Null when no answer came. */
    readonly status: number | null = null,
    /** The word of ktrader's own refusal. Null when something else answered. */
    readonly reason: string | null = null
  ) {
    super(message)
  }
}

/** The answer, or an error with the sentence that the server gave. */
export async function ask(path: string, init: RequestInit): Promise<Response> {
  let answer: Response
  try {
    answer = await ownerFetch(path, init)
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new AgentProblem(UNREACHABLE)
  }
  if (answer.ok) return answer
  const body = (await answer.json().catch(() => null)) as {
    error?: unknown
    reason?: unknown
  } | null
  throw new AgentProblem(
    typeof body?.error === "string" ? body.error : UNREACHABLE,
    answer.status,
    typeof body?.reason === "string" ? body.reason : null
  )
}

export const post = (
  body: unknown,
  signal?: AbortSignal
): RequestInit & { body: string } => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  ...(signal && { signal }),
})

/** What an error says to the owner. One that is not from here is a fault of the page. */
export const wordsOf = (error: unknown): string =>
  error instanceof AgentProblem
    ? error.message
    : "Something went wrong on this page. Load it again."

const answerOf = async <T>(answer: Promise<Response>): Promise<T> =>
  (await (await answer).json()) as T

/** The pages and the servers are updated one after the other, so for some minutes a server can be older. */
async function settingsOf(
  answer: Promise<Response>
): Promise<AgentSettingsShown> {
  const shown = await answerOf<Partial<AgentSettingsShown>>(answer)
  if (!Array.isArray(shown.credentials))
    throw new AgentProblem(
      "ktrader's server is being updated. Try again in a few minutes."
    )
  return shown as AgentSettingsShown
}

export const readAgentSettings = (): Promise<AgentSettingsShown> =>
  settingsOf(ask(SETTINGS, { cache: "no-store" }))

export const changeAgentSettings = (
  asked: Exclude<AgentSettingsAsked, { kind: "test" }>
): Promise<AgentSettingsShown> => settingsOf(ask(SETTINGS, post(asked)))

/** Asks the model of one key for one word, and says what came of it. */
export const testAgentKey = (id: string): Promise<TestShown> =>
  answerOf(
    ask(SETTINGS, post({ kind: "test", id } satisfies AgentSettingsAsked))
  )
