/**
 * Puts conversations into the list that are stored and not in it: those from the hours before there
 * was a list, and one whose line was lost when the storage did not answer. It reads the names of
 * all, and only the conversations that are missing.
 */
import type { Context } from "../capabilities/handler"

import { chatsOf } from "./chats"
import { type SessionBook, sessionBookOf } from "./session-book"
import { endingOf } from "./session-status"

const SCAN_EVERY_MS = 24 * 60 * 60_000

/** The list, whole. It looks for missing ones the first time, and then once a day. */
export async function wholeBook({
  tools,
  viewer,
}: Pick<Context, "tools" | "viewer">): Promise<SessionBook> {
  const list = sessionBookOf(tools.store, viewer)
  const book = await list.load()
  const now = tools.now()
  if (book.scannedTs !== undefined && now - book.scannedTs < SCAN_EVERY_MS)
    return book
  const chats = chatsOf(tools.store, viewer)
  for (const id of await chats.listChats()) {
    if (book.chats[id]) continue
    const chat = await chats.loadChat(id)
    if (chat === null) continue
    const { before, turns, from = null } = chat
    const last = turns.at(-1)
    const said = before.find(({ role }) => role === "user")?.text
    await list.add(
      id,
      last?.askedTs ?? now,
      { status: last ? "working" : "done", turn: last?.id ?? null, from },
      said ?? turns[0]?.message ?? ""
    )
    if (!last) continue
    const { value } = await chats.loadAnswer({ chat: id, turn: last.id })
    if (value && value.state !== "running")
      await list.ended(id, last.id, endingOf(value), value.aliveTs)
  }
  await list.scanned(now)
  return list.load()
}
