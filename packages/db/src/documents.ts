/**
 * What is kept in the document store, under which name and in which shape. The
 * journal's documents are in `journal.ts`.
 *
 * A damaged document never passes for a good one: it reads as null and whoever
 * asked decides what that means. The bot's own documents are in `bot.ts`,
 * `bot-state.ts` and `bot-signals.ts`.
 */
import { createHash } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import {
  type DatasetInfo,
  type KnownEvent,
  type MarketBars,
  type MarketKind,
  type Rule,
} from "@ktrader/core"
import { parseRule } from "@ktrader/core/rules/schema"
import { readRule, ruleToStore } from "@ktrader/core/strategy/upgrade"

import { packBars } from "./bars"
import type { DocumentStore } from "./blob"
import {
  isBoolean,
  type Check,
  isCount,
  isId,
  isInteger,
  isMoment,
  isText,
  listOf,
  oneOf,
  orMissing,
  shape,
} from "./check"

export interface Loaded<T> {
  /** Null when there is no such document, or when it is damaged. */
  value: T | null
  /** Names the version that was read. Null only when there is no such document. */
  etag: string | null
}

export interface JsonDocument<T> {
  load(store: DocumentStore): Promise<Loaded<T>>
  /**
   * Saves `value` while the stored version still is `etag`. Returns the new
   * version, or null when somebody else was first: load again and redo the change.
   */
  replace(
    store: DocumentStore,
    value: T,
    etag: string | null
  ): Promise<string | null>
  /** Saves `value` whatever is there. For documents with a single writer. */
  save(store: DocumentStore, value: T): Promise<void>
}

/**
 * `parse` gets whatever was in the document and answers null when that is not a
 * `T`. `write` answers what goes into the document, for one that leaves parts out.
 */
export function jsonDocument<T>(
  name: string,
  parse: (saved: unknown) => T | null,
  write: (value: T) => unknown = (value) => value
): JsonDocument<T> {
  // JSON would write null for a number that is not finite, and null can mean "no limit".
  const finite = (_key: string, part: unknown): unknown => {
    if (typeof part === "number" && !Number.isFinite(part))
      throw new Error(`refused to save a broken ${name}`)
    return part
  }
  const toJson = (value: T): Uint8Array => {
    const body = new TextEncoder().encode(JSON.stringify(write(value), finite))
    // Better to fail now than to find the document damaged later.
    if (parse(fromJson(body)) === null)
      throw new Error(`refused to save a broken ${name}`)
    return body
  }
  return {
    async load(store) {
      const found = await store.read(name)
      return {
        value: found && parse(fromJson(found.body)),
        etag: found?.etag ?? null,
      }
    },
    replace: async (store, value, etag) =>
      store.compareAndSwap(name, toJson(value), etag),
    async save(store, value) {
      await store.write(name, toJson(value))
    },
  }
}

/** Undefined when it is not JSON at all. */
export function fromJson(body: Uint8Array): unknown {
  try {
    return JSON.parse(new TextDecoder().decode(body))
  } catch {
    return undefined
  }
}

const parseWith =
  <T>(check: Check<T>) =>
  (saved: unknown): T | null =>
    check(saved) ? saved : null

/**
 * Loads, changes and saves until nobody else came in between. `change` can
 * therefore run more than once, even on its own result when an answer got lost
 * on the way. It returns null to leave the document as it is. `isDamaged` tells
 * a document that cannot be read from one that is not there: `saved` is null for both.
 */
export async function updateDocument<T>(
  store: DocumentStore,
  document: JsonDocument<T>,
  change: (saved: T | null, isDamaged: boolean) => T | null
): Promise<void> {
  for (let attempt = 1; attempt <= 20; attempt++) {
    const { value, etag } = await document.load(store)
    const next = change(value, value === null && etag !== null)
    if (next === null) return
    if ((await document.replace(store, next, etag)) !== null) return
    await sleep(Math.random() * 20 * attempt)
  }
  throw new Error("A document kept changing while it was being updated.")
}

/** Core decides what a valid rule is. It also refuses one with parts it does not know. */
export const isRule: Check<Rule> = (value): value is Rule => parseRule(value).ok

/**
 * Part of a stored document, with its rule in the shape of today. A rule that cannot be
 * read becomes null, which `isRule` refuses. Use it before the check of the document.
 */
export function withRuleOfToday(part: unknown): unknown {
  if (typeof part !== "object" || part === null || !("rule" in part))
    return part
  const read = readRule(part.rule)
  return { ...part, rule: read.ok ? read.rule : null }
}

/** The way back: a rule that was read from storage is written as it was there. */
export const withStoredRule = <T extends { rule: Rule }>(
  part: T
): Omit<T, "rule"> & { rule: unknown } => ({
  ...part,
  rule: ruleToStore(part.rule),
})

/** Part of a dataset, small enough to send to a browser in one answer. */
export interface DatasetShard {
  /** Made from the contents. A shard never changes, so a browser may keep it for good. */
  name: string
  markets: number
  /** Epoch ms of the first open and the last close. */
  from: number
  to: number
  bytes: number
  /**
   * Events of these days that are not in the shard, because they had no result when
   * it was saved. Missing for a shard from before this was counted: then nobody knows.
   */
  missingEvents?: number
  /**
   * The scheduled news of these days, as the bots' calendar had it. No event says that
   * none was due. Missing when nobody wrote it down for all of these days, as for every
   * day from before this was saved: then nobody knows.
   */
  events?: KnownEvent[]
}

/**
 * A day without a market. It has no shard. Either it was given up because nothing at all
 * came back for it, or the price of the contracts is not made on it, as on a weekend:
 * `missingEvents` is 0 then.
 */
export interface EmptyDay {
  /** Epoch ms of its first and its last midnight. */
  from: number
  to: number
  /** All events that close on it. */
  missingEvents: number
  /** It could not be read, so nobody knows whether it had markets. */
  isUnread?: boolean
}

export interface DatasetManifest {
  info: DatasetInfo
  /** Oldest first. */
  shards: DatasetShard[]
  /** Oldest first. Missing in a manifest from before these were written down. */
  emptyDays?: EmptyDay[]
  /** Shards only the version before this one had. They go when the next one is published. */
  retired: string[]
}

export const isKnownEvent = shape<KnownEvent>({
  id: isId,
  quietFrom: isMoment,
  quietTo: isMoment,
  knownFrom: isMoment,
  knownTo: orMissing(isMoment),
})

const isManifest = shape<DatasetManifest>({
  info: shape<DatasetInfo>({
    id: isId,
    title: isText,
    kind: oneOf<MarketKind>({
      updown: true,
      above: true,
      range: true,
      other: true,
    }),
    stepMs: isCount,
    markets: isCount,
    from: isMoment,
    to: isMoment,
    lockedFrom: isMoment,
    version: isId,
    bytes: isInteger,
    source: isText,
  }),
  shards: listOf(
    shape<DatasetShard>({
      name: isId,
      markets: isCount,
      from: isMoment,
      to: isMoment,
      bytes: isInteger,
      missingEvents: orMissing(isCount),
      events: orMissing(listOf(isKnownEvent)),
    })
  ),
  emptyDays: orMissing(
    listOf(
      shape<EmptyDay>({
        from: isMoment,
        to: isMoment,
        missingEvents: isCount,
        isUnread: orMissing(isBoolean),
      })
    )
  ),
  retired: listOf(isId),
})

const MANIFESTS = "datasets/manifests/"
const manifestOf = (id: string): JsonDocument<DatasetManifest> =>
  jsonDocument(`${MANIFESTS}${id}.json`, parseWith(isManifest))
/**
 * The days from before a dataset began. They have a list of their own because whoever
 * learns, scores or trades reads the dataset itself, and more days there would change what
 * they do. Only backtests read both (`jobs/kept-days.ts` in packages/live).
 */
const earlierOf = (id: string): JsonDocument<DatasetManifest> =>
  jsonDocument(`datasets/earlier/${id}.json`, parseWith(isManifest))
const shardsOf = (id: string): string => `datasets/shards/${id}/`

const fingerprint = (contents: string | Uint8Array): string =>
  createHash("sha256").update(contents).digest("hex").slice(0, 32)

export const loadDataset = async (
  store: DocumentStore,
  id: string
): Promise<DatasetManifest | null> => (await manifestOf(id).load(store)).value

/** The days from before the dataset began, as far as they were read. Null when there are none yet. */
export const loadEarlierDataset = async (
  store: DocumentStore,
  id: string
): Promise<DatasetManifest | null> => (await earlierOf(id).load(store)).value

export async function listDatasets(
  store: DocumentStore
): Promise<DatasetManifest[]> {
  const names = await namesUnder(store, MANIFESTS)
  const found = await Promise.all(
    names.map((name) => loadDataset(store, name.replace(/\.json$/, "")))
  )
  return found.filter((manifest) => manifest !== null)
}

/**
 * Saves some markets and returns their line for the manifest. Nobody sees them
 * until `publishDataset` lists them, and saving the same markets again changes
 * nothing. Start a new shard at the locked weeks: one that holds any locked market
 * is locked as a whole.
 */
export async function saveShard(
  store: DocumentStore,
  datasetId: string,
  markets: readonly MarketBars[]
): Promise<DatasetShard> {
  if (markets.length === 0) throw new Error("a shard needs at least one market")
  const body = packBars(markets)
  const name = `${fingerprint(body)}.bin`
  await store.write(shardsOf(datasetId) + name, body)
  return {
    name,
    markets: markets.length,
    from: Math.min(...markets.map((market) => market.openTs)),
    to: Math.max(...markets.map((market) => market.closeTs)),
    bytes: body.length,
  }
}

/** What a dataset is, without what its shards say. */
type AboutDataset = Pick<
  DatasetInfo,
  "id" | "title" | "kind" | "stepMs" | "lockedFrom" | "source"
>

const inOrder = (shards: readonly DatasetShard[]): DatasetShard[] =>
  [...new Map(shards.map((s) => [s.name, s])).values()].sort(
    (a, b) => a.from - b.from || a.to - b.to
  )

/** The two lists hold at least one day together. Its times are those of the markets, and of the empty days while there are none. */
function infoOf(
  about: AboutDataset,
  ordered: readonly DatasetShard[],
  emptyDays: readonly EmptyDay[] = []
): DatasetInfo {
  const days = ordered.length > 0 ? ordered : emptyDays
  const total = (of: (shard: DatasetShard) => number): number =>
    ordered.reduce((sum, shard) => sum + of(shard), 0)
  return {
    ...about,
    markets: total((shard) => shard.markets),
    from: Math.min(...days.map(({ from }) => from)),
    to: Math.max(...days.map(({ to }) => to)),
    version: fingerprint(ordered.map(({ name }) => name).join()),
    bytes: total((shard) => shard.bytes),
  }
}

/**
 * Adds days to those from before a dataset began. Two jobs do that at the same time, so
 * each one adds its days to what is there. A day that is there stays as it is: `isSameDay`
 * tells whether two entries are about one day.
 */
export async function addToEarlierDataset(
  store: DocumentStore,
  about: AboutDataset,
  shards: readonly DatasetShard[],
  emptyDays: readonly EmptyDay[],
  isSameDay: (a: { to: number }, b: { to: number }) => boolean
): Promise<void> {
  await updateDocument(store, earlierOf(about.id), (saved, isDamaged) => {
    // Written over, a year of days would be read from Kalshi once more.
    if (isDamaged)
      throw new Error(`The earlier days of ${about.id} cannot be read.`)
    const before = saved ?? { shards: [], emptyDays: [] }
    const known = [...before.shards, ...(before.emptyDays ?? [])]
    const isNew = (one: { to: number }): boolean =>
      !known.some((other) => isSameDay(one, other))
    if (![...shards, ...emptyDays].some(isNew)) return null
    const all = inOrder([...before.shards, ...shards.filter(isNew)])
    const empty = [
      ...(before.emptyDays ?? []),
      ...emptyDays.filter(isNew),
    ].sort((a, b) => a.from - b.from)
    return {
      info: infoOf(about, all, empty),
      shards: all,
      emptyDays: empty,
      retired: [],
    }
  })
}

/**
 * Makes these shards the contents of a dataset, in one step: a browser sees the
 * old set or the new one, never a mixture. The shards of the version before stay
 * until the next publication, so a download that is under way can finish.
 * `emptyDays` are the days between them that have no shard.
 */
export async function publishDataset(
  store: DocumentStore,
  about: AboutDataset,
  shards: readonly DatasetShard[],
  emptyDays: readonly EmptyDay[] = []
): Promise<DatasetManifest> {
  // It would have no first and no last day, and a manifest like that cannot be read back.
  if (shards.length === 0)
    throw new Error(
      `The dataset ${about.id} has no markets, so it was not published. Save at least one shard for it first.`
    )
  const ordered = inOrder(shards)
  const names = ordered.map((shard) => shard.name)
  const stored = new Set(await namesUnder(store, shardsOf(about.id)))
  const gone = names.find((name) => !stored.has(name))
  if (gone) throw new Error(`shard ${gone} is not in the store`)

  const contents = {
    info: infoOf(about, ordered),
    shards: ordered,
    emptyDays: [...emptyDays].sort((a, b) => a.from - b.from),
  }
  let manifest: DatasetManifest = { ...contents, retired: [] }
  let unused: string[] = []
  /** What the last try wrote. Its answer can have been lost: then it is what is stored now, and it is done. */
  let written: string | null = null
  await updateDocument(store, manifestOf(about.id), (saved) => {
    if (saved !== null && JSON.stringify(saved) === written) return null
    const before = saved?.shards.map((shard) => shard.name) ?? []
    const retired = before.filter((name) => !names.includes(name))
    unused = (saved?.retired ?? []).filter(
      (name) => !names.includes(name) && !retired.includes(name)
    )
    manifest = { ...contents, retired }
    written = JSON.stringify(manifest)
    return manifest
  })
  await store.remove(unused.map((name) => shardsOf(about.id) + name))
  return manifest
}

async function namesUnder(
  store: DocumentStore,
  prefix: string
): Promise<string[]> {
  const names: string[] = []
  let next: string | null = null
  do {
    const page = await store.list(prefix, next)
    names.push(...page.documents.map(({ name }) => name.slice(prefix.length)))
    next = page.next
  } while (next !== null)
  return names
}

/** Holds markets a rule may look at only once, after its owner has committed to it. */
export const isLocked = (
  info: DatasetInfo,
  { to }: Pick<DatasetShard, "to">
): boolean => to > info.lockedFrom

/** The packed markets, for `unpackBars`. Null when the shard is gone or damaged: load the manifest again. */
export async function readShard(
  store: DocumentStore,
  { info }: DatasetManifest,
  shard: DatasetShard
): Promise<Uint8Array | null> {
  const found = await store.read(shardsOf(info.id) + shard.name)
  return found && `${fingerprint(found.body)}.bin` === shard.name
    ? found.body
    : null
}
