/**
 * Writes an answer down while it is sent to the page: the message first, then the answer every
 * `ALIVE_EVERY_MS` and at its end, and the state of the conversation for the list.
 *
 * A storage that fails costs the record and never the answer: it goes into the log only.
 */
import type { TurnAsked, TurnSent } from "../../lib/agent/conversation"
import { isChatId } from "../../lib/agent/conversation"
import type { Context } from "../capabilities/handler"
import { logError } from "../log"

import { type Ending, sessionBookOf } from "./session-book"
import { ALIVE_EVERY_MS } from "./session-status"
import { packed, type SavedAnswer, transcriptsOf } from "./transcripts"

type Ended = Extract<TurnSent, { type: "end" }>

/** What an answer leaves behind: a question that nobody has answered, a failure, or nothing. */
export function endingOf(events: readonly TurnSent[]): Ending {
  const end = events.findLast((event): event is Ended => event.type === "end")
  if (end === undefined)
    return { status: "failed", note: "The agent stopped in the middle." }
  if (end.isStopped) return { status: "stopped" }
  if (!end.ok) return { status: "failed", note: end.text }
  const question = events.findLast(({ type }) => type === "question")
  return question?.type === "question"
    ? { status: "waiting", note: question.text }
    : { status: "done" }
}

export async function keepingAnswer(
  asked: TurnAsked,
  { tools, viewer }: Pick<Context, "tools" | "viewer">,
  { show, signal }: { show(event: TurnSent): void; signal: AbortSignal },
  answer: (send: (event: TurnSent) => void) => Promise<void>
): Promise<void> {
  const { conversation, message, history, model, effort } = asked
  // Nothing outlives a process that keeps its documents in memory, and an id has to fit a name.
  if (!isChatId(conversation)) return answer(show)
  const turn = asked.id ?? tools.newId()
  const transcripts = transcriptsOf(tools.store, viewer)
  const book = sessionBookOf(tools.store, viewer)
  const events: TurnSent[] = []

  /** One after the other, so that an older part never lies over a newer one. */
  let last: Promise<unknown> = Promise.resolve()
  const write = (work: () => Promise<unknown>): Promise<unknown> =>
    (last = last.then(work).catch((error: unknown) => {
      logError("writing down an answer of the agent", error)
    }))
  const save = (state: SavedAnswer["state"]) =>
    transcripts.saveAnswer(conversation, turn, {
      state,
      aliveTs: tools.now(),
      events: packed(events),
    })

  void write(async () => {
    await transcripts.addMessage(conversation, history, {
      id: turn,
      askedTs: tools.now(),
      message,
      ...(model !== undefined && { model }),
      ...(effort !== undefined && { effort }),
    })
    await book.began(conversation, message, tools.now())
  })
  const beat = setInterval(() => {
    void write(async () => {
      await save("running")
      await book.alive(conversation, tools.now())
    })
  }, ALIVE_EVERY_MS)
  try {
    await answer((event) => {
      events.push(event)
      show(event)
    })
  } finally {
    clearInterval(beat)
    // Whoever stops an answer hangs up. What went wrong because of that is no failure.
    const end = events.findIndex(({ type }) => type === "end")
    const said = events[end]
    if (signal.aborted && !(said?.type === "end" && said.ok)) {
      if (end !== -1) events.splice(end)
      events.push({
        ...{ type: "end", ok: false, text: "", costUsd: null, models: [] },
        isStopped: true,
      })
    }
    const ending = endingOf(events)
    await write(async () => {
      await save(ending.status === "waiting" ? "done" : ending.status)
      await book.ended(conversation, ending, tools.now())
    })
  }
}
