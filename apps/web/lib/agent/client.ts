/** What the panel asks of the server. Every failure comes back as a sentence for the owner. */
import { readEvents } from "@ktrader/agent/sse"
import type { ApprovalCard } from "@ktrader/capabilities/approval"

import type { TurnAsked, TurnSent } from "./conversation"

const TURN = "/api/agent/turn"
const APPROVALS = "/api/agent/approvals"
const UNREACHABLE =
  "ktrader's server did not answer. Check your connection and try again."

export class AgentProblem extends Error {}

/** The answer, or an error with the sentence that the server gave. */
async function ask(path: string, init: RequestInit): Promise<Response> {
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

const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
  ...(signal && { signal }),
})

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

export const answerApproval = async (
  id: string,
  approves: boolean
): Promise<ApprovalCard> =>
  (await (await ask(APPROVALS, post({ id, approves }))).json()) as ApprovalCard

export const readApprovals = async (): Promise<ApprovalCard[]> =>
  (
    (await (await ask(APPROVALS, { cache: "no-store" })).json()) as {
      approvals: ApprovalCard[]
    }
  ).approvals
