/** Stores that tests can break. */
import { memoryStore } from "@ktrader/db/blob"

import { documentFiles } from "../stores"
import type { FileStore } from "../stores"

export interface TestStore extends FileStore {
  /** While true every call fails, like a disk that is not mounted. */
  down: boolean
  /** While true a stored file reads back damaged. */
  damaging: boolean
  /** How often a file was sent, by name. */
  readonly puts: Map<string, number>
  /** How many calls failed because the store was down. */
  refusals: number
}

/** A store in memory that can be taken down. */
export function testStore(label: string): TestStore {
  const inner = documentFiles(memoryStore())
  const puts = new Map<string, number>()
  const check = (): void => {
    if (!store.down) return
    store.refusals += 1
    throw new Error(`${label} is not reachable`)
  }
  const store: TestStore = {
    kind: "memory",
    label,
    down: false,
    damaging: false,
    puts,
    refusals: 0,
    async putFile(name, path) {
      check()
      puts.set(name, (puts.get(name) ?? 0) + 1)
      await inner.putFile(name, path)
    },
    async put(name, body) {
      check()
      puts.set(name, (puts.get(name) ?? 0) + 1)
      await inner.put(name, body)
    },
    async read(name) {
      check()
      return inner.read(name)
    },
    async checksum(name) {
      check()
      const sum = await inner.checksum(name)
      return sum !== null && store.damaging ? `${sum.slice(0, -1)}x` : sum
    },
    async list(prefix) {
      check()
      return inner.list(prefix)
    },
    async remove(names) {
      check()
      await inner.remove(names)
    },
  }
  return store
}
