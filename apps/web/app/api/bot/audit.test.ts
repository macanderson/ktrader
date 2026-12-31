import { DEFAULT_LIMITS } from "@ktrader/core"
import { type DocumentStore, memoryStore, type Viewer } from "@ktrader/db"
import { describe, expect, it } from "vitest"

import type { CommandEntry } from "../../bot/api"
import {
  commandsName,
  readCommands,
  recordCommand,
  recordOutcome,
} from "./audit"

const owner: Viewer = { userId: "owner", role: "owner" }
const DECEMBER = Date.UTC(2026, 11, 28, 19)
const JANUARY = Date.UTC(2027, 0, 2, 9)

const entry = (id: string, ts: number): CommandEntry => ({
  id,
  ts,
  userId: "owner",
  command: { kind: "arm", forMs: 3_600_000 },
  outcome: null,
})

describe("the list of commands", () => {
  it("keeps one document for every month, named after it", () => {
    expect(commandsName(owner, DECEMBER)).toBe(
      "bot/owner/commands/2026-12.json"
    )
    expect(commandsName(owner, JANUARY)).toBe("bot/owner/commands/2027-01.json")
  })

  it("is empty before the first command", async () => {
    expect(await readCommands(memoryStore(), owner, 20)).toEqual({
      state: "ready",
      entries: [],
    })
  })

  it("lists commands newest first across months, and no more than asked for", async () => {
    const store = memoryStore()
    const all = [
      entry("a", DECEMBER),
      entry("b", DECEMBER + 60_000),
      entry("c", JANUARY),
      entry("d", JANUARY + 60_000),
    ]
    for (const one of all) await recordCommand(store, owner, one)
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: [...all].reverse(),
    })
    const three = await readCommands(store, owner, 3)
    expect(
      three.state === "ready" && three.entries.map(({ id }) => id)
    ).toEqual(["d", "c", "b"])
  })

  it("keeps who gave a command, also a word that only a newer app knows", async () => {
    const store = memoryStore()
    const all = [
      entry("a", DECEMBER),
      { ...entry("b", DECEMBER + 60_000), by: "page" },
      { ...entry("c", DECEMBER + 120_000), by: "a-later-way-in" },
    ]
    for (const one of all) await recordCommand(store, owner, one)
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: [...all].reverse(),
    })
  })

  it("writes a command once, however often it is sent", async () => {
    const store = memoryStore()
    await recordCommand(store, owner, entry("a", DECEMBER))
    await recordCommand(store, owner, entry("a", DECEMBER))
    const list = await readCommands(store, owner, 20)
    expect(list.state === "ready" && list.entries).toHaveLength(1)
  })

  it("adds what came of a command, and lets the first word stand", async () => {
    const store = memoryStore()
    const one = entry("a", DECEMBER)
    await recordCommand(store, owner, one)
    await recordOutcome(store, owner, one, {
      kind: "done",
      ts: DECEMBER + 400,
      revision: 7,
    })
    await recordOutcome(store, owner, one, {
      kind: "failed",
      ts: DECEMBER + 900,
    })
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: [
        { ...one, outcome: { kind: "done", ts: DECEMBER + 400, revision: 7 } },
      ],
    })
  })

  it("keeps whether a stop was told to sell, and reads older lines that do not say", async () => {
    const store = memoryStore()
    const stops: CommandEntry[] = [
      { ...entry("a", DECEMBER), command: { kind: "stop" } },
      { ...entry("b", DECEMBER + 1), command: { kind: "stop", sells: true } },
      { ...entry("c", DECEMBER + 2), command: { kind: "stop", sells: false } },
    ]
    for (const one of stops) await recordCommand(store, owner, one)
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: stops.toReversed(),
    })
  })

  it("keeps the limits that were asked for", async () => {
    const store = memoryStore()
    const limits = { ...DEFAULT_LIMITS, maxDailyLoss: 10_000_000 }
    const one: CommandEntry = {
      ...entry("a", DECEMBER),
      command: { kind: "limits", limits },
    }
    await recordCommand(store, owner, one)
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: [one],
    })
  })

  it("keeps the order size that was asked for", async () => {
    const store = memoryStore()
    const one: CommandEntry = {
      ...entry("a", DECEMBER),
      command: { kind: "size", contracts: 5 },
    }
    await recordCommand(store, owner, one)
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: [one],
    })
  })

  it("keeps which version was asked for, and with which strategies", async () => {
    const store = memoryStore()
    const one: CommandEntry = {
      ...entry("a", DECEMBER),
      command: {
        kind: "move",
        commit: "c".repeat(40),
        strategies: { paper: "learned-odds@4", real: null },
      },
    }
    await recordCommand(store, owner, one)
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: [one],
    })
  })

  it("keeps whether the paper run was started or ended", async () => {
    const store = memoryStore()
    const both: CommandEntry[] = [
      {
        ...entry("a", DECEMBER),
        command: { kind: "paper_run", starts: true },
      },
      {
        ...entry("b", DECEMBER + 1),
        command: { kind: "paper_run", starts: false },
      },
    ]
    for (const one of both) await recordCommand(store, owner, one)
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "ready",
      entries: both.toReversed(),
    })
  })

  it("keeps the lists of two people apart", async () => {
    const store = memoryStore()
    await recordCommand(store, owner, entry("a", DECEMBER))
    expect(
      await readCommands(store, { userId: "other", role: "owner" }, 20)
    ).toEqual({ state: "ready", entries: [] })
  })

  it("never takes a damaged document for an empty one", async () => {
    const store = memoryStore()
    const name = commandsName(owner, DECEMBER)
    await store.write(name, '{"entries":[{"id":"a"}]}')
    expect(await recordCommand(store, owner, entry("b", DECEMBER))).toBe(
      "damaged"
    )
    expect(new TextDecoder().decode((await store.read(name))?.body)).toBe(
      '{"entries":[{"id":"a"}]}'
    )
    expect(await readCommands(store, owner, 20)).toEqual({
      state: "damaged",
      name,
    })
    // Another month is another document.
    expect(await recordCommand(store, owner, entry("c", JANUARY))).toBe("saved")
  })

  it("loses no line when two commands are written at once", async () => {
    const store = memoryStore()
    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        recordCommand(store, owner, entry(`c${i}`, DECEMBER + i))
      )
    )
    const list = await readCommands(store, owner, 20)
    expect(list.state === "ready" && list.entries).toHaveLength(8)
  })

  it("rejects when file storage does not answer", async () => {
    const store: DocumentStore = {
      ...memoryStore(),
      list: () => Promise.reject(new Error("no answer")),
    }
    await expect(readCommands(store, owner, 20)).rejects.toThrow()
  })
})
