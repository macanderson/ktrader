/**
 * The list of the owner's bots, `bot/<owner>/bots.json`. Nobody who never made a bot has
 * one: then it is `OLD_BOTS`. What the list means is in `@ktrader/core/bots/list`.
 *
 * It also says when the commands of a bot were changed last (`changed`). A process with
 * many bots reads this one document every few seconds, and the commands of a bot only
 * after they changed, so that more bots do not mean more reads.
 *
 * A bot's process from before the list never reads it, and goes on with the two old bots.
 */
import {
  type BotList,
  isBotId,
  type ListedBot,
  OLD_BOTS,
  WHOLE_SHARE,
} from "@ktrader/core/bots/list"

import type { DocumentStore } from "./blob"
import type { BotOwner } from "./bot-owner"
import {
  type Check,
  isId,
  isInteger,
  isMoment,
  isText,
  listOf,
  oneOf,
  orNull,
  recordOf,
  shape,
} from "./check"
import { type JsonDocument, jsonDocument, updateDocument } from "./documents"
import { tenantFolder } from "./tenant-documents"
import type { Viewer } from "./viewer"

export interface SavedBotList {
  bots: BotList
  /** By bot: the revision of its commands after the last change. A bot without an entry was never changed since it is on the list. */
  changed: Readonly<Record<string, number>>
}

const isListId: Check<string> = (value): value is string =>
  typeof value === "string" &&
  (value === "paper" || value === "real" || isBotId(value))

const isWholeShare: Check<number> = (value): value is number =>
  isInteger(value) && value >= 0 && value <= WHOLE_SHARE

/** With fields that a later version adds it still loads: a bot's process can be older than the web app. */
const isList = shape<SavedBotList & { version: 1 }>({
  version: (value): value is 1 => value === 1,
  bots: listOf(
    shape<ListedBot>({
      id: isListId,
      name: isText,
      side: oneOf({ paper: true, real: true }),
      series: orNull(isId),
      share: orNull(isWholeShare),
      version: orNull(isId),
      createdTs: isMoment,
      archivedTs: orNull(isMoment),
    })
  ),
  changed: recordOf(isInteger),
})

const documentOf = (viewer: Viewer): JsonDocument<SavedBotList> =>
  jsonDocument(
    `${tenantFolder("bot", viewer)}bots.json`,
    (saved) => (isList(saved) ? saved : null),
    (list) => ({ ...list, version: 1 })
  )

const NOTHING_MADE: SavedBotList = { bots: OLD_BOTS, changed: {} }

/** Null when the list is damaged. Then nobody can say which bots there are, and whoever runs some goes on with those. Throws when the store does not answer. */
export async function readBotList(
  store: DocumentStore,
  viewer: Viewer
): Promise<SavedBotList | null> {
  const { value, etag } = await documentOf(viewer).load(store)
  return etag === null ? NOTHING_MADE : value
}

/** `change` can run more than once, and gives back the same list to leave it alone. A damaged list is never written over: the bots on it would be lost. */
export async function changeBotList(
  store: DocumentStore,
  viewer: Viewer,
  change: (bots: BotList) => BotList
): Promise<BotList> {
  let result: BotList = OLD_BOTS
  await updateDocument(store, documentOf(viewer), (saved, isDamaged) => {
    if (isDamaged)
      throw new Error(
        "The list of your bots cannot be read. The bots go on. Tell whoever looks after ktrader."
      )
    const before = saved ?? NOTHING_MADE
    result = change(before.bots)
    return result === before.bots ? null : { ...before, bots: result }
  })
  return result
}

/**
 * Says that a bot has new commands. After the commands are written: whoever sees this
 * then reads them. Only for bots of the list: the two old ones are read all the time.
 */
export const noteCommands = async (
  store: DocumentStore,
  owner: BotOwner,
  revision: number
): Promise<void> => {
  const { botId } = owner
  if (botId === undefined) return
  await updateDocument(store, documentOf(owner), (saved, isDamaged) => {
    if (isDamaged) return null
    const { bots, changed } = saved ?? NOTHING_MADE
    if ((changed[botId] ?? -1) >= revision) return null
    return { bots, changed: { ...changed, [botId]: revision } }
  })
}
