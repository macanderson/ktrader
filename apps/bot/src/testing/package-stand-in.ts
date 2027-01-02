/**
 * What a test starts in place of the processes of the packages. The name in
 * CONTRACT_PACKAGES says what it does, and one that no role has makes it tell. It speaks with the bot as they do (`package-pipe.ts`).
 */
import { createRegistry } from "@ktrader/contracts/registry"
import { contracts } from "@ktrader/contracts/sample"
import { memoryStore } from "@ktrader/db"
import { systemClock } from "@ktrader/live/clock"

import { MAKING_WIRE } from "../package-bridge"
import { keepMemories } from "../package-keeper"
import type { MemoryNews } from "../package-memory"
import { MEMORY_WIRE, PACKAGE_WIRE } from "../package-odds"
import type { PackageNews } from "../package-odds"
import { botWire, tellBot } from "../package-pipe"

const role = process.env.CONTRACT_PACKAGES ?? ""
const wire = botWire<PackageNews>(PACKAGE_WIRE)
const answer = (problem: string): void => {
  const about = { to: "test", now: 0, minuteTs: null, ticker: "TEST-1" }
  wire.post({ kind: "answer", ...about, says: { problem } })
}
const ask = (roles: Record<string, () => unknown>): void => {
  wire.onNews(({ kind }) => {
    if (kind === "ask") (roles[role] ?? roles.tells)?.()
  })
}

/** Says what it got of the bot's settings, as a memory. */
function tellsAsKeeper(): void {
  const memories = botWire<MemoryNews>(MEMORY_WIRE)
  memories.onNews(({ kind, contractTypeId, modelVersion }) => {
    const about = { contractTypeId, modelVersion, readings: [] }
    if (kind === "wants")
      memories.post({ kind: "memory", ...about, memory: process.env })
  })
}

/** A memory whose `make` never comes back, kept by the real keeper. */
function makesForever(): void {
  const type = contracts.contractTypes[0]
  if (!type) throw new Error("The sample has no contract type.")
  const forever = {
    ...type,
    memory: {
      make: (): never => {
        for (;;);
      },
    },
  }
  const registry = createRegistry([
    { ...contracts, strategies: [], contractTypes: [forever] },
  ])
  const memories = botWire<MemoryNews>(MEMORY_WIRE)
  const keeper = keepMemories({
    ...{ registry, wire: memories, store: memoryStore(), clock: systemClock },
    source: { minutes: nothing, contracts: nothing, readings: nothing },
    log: () => undefined,
    async making(contractTypeId) {
      await tellBot(MAKING_WIRE, { contractTypeId, isDone: false })
      return () => undefined
    },
  })
  memories.onNews(keeper.hear)
}
const nothing = () => Promise.resolve([])

if (role === "makes") makesForever()
if (!["makes", "deaf"].includes(role)) tellsAsKeeper()
if (role !== "makes" && role !== "deaf")
  ask({
    tells: () => answer(JSON.stringify(process.env)),
    // Both ways in which a heap fills up. With the second a thread would take its whole process along.
    lists: () => {
      const kept: number[][] = []
      for (;;) kept.push(Array.from({ length: 100_000 }, Math.random))
    },
    maps: () => {
      const kept = new Map<number, number>()
      for (let key = 0; ; key++) kept.set(key, key + 0.5)
    },
    hangs: () => {
      answer("I hang now.")
      // After the answer is on its way.
      setImmediate(() => {
        for (;;);
      })
    },
    exits: () => process.exit(3),
    // Something of its own keeps it going, as the keeper's next look does.
    waits: () => {
      setInterval(() => undefined, 1_000)
      answer("I wait.")
    },
    garbles: () => wire.post({ kind: "answer" } as never),
    large: () => {
      try {
        answer("x".repeat(40_000_000))
      } catch (error) {
        answer((error as Error).message)
      }
    },
    floods: () => void tellBot(PACKAGE_WIRE, "x".repeat(40_000_000)),
  })
// It reads nothing, and stays until it is ended.
if (role === "deaf") setInterval(() => undefined, 1_000)
