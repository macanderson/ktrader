/**
 * What is kept of the shepherd, for each account in file storage below
 * `agent/<account>/shepherd/`:
 *
 * - `state.json`: what woke it and is over, and the wake that is open (`wake.ts`).
 * - `wakes/`: one document for each wake, never removed. A change that it made stands in the
 *   log of changes (`../capabilities/store.ts`), with the wake's id as its conversation.
 *
 * Only the job writes here, one run at a time (its lease).
 */
import type { DocumentStore, Viewer } from "@ktrader/db"
import { tenantFolder } from "@ktrader/db/tenant-documents"
import {
  type Check,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isMoment,
  isText,
  listOf,
  orMissing,
  orNull,
  shape,
} from "@ktrader/db/check"
import { jsonDocument, type JsonDocument } from "@ktrader/db/documents"

import { isNewestFirst, newestFirst } from "../newest-first"
import { toJson } from "../secrets"

import {
  ended,
  NEVER_AWAKE,
  type ShepherdState,
  type WaitingTicket,
  type WakeProblem,
  type WatchAlarm,
  type WhyAwake,
} from "./wake"

/** One question to a capability, and what came back. */
export interface AskedTool {
  capability: string
  /** As it was sent. */
  input: unknown
  ok: boolean
}
export interface BriefPart extends AskedTool {
  /** The answer as a model reads it, or why there is none. */
  text: string
}

export interface ShepherdWake {
  id: string
  startedTs: number
  /** Null while it goes on, and for one that was cut off. */
  endedTs: number | null
  why: WhyAwake
  /** Which wake for the same reasons this is. The first is 1. */
  tries: number
  /** What it knew when it began. */
  brief: BriefPart[]
  /** What it asked for after that, in order. */
  asked: AskedTool[]
  /** Its last words. Null when it came to none. */
  report: string | null
  /** Why it did not end well. Null when it did, and while it goes on. */
  problem: WakeProblem | null
  /**
   * What the models took. Null when nobody knows: while it goes on, for one that was cut off,
   * and when nobody said it of one answer.
   */
  costUsd: number | null
  /** What of it counted against the limit of a wake. Null while it goes on, and for one that was cut off. */
  countedUsd: number | null
  models: string[]
}

const isAnything: Check<unknown> = (_value): _value is unknown => true
const askedTool = {
  capability: isId,
  input: isAnything,
  ok: isBoolean,
}

const isState = shape<ShepherdState>({
  over: listOf(shape({ reason: isId, ts: isMoment })),
  open: orNull(
    shape({ wake: isId, reasons: listOf(isId), tries: isCount, ts: isMoment })
  ),
  problem: orNull(isText),
})

const isWake = shape<ShepherdWake>({
  id: isId,
  startedTs: isMoment,
  endedTs: orNull(isMoment),
  why: shape<WhyAwake>({
    day: orNull(isId),
    alarms: listOf(
      shape<WatchAlarm>({
        id: isId,
        ts: isMoment,
        title: isText,
        text: isText,
      })
    ),
    research: orMissing(isText),
    ticket: orMissing(shape<WaitingTicket>({ id: isId, run: isCount })),
  }),
  tries: isCount,
  brief: listOf(shape<BriefPart>({ ...askedTool, text: isText })),
  asked: listOf(shape<AskedTool>(askedTool)),
  report: orNull(isText),
  problem: orNull(shape<WakeProblem>({ text: isText, again: isBoolean })),
  costUsd: orNull(isAmount),
  countedUsd: orNull(isAmount),
  models: listOf(isId),
})

const folderOf = (viewer: Viewer): string =>
  `${tenantFolder("agent", viewer)}shepherd/`
const wakesOf = (viewer: Viewer): string => `${folderOf(viewer)}wakes/`

const stateOf = (viewer: Viewer): JsonDocument<ShepherdState> =>
  jsonDocument(`${folderOf(viewer)}state.json`, (saved) =>
    isState(saved) ? saved : null
  )
const wakeNamed = (viewer: Viewer, name: string): JsonDocument<ShepherdWake> =>
  jsonDocument(`${wakesOf(viewer)}${name}.json`, (saved) =>
    isWake(saved) ? saved : null
  )

/**
 * How the wake that is open ended stands in its own document only, and is worked out here.
 * With a second write for it, a wake whose second write failed would be woken and paid again.
 *
 * A state that is damaged counts as none. The shepherd then wakes once more for the same
 * day, and the state is whole again.
 */
export async function readShepherdState(
  store: DocumentStore,
  viewer: Viewer
): Promise<ShepherdState> {
  const state = (await stateOf(viewer).load(store)).value ?? NEVER_AWAKE
  if (!state.open) return state
  const wake = await readWake(
    store,
    viewer,
    newestFirst(state.open.ts, state.open.wake)
  )
  return wake && wake.endedTs !== null
    ? ended(state, wake.problem, wake.endedTs)
    : state
}

/** For the start of a wake: `begun` of what `readShepherdState` says. */
export const saveShepherdState = (
  store: DocumentStore,
  viewer: Viewer,
  state: ShepherdState
): Promise<void> => stateOf(viewer).save(store, state)

export const saveWake = (
  store: DocumentStore,
  viewer: Viewer,
  wake: ShepherdWake
): Promise<void> =>
  wakeNamed(viewer, newestFirst(wake.startedTs, wake.id)).save(
    store,
    // The words of a model or of a library are in it, and they can name what is secret.
    JSON.parse(toJson(wake)) as ShepherdWake
  )

/** The wake with this name in a `WakesPage`. Null when there is none, or it cannot be read. */
export const readWake = async (
  store: DocumentStore,
  viewer: Viewer,
  name: string
): Promise<ShepherdWake | null> =>
  isNewestFirst(name) ? (await wakeNamed(viewer, name).load(store)).value : null

export interface WakesPage {
  /** Newest first. Null in the place of a wake that cannot be read. */
  wakes: { name: string; wake: ShepherdWake | null }[]
  /** Ask with this as `before` for the older ones. Null when there are none. */
  older: string | null
}

/** The newest `most` wakes, or those before the one that is named `before`. */
export async function readWakes(
  store: DocumentStore,
  viewer: Viewer,
  { before, most }: { before: string | null; most: number }
): Promise<WakesPage> {
  const folder = wakesOf(viewer)
  const names: string[] = []
  let next: string | null = null
  do {
    const found = await store.list(folder, next)
    for (const document of found.documents) {
      const name = document.name.slice(folder.length).replace(/\.json$/, "")
      if (before === null || name > before) names.push(name)
    }
    next = found.next
  } while (next !== null && names.length <= most)
  const shown = names.slice(0, most)
  return {
    wakes: await Promise.all(
      shown.map(async (name) => ({
        name,
        wake: (await wakeNamed(viewer, name).load(store)).value,
      }))
    ),
    older: names.length > most ? (shown.at(-1) ?? null) : null,
  }
}
