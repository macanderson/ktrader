/**
 * `bot/<owner>/release.json`: which version of the bot trades on the server, which one
 * is ready, and what came of the last move. There is one for both bots, because one
 * process runs them.
 *
 * The server writes what it finds, and the page writes the owner's click. Every change
 * is a compare-and-swap, so neither loses what the other wrote. A damaged document
 * reads as none, and the server's next look writes a new one.
 */
import type {
  BotMove,
  BotRelease,
  BotVersion,
  PicksOn,
  ReadyVersion,
  StrategyPicks,
} from "@ktrader/core/release"

import type { DocumentStore } from "./blob"
import {
  type Check,
  isCount,
  isId,
  isMoment,
  isText,
  listOf,
  oneOf,
  orMissing,
  orNull,
  recordOf,
  shape,
} from "./check"
import { type JsonDocument, jsonDocument, updateDocument } from "./documents"
import { tenantFolder } from "./tenant-documents"
import type { Viewer } from "./viewer"

/** 40 hexadecimal digits. */
export const isCommit: Check<string> = (value): value is string =>
  typeof value === "string" && /^[0-9a-f]{40}$/.test(value)

export const isStrategyPicks = shape<StrategyPicks>({
  paper: orNull(isId),
  real: orNull(isId),
})

const isPicksOn = shape<PicksOn>({
  paper: orMissing(isText),
  real: orMissing(isText),
})

const isVersion = shape<BotVersion>({
  commit: isCommit,
  ts: isMoment,
  package: orMissing(isText),
})

const isRelease = shape<BotRelease>({
  checkedTs: isMoment,
  current: isVersion,
  ready: orNull(
    shape<ReadyVersion>({
      commit: isCommit,
      ts: isMoment,
      package: orMissing(isText),
      readyTs: isMoment,
      changes: listOf(isText),
      count: isCount,
    })
  ),
  previous: orNull(isVersion),
  strategies: recordOf(listOf(isId)),
  settings: orMissing(recordOf(listOf(isId))),
  move: orNull(
    shape<BotMove>({
      id: isId,
      commit: isCommit,
      package: orMissing(orNull(isText)),
      strategies: isStrategyPicks,
      onPlan: orMissing(isPicksOn),
      askedTs: isMoment,
      state: oneOf({ asked: true, moving: true, done: true, failed: true }),
      ts: isMoment,
      problem: orNull(isText),
    })
  ),
  problem: orNull(isText),
})

const documentOf = (viewer: Viewer): JsonDocument<BotRelease> =>
  jsonDocument(`${tenantFolder("bot", viewer)}release.json`, (saved) =>
    isRelease(saved) ? saved : null
  )

/** Null while no server has written one, or when it cannot be read as one. */
export const readBotRelease = async (
  store: DocumentStore,
  viewer: Viewer
): Promise<BotRelease | null> => (await documentOf(viewer).load(store)).value

/** `change` can run more than once. It returns null to leave the document as it is. */
export const changeBotRelease = (
  store: DocumentStore,
  viewer: Viewer,
  change: (saved: BotRelease | null) => BotRelease | null
): Promise<void> => updateDocument(store, documentOf(viewer), change)
