/** Parts written by hand and stores that can be broken, for tests of the packer. */
import { memoryStore } from "@ktrader/db/blob"
import type { DocumentStore } from "@ktrader/db/blob"

import { HOUR, hourOf, hourStart } from "../../format"
import { packPart, partName } from "../parts"

export interface HandShift {
  id: string
  startedTs: number
  /** Its lines of one stream, in order. */
  lines: readonly string[]
  /** When it wrote a part. The turn of an hour is added by itself. */
  cuts: readonly number[]
  /** When it last heard an order book message. The end of each part unless given. */
  provenTs?: number | null
  /** False for a shift that died: its last part is not marked as the last. */
  ended?: boolean
}

const seenOf = (line: string): number =>
  (JSON.parse(line) as { seenTs: number }).seenTs

/** Writes a shift's parts of one stream into a store, as a shift would have. Returns their names. */
export async function putParts(
  store: DocumentStore,
  stream: string,
  shift: HandShift
): Promise<string[]> {
  const cuts = new Set(shift.cuts)
  const final = Math.max(...shift.cuts)
  for (
    let turn = hourStart(hourOf(shift.startedTs)) + HOUR;
    turn <= final;
    turn += HOUR
  )
    cuts.add(turn - 1)
  const names: string[] = []
  const numbers = new Map<string, number>()
  let fromTs = shift.startedTs - 1
  for (const toTs of [...cuts].sort((a, b) => a - b)) {
    const hour = hourOf(toTs)
    const n = (numbers.get(hour) ?? 0) + 1
    numbers.set(hour, n)
    const name = partName(stream, hour, shift.id, n)
    await store.write(
      name,
      packPart(
        {
          shift: shift.id,
          stream,
          hour,
          n,
          fromTs,
          toTs,
          startedTs: shift.startedTs,
          provenTs: shift.provenTs === undefined ? toTs : shift.provenTs,
          last: toTs === final && shift.ended !== false,
        },
        shift.lines.filter((line) => {
          const seenTs = seenOf(line)
          return seenTs > fromTs && seenTs <= toTs
        })
      )
    )
    names.push(name)
    fromTs = toTs
  }
  return names
}

export interface Breakable extends DocumentStore {
  /** While true every call fails. */
  down: boolean
  /** Writes of these names fail. */
  refuses: (name: string) => boolean
  /** These names read back with a byte changed. */
  damages: (name: string) => boolean
  /** Every name that was written or deleted, in order. */
  readonly written: string[]
  readonly removed: string[]
}

/** A store in memory that can be taken down, can refuse a write and can hand back damaged bytes. */
export function breakable(inner: DocumentStore = memoryStore()): Breakable {
  const check = (): void => {
    if (store.down) throw new Error("the store cannot be reached")
  }
  const store: Breakable = {
    kind: "blob",
    down: false,
    refuses: () => false,
    damages: () => false,
    written: [],
    removed: [],
    async read(name) {
      check()
      const found = await inner.read(name)
      if (!found || !store.damages(name)) return found
      const body = new Uint8Array(found.body)
      body[body.length - 1] = (body.at(-1) ?? 0) ^ 0xff
      return { ...found, body }
    },
    async write(name, body) {
      check()
      if (store.refuses(name)) throw new Error("the store refused the write")
      store.written.push(name)
      return inner.write(name, body)
    },
    async compareAndSwap(name, body, expected) {
      check()
      if (store.refuses(name)) throw new Error("the store refused the write")
      const etag = await inner.compareAndSwap(name, body, expected)
      if (etag !== null) store.written.push(name)
      return etag
    },
    async list(prefix, next) {
      check()
      return inner.list(prefix, next)
    },
    async remove(names) {
      check()
      store.removed.push(...names)
      await inner.remove(names)
    },
  }
  return store
}

/** Every name in a store that starts with `prefix`. */
export async function namesIn(
  store: DocumentStore,
  prefix: string
): Promise<string[]> {
  const names: string[] = []
  for (let next: string | null | undefined; next !== null;) {
    const page = await store.list(prefix, next)
    names.push(...page.documents.map(({ name }) => name))
    next = page.next
  }
  return names.sort()
}
