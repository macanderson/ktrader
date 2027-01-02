/**
 * Keeps the memory of the packages' models (`package-memory.ts`): answers a model that
 * `wants` its memory, has the package make a newer one when it is due
 * (`ContractType.memory`), and saves what a model hands back.
 *
 * It runs in a thread of its own (`package-memory-main.ts`), which trades nothing and gives
 * no odds. One document for each contract type and version of its model, so the memory of one
 * version is never given to another, and a version that is tried out does not disturb the
 * one that trades.
 */
import { gunzipSync, gzipSync } from "node:zlib"

import type { Registry } from "@ktrader/contracts/registry"
import type { ContractType } from "@ktrader/core/platform/contract-type"
import type { MadeMemory, MemorySource } from "@ktrader/core/platform/memory"
import type { DocumentStore } from "@ktrader/db"
import { isMoment, isText, orNull, shape } from "@ktrader/db/check"
import type { Clock } from "@ktrader/live/clock"

import { inputNews } from "./inputs"
import { reasonOf, sentence } from "./log"
import type { Log } from "./log"
import type { MemoryNews, SaysState } from "./package-memory"
import type { PackageWire } from "./package-odds"

const SECOND = 1_000
const MINUTE = 60 * SECOND
/** What failed is tried again after this long. */
export const TRY_AGAIN_MS = MINUTE
/** The next look at a memory comes at the latest after this long: a machine can sleep, and another process can have made a newer one. */
const LOOK_AGAIN_MS = 60 * MINUTE
/** JSON has no Infinity. */
const LATEST_MS = 7 * 24 * 60 * MINUTE
/** A state that a model hands back can be this much older than the moment at which it arrives. */
const STATE_AGE_MS = 5 * MINUTE

/** What is saved of one version of one model. */
interface SavedMemory {
  contractTypeId: string
  modelVersion: string
  savedTs: number
  made: MadeMemory
}

const isAny = (value: unknown): value is unknown => value !== undefined
const isSaved = shape<SavedMemory>({
  contractTypeId: isText,
  modelVersion: isText,
  savedTs: isMoment,
  made: shape<MadeMemory>({
    memory: isAny,
    kept: isAny,
    sinceTs: isMoment,
    nextTs: isMoment,
    problem: orNull(isText),
  }),
})

/** Private: it holds what a model has learned. No tenant may read it (`packages/db/src/tenant-documents.ts`). */
export const memoryDocument = ({
  id,
  modelVersion,
}: Pick<ContractType, "id" | "modelVersion">): string =>
  `memories/${id}/${modelVersion}.json.gz`

/** Null when nothing was ever saved. A damaged one throws: what was learned over weeks is not to be written over. */
async function readMemory(
  store: DocumentStore,
  type: ContractType
): Promise<SavedMemory | null> {
  const name = memoryDocument(type)
  const found = await store.read(name)
  if (!found) return null
  let saved: unknown = null
  try {
    saved = JSON.parse(gunzipSync(found.body).toString("utf8"))
  } catch {
    // Said below.
  }
  const { id, modelVersion } = type
  if (
    !isSaved(saved) ||
    saved.contractTypeId !== id ||
    saved.modelVersion !== modelVersion
  )
    throw new Error(`The document ${name} is damaged.`)
  return saved
}

interface Kept {
  type: ContractType
  /** A model waits for its memory and for the readings since it was made. */
  isWanted: boolean
  /** `savedTs` of the memory that was sent last. */
  sentTs: number | null
  /** One step after the other: a memory is never made twice at once. */
  work: Promise<void>
  isQueued: boolean
  cancel: () => void
  tell: ReturnType<typeof inputNews>
}

export interface KeeperOptions {
  registry: Pick<Registry, "contractType">
  wire: PackageWire<MemoryNews>
  store: DocumentStore
  source: MemorySource
  clock: Clock
  log: Log
}

export interface MemoryKeeper {
  hear: (news: MemoryNews) => void
  stop: () => void
}

/** Does nothing before a model wants its memory. From then on it is kept new, whether or not somebody asks again. */
export function keepMemories({
  registry,
  wire,
  store,
  source,
  clock,
  log,
}: KeeperOptions): MemoryKeeper {
  const kept = new Map<string, Kept>()
  let isStopped = false

  const save = async (
    { id, modelVersion }: ContractType,
    made: MadeMemory
  ): Promise<SavedMemory> => {
    const text = JSON.stringify({
      ...{ contractTypeId: id, modelVersion, savedTs: clock.now(), made },
    })
    // As it will be read after a restart, so that the model is told the same now and then.
    const saved: unknown = JSON.parse(text)
    if (!isSaved(saved))
      throw new Error(
        "The package made a memory that is not as `MadeMemory` says."
      )
    await store.write(memoryDocument({ id, modelVersion }), gzipSync(text))
    return saved
  }

  /** The newest memory, which another process may have made, and why there is no newer one. */
  const newest = async (
    type: ContractType
  ): Promise<{ saved: SavedMemory | null; failed: string | null }> => {
    const saved = await readMemory(store, type)
    const now = clock.now()
    if (!type.memory || (saved && saved.made.nextTs > now))
      return { saved, failed: null }
    try {
      const made = await type.memory.make(saved?.made ?? null, source, now)
      const whole = {
        ...made,
        ...{ memory: made.memory ?? null, kept: made.kept ?? null },
        nextTs: Math.min(made.nextTs, now + LATEST_MS),
      }
      return { saved: await save(type, whole), failed: null }
    } catch (error) {
      // The last one is better than none: its model knows how old it is.
      return { saved, failed: sentence(reasonOf(error)) }
    }
  }

  /** What a model missed while it did not run, of all its underlyings in order. */
  const missed = async (
    { underlyings = [] }: ContractType,
    sinceTs: number
  ): Promise<Awaited<ReturnType<MemorySource["readings"]>>> => {
    const all = []
    for (const id of underlyings)
      for (const event of await source.readings(id, sinceTs)) all.push(event)
    return all.sort((a, b) => a.tick.ts - b.tick.ts)
  }

  const bring = async (one: Kept): Promise<void> => {
    const { type } = one
    let nextTs = Infinity
    try {
      const { saved, failed } = await newest(type)
      if (failed !== null) nextTs = clock.now() + TRY_AGAIN_MS
      else if (saved && type.memory) nextTs = saved.made.nextTs
      const isNew = saved !== null && saved.savedTs !== one.sentTs
      if (saved && saved.made.memory !== null && (isNew || one.isWanted)) {
        const { memory, sinceTs } = saved.made
        // One that runs has heard them, and would be made anew for nothing.
        const readings = one.isWanted ? await missed(type, sinceTs) : []
        const { id: contractTypeId, modelVersion } = type
        wire.post({
          ...{ kind: "memory", contractTypeId, modelVersion, memory, readings },
        })
        one.isWanted = false
        one.sentTs = saved.savedTs
      }
      one.tell(
        failed ?? (saved ? saved.made.problem : "Nothing was ever saved."),
        clock.now()
      )
    } catch (error) {
      nextTs = clock.now() + TRY_AGAIN_MS
      one.tell(sentence(reasonOf(error)), clock.now())
    }
    if (isStopped) return
    const wait = Math.max(SECOND, nextTs - clock.now())
    one.cancel()
    one.cancel = clock.after(Math.min(wait, LOOK_AGAIN_MS), () => queue(one))
  }

  const queue = (one: Kept): void => {
    if (one.isQueued || isStopped) return
    one.isQueued = true
    one.work = one.work.then(() => {
      one.isQueued = false
      return bring(one)
    })
  }

  const keep = (
    one: Kept,
    { memory }: Pick<SaysState, "memory">
  ): Promise<void> =>
    (one.work = one.work.then(async () => {
      try {
        const before = await readMemory(store, one.type)
        const now = clock.now()
        const saved = await save(one.type, {
          memory,
          kept: before?.made.kept ?? null,
          sinceTs: now - STATE_AGE_MS,
          nextTs: before?.made.nextTs ?? now,
          problem: null,
        })
        // The model that said so has it.
        one.sentTs = saved.savedTs
      } catch (error) {
        one.tell(`It was not saved. ${sentence(reasonOf(error))}`, clock.now())
      }
    }))

  const keptOf = (news: MemoryNews): Kept | null => {
    const type = registry.contractType(news.contractTypeId)
    if (type?.modelVersion !== news.modelVersion) return null
    const known = kept.get(type.id)
    if (known) return known
    const one: Kept = {
      ...{ type, isWanted: false, sentTs: null, isQueued: false },
      ...{ work: Promise.resolve(), cancel: () => undefined },
      tell: inputNews(log, `The memory of the package for ${type.name}`),
    }
    kept.set(type.id, one)
    return one
  }

  return {
    hear(news) {
      if (news.kind === "memory" || isStopped) return
      const one = keptOf(news)
      if (!one) return
      if (news.kind === "state") {
        void keep(one, news)
        return
      }
      one.isWanted = true
      queue(one)
    },
    stop() {
      isStopped = true
      for (const { cancel } of kept.values()) cancel()
    },
  }
}
