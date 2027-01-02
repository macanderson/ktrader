/**
 * What a user started, in the words that it had that day. Once sharing ends they may not read the
 * strategy any more, and their page still has to say what their bot holds.
 */
import type { Micros } from "@ktrader/core"

import type { DocumentStore } from "./blob"
import { isCount, isMoment, isText, shape } from "./check"
import { type JsonDocument, jsonDocument } from "./documents"
import { tenantFolder } from "./tenant-documents"
import type { Viewer } from "./viewer"

export interface SharedStart {
  versionId: string
  ruleHash: string
  name: string
  mostToLose: Micros
  startedTs: number
}

const isStart = shape<SharedStart>({
  versionId: isText,
  ruleHash: isText,
  name: isText,
  mostToLose: isCount,
  startedTs: isMoment,
})

const startOf = (viewer: Viewer): JsonDocument<SharedStart> =>
  jsonDocument(`${tenantFolder("bot", viewer)}shared.json`, (saved) =>
    isStart(saved) ? saved : null
  )

export const saveSharedStart = (
  store: DocumentStore,
  viewer: Viewer,
  start: SharedStart
): Promise<void> => startOf(viewer).save(store, start)

/** Null when this user never started one. */
export const readSharedStart = async (
  store: DocumentStore,
  viewer: Viewer
): Promise<SharedStart | null> => (await startOf(viewer).load(store)).value
