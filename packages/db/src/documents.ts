/**
 * What is kept in the document store, under which name and in which shape. The
 * journal's documents are in `journal.ts`.
 *
 * A damaged document never passes for a good one: it reads as null and whoever
 * asked decides what that means. For the bot it means "off".
 */
import { createHash } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import {
  type BotControl,
  type BotPlan,
  type BotState,
  type BotStatus,
  type DatasetInfo,
  DEFAULT_LIMITS,
  type MarketBars,
  type MarketKind,
  type Order,
  type OrderStatus,
  type Position,
  type RiskLimits,
  type Rule,
  type RunMode,
  type StopReason,
} from "@ktrader/core"
import { parseRule } from "@ktrader/core/rules/schema"

import { packBars } from "./bars"
import type { DocumentStore } from "./blob"
import {
  type Check,
  exactly,
  isAmount,
  isBoolean,
  isCount,
  isId,
  isInteger,
  isMoment,
  isNumber,
  isPrice,
  isText,
  listOf,
  oneOf,
  orNull,
  shape,
} from "./check"
import type { Viewer } from "./viewer"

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

/** `parse` gets whatever was in the document and answers null when that is not a `T`. */
export function jsonDocument<T>(
  name: string,
  parse: (saved: unknown) => T | null
): JsonDocument<T> {
  const toJson = (value: T): Uint8Array => {
    const body = new TextEncoder().encode(JSON.stringify(value))
    // A number that is not finite becomes null in JSON. Better to fail now than to find the document damaged later.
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
 * on the way. It returns null to leave the document as it is.
 */
export async function updateDocument<T>(
  store: DocumentStore,
  document: JsonDocument<T>,
  change: (saved: T | null) => T | null
): Promise<void> {
  for (let attempt = 1; attempt <= 20; attempt++) {
    const { value, etag } = await document.load(store)
    const next = change(value)
    if (next === null) return
    if ((await document.replace(store, next, etag)) !== null) return
    await sleep(Math.random() * 20 * attempt)
  }
  throw new Error("A document kept changing while it was being updated.")
}

const isMode = oneOf<RunMode>({ paper: true, demo: true, live: true })
/** Core decides what a valid rule is. It also refuses one with parts it does not know. */
export const isRule: Check<Rule> = (value): value is Rule => parseRule(value).ok

const isLimits = exactly<RiskLimits>({
  maxOrderContracts: isAmount,
  maxMarketLoss: isAmount,
  maxOpenLoss: isAmount,
  maxDailyLoss: isAmount,
  maxTotalLoss: isAmount,
  maxDrawdown: isAmount,
  maxOrdersPerMinute: isAmount,
  maxOpenOrders: isAmount,
  maxQuoteAgeMs: isAmount,
  minSecondsToClose: isAmount,
})

const isRulePlan = exactly<Extract<BotPlan, { kind: "rule" }>>({
  kind: oneOf({ rule: true }),
  rule: isRule,
})
const isPlaybookPlan = exactly<Extract<BotPlan, { kind: "playbook" }>>({
  kind: oneOf({ playbook: true }),
})
const isPlan: Check<BotPlan> = (value): value is BotPlan =>
  isRulePlan(value) || isPlaybookPlan(value)

const isControl = exactly<BotControl>({
  revision: isInteger,
  updatedTs: isMoment,
  enabled: isBoolean,
  mode: isMode,
  plan: orNull(isPlan),
  limits: isLimits,
  armedUntil: isMoment,
  flattenOnStop: isBoolean,
})

/** A new one every time: nobody can turn "off" into something else by changing what they were given. */
const off = (): BotControl => ({
  revision: 0,
  updatedTs: 0,
  enabled: false,
  mode: "paper",
  plan: null,
  limits: { ...DEFAULT_LIMITS },
  armedUntil: 0,
  flattenOnStop: false,
})

const controlOf = ({ userId }: Viewer): JsonDocument<BotControl> =>
  jsonDocument(`bot/${userId}/control.json`, parseWith(isControl))

export interface ControlReading {
  /** Whenever there is a problem this says "off", on paper and without a plan. */
  control: BotControl
  problem: "missing" | "damaged" | "unreachable" | null
}

/** Never throws: whatever goes wrong, the answer is "off". */
export async function readBotControl(
  store: DocumentStore,
  viewer: Viewer
): Promise<ControlReading> {
  try {
    const { value, etag } = await controlOf(viewer).load(store)
    if (value) return { control: value, problem: null }
    return { control: off(), problem: etag === null ? "missing" : "damaged" }
  } catch {
    return { control: off(), problem: "unreachable" }
  }
}

/**
 * The page and the bot both change this document, and neither may undo what the
 * other just did. So `change` gets the newest version, may be asked again when
 * that changes in between, and returns null to leave it alone. Starts from "off"
 * when there is no usable document.
 */
export async function changeBotControl(
  store: DocumentStore,
  viewer: Viewer,
  now: number,
  change: (
    current: BotControl
  ) => Partial<Omit<BotControl, "revision" | "updatedTs">> | null
): Promise<void> {
  await updateDocument(store, controlOf(viewer), (saved) => {
    const current = saved ?? off()
    const changes = change(current)
    if (!changes) return null
    // Never repeats, not even after a damaged document made the count start over.
    const revision = Math.max(current.revision + 1, now)
    return { ...current, ...changes, revision, updatedTs: now }
  })
}

const isStatus = shape<BotStatus>({
  runId: orNull(isId),
  heartbeatTs: isMoment,
  revision: isInteger,
  mode: isMode,
  state: oneOf<BotState>({
    off: true,
    starting: true,
    running: true,
    stopping: true,
    halted: true,
  }),
  stopReason: orNull(
    oneOf<StopReason>({
      stopped_by_owner: true,
      daily_loss: true,
      total_loss: true,
      drawdown: true,
      stale_data: true,
      too_many_errors: true,
      unknown_order: true,
      position_mismatch: true,
      expired: true,
      shutdown: true,
    })
  ),
  note: isText,
  liveAllowed: isBoolean,
  limits: isLimits,
  cash: isInteger,
  atRisk: isInteger,
  pnlToday: isInteger,
  pnlTotal: isInteger,
  feesTotal: isInteger,
  openOrders: listOf(
    shape<Order>({
      clientId: isId,
      ticker: isId,
      book: oneOf({ bid: true, ask: true }),
      price: isPrice,
      qty: isInteger,
      tif: oneOf({ ioc: true, gtc: true }),
      postOnly: isBoolean,
      reduceOnly: isBoolean,
      expiresTs: orNull(isMoment),
      reason: isText,
      orderId: orNull(isId),
      status: oneOf<OrderStatus>({
        pending: true,
        resting: true,
        filled: true,
        canceled: true,
        rejected: true,
        unknown: true,
      }),
      filledQty: isInteger,
      avgPrice: orNull(isNumber),
      fees: isInteger,
      createdTs: isMoment,
      updatedTs: isMoment,
      error: orNull(isText),
    })
  ),
  positions: listOf(
    shape<Position>({
      ticker: isId,
      qty: isInteger,
      cost: isInteger,
      realized: isInteger,
      fees: isInteger,
    })
  ),
})

const statusOf = ({ userId }: Viewer): JsonDocument<BotStatus> =>
  jsonDocument(`bot/${userId}/status.json`, parseWith(isStatus))

/** Only the bot calls this. */
export const writeBotStatus = (
  store: DocumentStore,
  viewer: Viewer,
  status: BotStatus
): Promise<void> => statusOf(viewer).save(store, status)

/** Null when the bot has never run, or left something unreadable. */
export const readBotStatus = async (
  store: DocumentStore,
  viewer: Viewer
): Promise<BotStatus | null> => (await statusOf(viewer).load(store)).value

/** Part of a dataset, small enough to send to a browser in one answer. */
export interface DatasetShard {
  /** Made from the contents. A shard never changes, so a browser may keep it for good. */
  name: string
  markets: number
  /** Epoch ms of the first open and the last close. */
  from: number
  to: number
  bytes: number
}

export interface DatasetManifest {
  info: DatasetInfo
  /** Oldest first. */
  shards: DatasetShard[]
  /** Shards only the version before this one had. They go when the next one is published. */
  retired: string[]
}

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
    })
  ),
  retired: listOf(isId),
})

const MANIFESTS = "datasets/manifests/"
const manifestOf = (id: string): JsonDocument<DatasetManifest> =>
  jsonDocument(`${MANIFESTS}${id}.json`, parseWith(isManifest))
const shardsOf = (id: string): string => `datasets/shards/${id}/`

const fingerprint = (contents: string | Uint8Array): string =>
  createHash("sha256").update(contents).digest("hex").slice(0, 32)

export const loadDataset = async (
  store: DocumentStore,
  id: string
): Promise<DatasetManifest | null> => (await manifestOf(id).load(store)).value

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

/**
 * Makes these shards the contents of a dataset, in one step: a browser sees the
 * old set or the new one, never a mixture. The shards of the version before stay
 * until the next publication, so a download that is under way can finish.
 */
export async function publishDataset(
  store: DocumentStore,
  about: Pick<
    DatasetInfo,
    "id" | "title" | "kind" | "stepMs" | "lockedFrom" | "source"
  >,
  shards: readonly DatasetShard[]
): Promise<DatasetManifest> {
  const ordered = [...new Map(shards.map((s) => [s.name, s])).values()].sort(
    (a, b) => a.from - b.from || a.to - b.to
  )
  const names = ordered.map((shard) => shard.name)
  const stored = new Set(await namesUnder(store, shardsOf(about.id)))
  const gone = names.find((name) => !stored.has(name))
  if (gone) throw new Error(`shard ${gone} is not in the store`)

  const total = (of: (shard: DatasetShard) => number): number =>
    ordered.reduce((sum, shard) => sum + of(shard), 0)
  const info: DatasetInfo = {
    ...about,
    markets: total((shard) => shard.markets),
    from: Math.min(...ordered.map((shard) => shard.from)),
    to: Math.max(...ordered.map((shard) => shard.to)),
    version: fingerprint(names.join()),
    bytes: total((shard) => shard.bytes),
  }

  let manifest: DatasetManifest = { info, shards: ordered, retired: [] }
  let unused: string[] = []
  await updateDocument(store, manifestOf(about.id), (saved) => {
    const before = saved?.shards.map((shard) => shard.name) ?? []
    const retired = before.filter((name) => !names.includes(name))
    unused = (saved?.retired ?? []).filter(
      (name) => !names.includes(name) && !retired.includes(name)
    )
    manifest = { info, shards: ordered, retired }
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
export const isLocked = (info: DatasetInfo, shard: DatasetShard): boolean =>
  shard.to > info.lockedFrom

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
