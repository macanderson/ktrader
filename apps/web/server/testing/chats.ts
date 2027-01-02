/** Conversations as `run.ts` leaves them, for tests that ask no model. */
import type { TurnSent } from "../../lib/agent/conversation"
import { type Answer, chatsOf } from "../agent/chats"
import type { Context } from "../capabilities/handler"

export const ended = (
  more: Partial<Extract<TurnSent, { type: "end" }>> = {}
): TurnSent => ({
  ...{ type: "end", ok: true, text: "", costUsd: 0.01, models: ["m"] },
  ...more,
})

/** One message, and its answer as far as it got: without an `end` it still runs. */
export async function saveTalk(
  { tools, viewer }: Context,
  {
    chat,
    turn,
    message,
    events = [{ type: "text", text: `Re: ${message}` }, ended()],
  }: { chat: string; turn: string; message: string; events?: TurnSent[] }
): Promise<void> {
  const chats = chatsOf(tools.store, viewer)
  const key = { chat, turn }
  const asked = { conversation: chat, id: turn, message, history: [] }
  const begun = await chats.begin(asked, tools.now())
  if (!begun.ok || begun.state !== "begun")
    throw new Error("The answer before still runs.")
  const end = events.find((event) => event.type === "end")
  const answer: Answer = {
    ...chats.emptyAnswer(tools.now()),
    ...{ run: "test", runs: 1, events },
    state: !end
      ? "running"
      : end.ok
        ? "done"
        : end.isStopped
          ? "stopped"
          : "failed",
  }
  await chats.replaceAnswer(key, answer, null)
  if (end) await chats.over(key, answer)
}
