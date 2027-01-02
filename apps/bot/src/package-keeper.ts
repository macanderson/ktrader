/**
 * Keeps the memory of the packages' models (`package-memory.ts`): answers a model that
 * `wants` its memory, has the package make a newer one when it is due
 * (`ContractType.memory`), and saves what a model hands back.
 *
 * It runs in a process of its own (`package-memory-main.ts`), which trades nothing and gives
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
  /** `SaysState.saidTs` of the newest state that was kept. Every memory from then on is that state, was made from it, or was saved later by another process. */
  stateTs?: number
  /** The newest memory while the store has not taken it. The models get it all the same, and the next one is made from it. */
  unsaved: SavedMemory | null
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
  /** Hears that a `make` begins, and with what it gives that it is over: one that never is has to be ended from outside. */
  making?: (contractTypeId: string) => Promise<() => void>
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
  making,
}: KeeperOptions): MemoryKeeper {
  const kept = new Map<string, Kept>()
  let isStopped = false

  /** A memory as it will be read after a restart, so that the model is told the same now and then. */
  const savedOf = (
    { id, modelVersion }: ContractType,
    made: MadeMemory
  ): SavedMemory => {
    const saved: unknown = JSON.parse(
      JSON.stringify({
        ...{ contractTypeId: id, modelVersion, savedTs: clock.now(), made },
      })
    )
    if (!isSaved(saved))
      throw new Error(
        "The package made a memory that is not as `MadeMemory` says."
      )
    return saved
  }

  /** Writes the memory that is not saved yet. Gives why that failed, as a sentence, and then it is tried again with the next look. */
  const save = async (one: Kept): Promise<string | null> => {
    if (!one.unsaved) return null
    try {
      const body = gzipSync(JSON.stringify(one.unsaved))
      await store.write(memoryDocument(one.type), body)
      one.unsaved = null
      return null
    } catch (error) {
      return `It was not saved. ${sentence(reasonOf(error))}`
    }
  }

  /** The newest memory, which another process may have made, and what went wrong on the way to it. */
  const newest = async (
    one: Kept
  ): Promise<{ saved: SavedMemory | null; failed: string | null }> => {
    const { type } = one
    const stored = await readMemory(store, type)
    if (stored && one.unsaved && stored.savedTs > one.unsaved.savedTs)
      one.unsaved = null
    let saved = one.unsaved ?? stored
    const now = clock.now()
    const problems: string[] = []
    if (type.memory && (!saved || saved.made.nextTs <= now)) {
      const isMade = making && (await making(type.id))
      try {
        const made = await type.memory.make(saved?.made ?? null, source, now)
        saved = savedOf(type, {
          ...made,
          ...{ memory: made.memory ?? null, kept: made.kept ?? null },
          nextTs: Math.min(made.nextTs, now + LATEST_MS),
        })
        one.unsaved = saved
      } catch (error) {
        // The last one is better than none: its model knows how old it is.
        problems.push(sentence(reasonOf(error)))
      } finally {
        isMade?.()
      }
    }
    const unsaved = await save(one)
    if (unsaved !== null) problems.push(unsaved)
    return { saved, failed: problems.length > 0 ? problems.join(" ") : null }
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
      const { saved, failed } = await newest(one)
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
          ...(one.stateTs !== undefined && { stateTs: one.stateTs }),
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
    lookIn(one, nextTs - clock.now())
  }

  const lookIn = (one: Kept, ms: number): void => {
    one.cancel()
    if (isStopped) return
    const wait = Math.min(Math.max(SECOND, ms), LOOK_AGAIN_MS)
    one.cancel = clock.after(wait, () => queue(one))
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
    { memory, saidTs }: Pick<SaysState, "memory" | "saidTs">
  ): Promise<void> =>
    (one.work = one.work.then(async () => {
      try {
        const before = one.unsaved ?? (await readMemory(store, one.type))
        const now = clock.now()
        one.unsaved = savedOf(one.type, {
          memory,
          kept: before?.made.kept ?? null,
          sinceTs: now - STATE_AGE_MS,
          nextTs: before?.made.nextTs ?? now,
          problem: null,
        })
        // The model that said so has it.
        one.sentTs = one.unsaved.savedTs
        one.stateTs = saidTs
        const failed = await save(one)
        if (failed === null) return
        one.tell(failed, now)
        lookIn(one, TRY_AGAIN_MS)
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
      ...{
        type,
        isWanted: false,
        isQueued: false,
        sentTs: null,
        unsaved: null,
      },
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
