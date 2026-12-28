import { type BotControl, type BotStatus, DEFAULT_LIMITS } from "@ktrader/core"
import { beforeEach, describe, expect, it } from "vitest"

import { unpackBars } from "./bars"
import { type DocumentStore, memoryStore } from "./blob"
import {
  changeBotControl,
  isLocked,
  jsonDocument,
  listDatasets,
  loadDataset,
  publishDataset,
  readBotControl,
  readBotStatus,
  readShard,
  saveShard,
  writeBotStatus,
} from "./documents"
import { bars, NOW, order, RULE } from "./testing/samples"
import type { Viewer } from "./viewer"

const owner: Viewer = { userId: "owner", role: "owner" }
const other: Viewer = { userId: "other", role: "member" }

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
})

describe("the bot's control document", () => {
  const FILE = "bot/owner/control.json"
  const armed: BotControl = {
    revision: 7,
    updatedTs: NOW,
    enabled: true,
    mode: "live",
    plan: { kind: "rule", rule: RULE },
    limits: DEFAULT_LIMITS,
    armedUntil: NOW + 3_600_000,
    flattenOnStop: true,
  }
  const off: BotControl = {
    revision: 0,
    updatedTs: 0,
    enabled: false,
    mode: "paper",
    plan: null,
    limits: DEFAULT_LIMITS,
    armedUntil: 0,
    flattenOnStop: false,
  }

  it("is read back as it was written", async () => {
    await store.write(FILE, JSON.stringify(armed))
    expect(await readBotControl(store, owner)).toEqual({
      control: armed,
      problem: null,
    })
  })

  it("can leave the choice of a rule to the playbook", async () => {
    const picked: BotControl = { ...armed, plan: { kind: "playbook" } }
    await store.write(FILE, JSON.stringify(picked))
    expect(await readBotControl(store, owner)).toEqual({
      control: picked,
      problem: null,
    })
  })

  it("means off when it is missing", async () => {
    expect(await readBotControl(store, owner)).toEqual({
      control: off,
      problem: "missing",
    })
  })

  it("means off when any part of it is gone or of the wrong kind", async () => {
    const paths = (value: unknown, path: string[] = []): string[][] =>
      typeof value === "object" && value !== null
        ? [
            ...(path.length > 0 ? [path] : []),
            ...Object.entries(value).flatMap(([key, item]) =>
              paths(item, [...path, key])
            ),
          ]
        : [path]
    const change = (path: string[], to: unknown): string => {
      const copy = structuredClone(armed) as unknown as Record<string, unknown>
      let at = copy
      for (const key of path.slice(0, -1)) at = at[key] as typeof copy
      at[path.at(-1) ?? ""] = to
      return JSON.stringify(copy)
    }

    const all = paths(armed)
    expect(all.length).toBeGreaterThan(45)
    for (const path of all)
      // An undefined field disappears from the JSON. No field may hold a list.
      for (const broken of [undefined, [], "?", -Infinity, { kind: "?" }]) {
        const text = change(path, broken)
        // Infinity becomes null, which is a proper value for a few of the fields.
        if (broken === -Infinity && isNullable(path)) continue
        await store.write(FILE, text)
        expect(await readBotControl(store, owner), text).toEqual({
          control: off,
          problem: "damaged",
        })
      }
  })

  it("means off when it was saved before the limit for the fall from the best point existed", async () => {
    const { maxDrawdown: _, ...older } = DEFAULT_LIMITS
    await store.write(FILE, JSON.stringify({ ...armed, limits: older }))
    expect(await readBotControl(store, owner)).toEqual({
      control: off,
      problem: "damaged",
    })
  })

  const isNullable = (path: string[]): boolean =>
    [
      "plan",
      "plan.rule.filters.hours",
      "plan.rule.order.cancelOnMove",
      "plan.rule.exit.target",
      "plan.rule.exit.stop",
      "plan.rule.exit.after",
      "plan.rule.exit.beforeClose",
    ].includes(path.join("."))

  it("means off when it asks for something this version does not know", async () => {
    const { filters, exit } = RULE
    const withRule = (changes: object) => ({
      ...armed,
      plan: { kind: "rule", rule: { ...RULE, ...changes } },
    })
    for (const newer of [
      { ...armed, pausedUntil: NOW },
      { ...armed, limits: { ...DEFAULT_LIMITS, maxFees: 1 } },
      { ...armed, plan: { kind: "all-rules" } },
      { ...armed, plan: { kind: "playbook", rule: RULE } },
      withRule({ version: 2 }),
      withRule({ filters: { ...filters, weekends: false } }),
      // Fine field by field, but a contract bought at 10 cents cannot fall by 50.
      withRule({ exit: { ...exit, stop: 50 } }),
    ]) {
      await store.write(FILE, JSON.stringify(newer))
      expect(await readBotControl(store, owner)).toEqual({
        control: off,
        problem: "damaged",
      })
    }
  })

  it("means off when it is not the JSON it should be", async () => {
    const text = JSON.stringify(armed)
    for (const broken of [
      "",
      "null",
      "true",
      "[]",
      "{}",
      `[${text}]`,
      text.slice(0, -1),
      `${text}}`,
      text.replace('"live"', '"LIVE"'),
      "<!doctype html>",
    ]) {
      await store.write(FILE, broken)
      const { control, problem } = await readBotControl(store, owner)
      expect([broken, problem, control.enabled]).toEqual([
        broken,
        "damaged",
        false,
      ])
    }
  })

  it("means off when the store cannot be reached", async () => {
    store.read = () => Promise.reject(new Error("no connection"))
    expect(await readBotControl(store, owner)).toEqual({
      control: off,
      problem: "unreachable",
    })
  })

  it("cannot be switched on by changing an answer", async () => {
    const { control } = await readBotControl(store, owner)
    control.enabled = true
    control.limits.maxOpenLoss = 1e12
    expect((await readBotControl(store, owner)).control).toEqual(off)
  })

  it("belongs to one person", async () => {
    await changeBotControl(store, owner, NOW, () => ({ enabled: true }))
    expect((await readBotControl(store, owner)).control.enabled).toBe(true)
    expect((await readBotControl(store, other)).problem).toBe("missing")
  })

  it("starts from off and counts every change", async () => {
    await changeBotControl(store, owner, NOW, () => ({ mode: "demo" }))
    const first = (await readBotControl(store, owner)).control
    expect(first).toEqual({
      ...off,
      mode: "demo",
      revision: NOW,
      updatedTs: NOW,
    })
    // The clock went back a little, the count does not.
    await changeBotControl(store, owner, NOW - 5, () => ({ enabled: true }))
    expect((await readBotControl(store, owner)).control).toEqual({
      ...first,
      enabled: true,
      revision: NOW + 1,
      updatedTs: NOW - 5,
    })
  })

  it("is repaired by the next change, which starts from off again", async () => {
    await store.write(FILE, JSON.stringify(armed).slice(0, -1))
    await changeBotControl(store, owner, NOW, ({ enabled }) => ({
      enabled,
      flattenOnStop: true,
    }))
    expect(await readBotControl(store, owner)).toEqual({
      control: { ...off, flattenOnStop: true, revision: NOW, updatedTs: NOW },
      problem: null,
    })
  })

  it("keeps what somebody else changed in the meantime", async () => {
    await store.write(FILE, JSON.stringify(armed))
    let stopped = false
    // The owner presses stop while the bot is about to write.
    await changeBotControl(store, owner, NOW, ({ enabled }) => {
      if (!stopped) {
        stopped = true
        void store.write(FILE, JSON.stringify({ ...armed, enabled: false }))
      }
      return { enabled, armedUntil: 0 }
    })
    const { control } = await readBotControl(store, owner)
    expect([control.enabled, control.armedUntil]).toEqual([false, 0])
  })

  it("is left alone when there is nothing to change", async () => {
    await store.write(FILE, JSON.stringify(armed))
    const before = await store.read(FILE)
    await changeBotControl(store, owner, NOW, () => null)
    expect(await store.read(FILE)).toEqual(before)
  })

  it("does not accept a change that could not be read back", async () => {
    await expect(
      changeBotControl(store, owner, NOW, () => ({ armedUntil: Infinity }))
    ).rejects.toThrow("refused")
    expect(await store.read(FILE)).toBe(null)
  })
})

describe("the bot's status", () => {
  const status: BotStatus = {
    runId: "run-1",
    heartbeatTs: NOW,
    revision: 7,
    mode: "paper",
    state: "running",
    stopReason: null,
    note: "Waiting for a better price.",
    liveAllowed: false,
    limits: DEFAULT_LIMITS,
    cash: 100_000_000,
    atRisk: 5_600_000,
    pnlToday: -1,
    pnlTotal: 2,
    feesTotal: 3,
    openOrders: [order(), order({ clientId: "b", avgPrice: 5_600.5 })],
    positions: [
      { ticker: "TEST-A", qty: -300, cost: 1_200_000, realized: -5, fees: 0 },
    ],
  }

  it("is read back as it was written, by its owner only", async () => {
    await writeBotStatus(store, owner, status)
    expect(await readBotStatus(store, owner)).toEqual(status)
    expect(await readBotStatus(store, other)).toBe(null)
  })

  it("can say that the run fell too far from its best point", async () => {
    const stopped: BotStatus = {
      ...status,
      state: "halted",
      stopReason: "drawdown",
    }
    await writeBotStatus(store, owner, stopped)
    expect(await readBotStatus(store, owner)).toEqual(stopped)
  })

  it("is nothing when it is damaged", async () => {
    for (const broken of [
      "{",
      JSON.stringify({ ...status, openOrders: [{}] }),
      JSON.stringify({ ...status, state: "flying" }),
    ]) {
      await store.write("bot/owner/status.json", broken)
      expect(await readBotStatus(store, owner)).toBe(null)
    }
  })

  it("is not saved when it holds a number that is none", async () => {
    await expect(
      writeBotStatus(store, owner, { ...status, cash: NaN })
    ).rejects.toThrow("refused")
  })
})

describe("a JSON document", () => {
  interface Count {
    seen: number
  }
  const parse = (saved: unknown): Count | null =>
    typeof saved === "object" &&
    saved !== null &&
    "seen" in saved &&
    typeof saved.seen === "number"
      ? { seen: saved.seen }
      : null

  it("is replaced only by whoever read the newest version", async () => {
    const document = jsonDocument("counts/TESTS.json", parse)
    const none = await document.load(store)
    expect(none).toEqual({ value: null, etag: null })

    const first = await document.replace(store, { seen: 1 }, none.etag)
    expect(await document.load(store)).toEqual({
      value: { seen: 1 },
      etag: first,
    })
    expect(await document.replace(store, { seen: 9 }, none.etag)).toBe(null)
    expect(await document.replace(store, { seen: 2 }, first)).not.toBe(null)
    expect((await document.load(store)).value).toEqual({ seen: 2 })
    const other = jsonDocument("counts/OTHER.json", parse)
    expect((await other.load(store)).value).toBe(null)
  })

  it("can be told apart from no document when it is damaged", async () => {
    const document = jsonDocument("counts/TESTS.json", parse)
    await store.write("counts/TESTS.json", '{"seen":null}')
    const { value, etag } = await document.load(store)
    expect(value).toBe(null)
    expect(etag).not.toBe(null)
    await expect(document.replace(store, { seen: NaN }, etag)).rejects.toThrow(
      "refused"
    )
    expect(await document.replace(store, { seen: 0 }, etag)).not.toBe(null)
  })
})

describe("datasets", () => {
  const DAY = 86_400_000
  const about = {
    id: "windows",
    title: "15-minute windows",
    kind: "updown",
    stepMs: 60_000,
    lockedFrom: NOW + DAY,
    source: "Made up",
  } as const
  const day = (n: number) => [
    bars(`D${n}-A`, NOW + n * DAY),
    bars(`D${n}-B`, NOW + n * DAY + 900_000),
  ]

  it("are complete once published, and not visible before", async () => {
    const shards = [
      await saveShard(store, "windows", day(1)),
      await saveShard(store, "windows", day(0)),
    ]
    expect(await listDatasets(store)).toEqual([])
    expect(await loadDataset(store, "windows")).toBe(null)

    const manifest = await publishDataset(store, about, shards)
    expect(manifest.info).toMatchObject({
      ...about,
      markets: 4,
      from: NOW,
      to: NOW + DAY + 2 * 900_000,
      bytes: shards.reduce((sum, shard) => sum + shard.bytes, 0),
    })
    expect(await loadDataset(store, "windows")).toEqual(manifest)
    expect(await listDatasets(store)).toEqual([manifest])

    const markets = []
    for (const shard of manifest.shards) {
      const body = await readShard(store, manifest, shard)
      markets.push(...unpackBars(body ?? new Uint8Array()))
    }
    expect(markets).toEqual([...day(0), ...day(1)])
  })

  it("lock every shard with a market that closes in the locked weeks", async () => {
    const { info, shards } = await publishDataset(store, about, [
      await saveShard(store, "windows", day(0)),
      await saveShard(store, "windows", day(1)),
      await saveShard(store, "windows", [...day(-1), ...day(2)]),
    ])
    expect(shards.map((shard) => isLocked(info, shard))).toEqual([
      true,
      false,
      true,
    ])
    const [shard] = shards
    const edge = { ...info, lockedFrom: shard?.to ?? 0 }
    expect(shard && isLocked(edge, shard)).toBe(false)
  })

  it("get a new version exactly when the contents change", async () => {
    const one = await saveShard(store, "windows", day(0))
    const same = await saveShard(store, "windows", day(0))
    const two = await saveShard(store, "windows", day(1))
    expect(same).toEqual(one)

    const first = await publishDataset(store, about, [one])
    const again = await publishDataset(store, about, [one, same])
    const more = await publishDataset(store, about, [two, one])
    expect(again).toEqual(first)
    expect(more.info.version).not.toBe(first.info.version)
    expect((await publishDataset(store, about, [one, two])).info).toEqual(
      more.info
    )
  })

  it("keep the shards of the version before, and drop older ones", async () => {
    const shards = [
      await saveShard(store, "windows", day(0)),
      await saveShard(store, "windows", day(1)),
      await saveShard(store, "windows", day(2)),
    ]
    const left = async () => {
      const { documents } = await store.list("datasets/shards/windows/")
      return shards
        .map(({ name }) => documents.some((d) => d.name.endsWith(name)))
        .map((there, n) => (there ? n : "-"))
        .join("")
    }
    const seen = []
    for (const version of [[0], [1], [2], [2, 1], [1], [1], [0, 1]]) {
      // Dropped shards have to be saved again before they can come back.
      for (const n of version) await saveShard(store, "windows", day(n))
      await publishDataset(
        store,
        about,
        version.flatMap((n) => shards[n] ?? [])
      )
      seen.push(await left())
    }
    // The second and third are there from the start: not published yet, so not touched.
    expect(seen).toEqual(["012", "012", "-12", "-12", "-12", "-1-", "01-"])
  })

  it("cannot be published with a shard that is not there", async () => {
    const shard = await saveShard(store, "windows", day(0))
    await expect(
      publishDataset(store, about, [shard, { ...shard, name: "gone.bin" }])
    ).rejects.toThrow("not in the store")
    await expect(publishDataset(store, about, [])).rejects.toThrow("refused")
    expect(await loadDataset(store, "windows")).toBe(null)
  })

  it("give nothing rather than a damaged shard", async () => {
    const manifest = await publishDataset(store, about, [
      await saveShard(store, "windows", day(0)),
    ])
    const [shard] = manifest.shards
    if (!shard) throw new Error("no shard")
    const name = `datasets/shards/windows/${shard.name}`
    const body = (await store.read(name))?.body ?? new Uint8Array()
    body[body.length - 1] = 1 + (body.at(-1) ?? 0)
    await store.write(name, body)
    expect(await readShard(store, manifest, shard)).toBe(null)
    await store.remove([name])
    expect(await readShard(store, manifest, shard)).toBe(null)
  })
})
