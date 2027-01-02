/** What the panel asks of the server. Every failure comes back as a sentence for the owner. */
import { readEvents } from "@ktrader/agent/sse"

import type { TurnAsked, TurnSent } from "./conversation"
import type {
  AgentSettingsAsked,
  AgentSettingsShown,
  TestShown,
} from "./provider"

const TURN = "/api/agent/turn"
const SETTINGS = "/api/agent/settings"
const UNREACHABLE =
  "ktrader's server did not answer. Check your connection and try again."

export class AgentProblem extends Error {}

/** The answer, or an error with the sentence that the server gave. */
export async function ask(path: string, init: RequestInit): Promise<Response> {
  let answer: Response
  try {
    answer = await fetch(path, init)
  } catch (error) {
    if (init.signal?.aborted) throw error
    throw new AgentProblem(UNREACHABLE)
  }
  if (answer.ok) return answer
  const body = (await answer.json().catch(() => null)) as {
    error?: unknown
  } | null
  throw new AgentProblem(
    typeof body?.error === "string" ? body.error : UNREACHABLE
  )
}

export const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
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

/** Sends a message and hands on what comes back, as it comes. */
export async function sendMessage(
  asked: TurnAsked,
  receive: (sent: TurnSent) => void,
  signal: AbortSignal
): Promise<void> {
  const answer = await ask(TURN, post(asked, signal))
  let hasEnded = false
  if (answer.body)
    try {
      for await (const { data } of readEvents(answer.body)) {
        const sent = JSON.parse(data) as TurnSent
        hasEnded = sent.type === "end"
        receive(sent)
      }
    } catch (error) {
      if (signal.aborted) throw error
    }
  if (!hasEnded)
    throw new AgentProblem(
      "The connection ended in the middle of the answer. Send the message again."
    )
}
