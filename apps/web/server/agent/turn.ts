/**
 * One message of the owner. First the message is read as an answer to a card, by plain
 * code and by no model (`@ktrader/capabilities/yes`). Then the model goes on, with tools
 * that can read and ask and with none that can approve.
 */
import { gradeFor, type Offer } from "@ktrader/agent/models"
import type { AskModel } from "@ktrader/agent/openrouter"
import { ModelError } from "@ktrader/agent/openrouter"
import { type Stella, StellaError } from "@ktrader/agent/stella"
import { runTurn, type Tool, type ToolAnswer } from "@ktrader/agent/turn"
import type { Message } from "@ktrader/agent/wire"
import { stateAt } from "@ktrader/capabilities/approval"
import type { Chart } from "@ktrader/capabilities/chart"
import {
  CAPABILITIES,
  isCapabilityName,
  listAll,
} from "@ktrader/capabilities/registry"
import { readAnswer } from "@ktrader/capabilities/yes"

import { approve, refuseIt } from "../capabilities/approve"
import type { Context } from "../capabilities/handler"
import { forModel, invoke } from "../capabilities/invoke"
import { readApprovals } from "../capabilities/store"
import { logError } from "../log"

import type { Said, TurnAsked, TurnSent } from "./conversation"
import { PROMPT } from "./prompt"

export interface Parts {
  stella: Stella
  ask: AskModel
  offers(): Promise<readonly Offer[]>
  limitUsd: number
  send(event: TurnSent): void
  signal: AbortSignal
}

const TOOLS: readonly Tool[] = listAll().map(
  ({ name, description, input, effect }) => ({
    name,
    description,
    input,
    readOnly: effect === "read",
  })
)

const reported = (text: string): string => `[ktrader: ${text}]`

const messageOf = ({ role, text }: Said): Message =>
  role === "agent"
    ? { role: "assistant", content: text }
    : { role: "user", content: role === "event" ? reported(text) : text }

const NEW_YORK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  dateStyle: "full",
  timeStyle: "short",
})

/**
 * Reads the message as an answer to what waits in this conversation. Only a card that the
 * owner had on the screen counts, and only when it is the one that waits: with two of them
 * a "yes" could mean either. The first message about something never counts, because its
 * card comes after it. Answers with what the model is told about it.
 */
async function answerCards(
  { conversation, message, shown }: TurnAsked,
  context: Context,
  send: Parts["send"]
): Promise<string[]> {
  if (shown.length === 0) return []
  const now = context.tools.now()
  const waiting = (
    await readApprovals(context.tools.store, context.viewer)
  ).filter(
    (one) =>
      one.via === "app" &&
      one.conversation === conversation &&
      stateAt(one, now) === "waiting"
  )
  const [one] = waiting
  if (!one) return []
  if (waiting.length > 1)
    return waiting.some((each) => readAnswer(message, each) !== null)
      ? [
          `${waiting.length} requests wait, so this message approved and declined none of them. The owner has to use the buttons on the cards.`,
        ]
      : []
  if (!shown.includes(one.id)) return []
  const said = readAnswer(message, one)
  if (said === null)
    return [
      `This request still waits for a clear yes or no: "${one.summary}" The message did not approve it.`,
    ]
  const answer =
    said === "yes"
      ? await approve(one.id, "words", context)
      : await refuseIt(one.id, "words", context)
  if (!answer.ok) return [answer.refusal.error]
  const card = answer.value
  send({ type: "approval", approval: card })
  const text = eventOf(card)
  send({ type: "event", text })
  return [text]
}

/** What came of a card, for the history. The panel says the same after a click. */
export function eventOf({
  state,
  summary,
  outcome,
}: {
  state: string
  summary: string
  outcome: string | null
}): string {
  if (state === "declined") return `The owner declined: "${summary}"`
  return state === "done"
    ? `The owner approved: "${summary}" It was carried out. ${outcome ?? ""}`.trim()
    : `The owner approved: "${summary}" It was not carried out. ${outcome ?? ""}`.trim()
}

export async function answerMessage(
  asked: TurnAsked,
  context: Context,
  { stella, ask, offers, limitUsd, send, signal }: Parts
): Promise<void> {
  const facts = await answerCards(asked, context, send)
  const asker = {
    ...context,
    via: "app",
    conversation: asked.conversation,
  } as const

  async function callTool(name: string, input: unknown): Promise<ToolAnswer> {
    try {
      const answer = await invoke(name, input, asker)
      if (!answer.ok)
        return {
          ok: false,
          text: answer.refusal.error,
          misused: answer.refusal.reason === "bad_input",
        }
      const outcome = answer.value
      if (outcome.kind === "asked")
        send({ type: "approval", approval: outcome.approval })
      else if (name === "chart_draw")
        send({ type: "chart", chart: outcome.value as Chart })
      return { ok: true, text: forModel(name, outcome) }
    } catch (error) {
      logError(`answering the agent's ${name}`, error)
      return { ok: false, text: "The storage or Kalshi did not answer." }
    }
  }

  const titles = (name: string): string =>
    isCapabilityName(name) ? CAPABILITIES[name].title : name
  const time = `It is ${NEW_YORK.format(context.tools.now())} in New York.`
  try {
    const end = await runTurn({
      stella,
      ask,
      offers: await offers(),
      grade: gradeFor(asked.message),
      messages: [
        { role: "system", content: PROMPT },
        ...asked.history.map(messageOf),
        {
          role: "user",
          content: [asked.message, ...[time, ...facts].map(reported)].join(
            "\n\n"
          ),
        },
      ],
      tools: TOOLS,
      callTool,
      emit(event) {
        if (event.type === "tool") {
          const { id, name, state } = event
          send({ type: "tool", id, title: titles(name), state })
        } else send(event)
      },
      signal,
      limitUsd,
    })
    const { ok, costUsd, models } = end
    console.log(JSON.stringify({ event: "agent_turn", ok, costUsd, models }))
    send({ type: "end", ...end })
  } catch (error) {
    if (signal.aborted) return
    logError("answering a message to the agent", error)
    send({
      type: "end",
      ok: false,
      text:
        error instanceof StellaError || error instanceof ModelError
          ? error.message
          : "The agent stopped in the middle. Send the message again.",
      costUsd: 0,
      models: [],
    })
  }
}
