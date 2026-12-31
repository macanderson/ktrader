import { beforeEach, describe, expect, it } from "vitest"

import { unpackBars } from "./bars"
import { type DocumentStore, memoryStore } from "./blob"
import {
  addToEarlierDataset,
  isLocked,
  jsonDocument,
  listDatasets,
  loadDataset,
  loadEarlierDataset,
  publishDataset,
  readShard,
  saveShard,
} from "./documents"
import { bars, NOW } from "./testing/samples"

let store: DocumentStore
beforeEach(() => {
  store = memoryStore()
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

  it("take earlier days from two writers at once, and keep the first of a day", async () => {
    const isSameDay = (a: { to: number }, b: { to: number }) =>
      Math.floor(a.to / DAY) === Math.floor(b.to / DAY)
    const add = async (n: number, only?: number) =>
      addToEarlierDataset(
        store,
        about,
        [await saveShard(store, "windows", day(n).slice(only))],
        [],
        isSameDay
      )
    await Promise.all([add(-1), add(-3), add(-2)])
    await add(-2, 1)
    await addToEarlierDataset(
      store,
      about,
      [],
      [{ from: NOW - 5 * DAY, to: NOW - 4 * DAY, missingEvents: 96 }],
      isSameDay
    )
    const earlier = await loadEarlierDataset(store, "windows")
    expect(earlier?.shards.map(({ markets }) => markets)).toEqual([2, 2, 2])
    expect(earlier?.info).toMatchObject({ from: NOW - 3 * DAY, markets: 6 })
    expect(earlier?.emptyDays).toHaveLength(1)
    // They are no part of the dataset itself.
    expect(await listDatasets(store)).toEqual([])
    expect(await loadDataset(store, "windows")).toBe(null)
  })

  it("begin their earlier days with an empty one too, and never write over damaged ones", async () => {
    const empty = { from: NOW - DAY, to: NOW, missingEvents: 96 }
    const add = () =>
      addToEarlierDataset(store, about, [], [empty], () => false)
    await add()
    expect(await loadEarlierDataset(store, "windows")).toMatchObject({
      info: { from: empty.from, to: empty.to, markets: 0 },
      emptyDays: [empty],
    })
    await store.write("datasets/earlier/windows.json", "{}")
    await expect(add()).rejects.toThrow("cannot be read")
  })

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

  it("keep the number of missing events, and read a manifest from before it", async () => {
    const shard = await saveShard(store, "windows", day(0))
    const empty = { from: NOW + DAY, to: NOW + 2 * DAY, missingEvents: 96 }
    await publishDataset(
      store,
      about,
      [{ ...shard, missingEvents: 3 }],
      [empty]
    )
    const saved = await loadDataset(store, "windows")
    expect(saved?.shards[0]?.missingEvents).toBe(3)
    expect(saved?.emptyDays).toEqual([empty])

    const name = "datasets/manifests/windows.json"
    const { emptyDays: _, ...older } = { ...saved, shards: [shard] }
    await store.write(name, JSON.stringify(older))
    const read = await loadDataset(store, "windows")
    expect(read?.shards).toEqual([shard])
    expect(read?.emptyDays).toBeUndefined()

    const broken = { ...older, shards: [{ ...shard, missingEvents: -1 }] }
    await store.write(name, JSON.stringify(broken))
    expect(await loadDataset(store, "windows")).toBeNull()
  })

  it("keep the scheduled news of a day, and read a day that does not know its own", async () => {
    const event = {
      id: "cpi-2027-01-13T13:30",
      quietFrom: NOW,
      quietTo: NOW + 3_600_000,
      knownFrom: NOW - 14 * DAY,
      knownTo: NOW + 1,
    }
    const busy = await saveShard(store, "windows", day(0))
    const calm = await saveShard(store, "windows", day(1))
    const unknown = await saveShard(store, "windows", day(2))
    await publishDataset(store, about, [
      { ...busy, events: [event] },
      { ...calm, events: [] },
      unknown,
    ])
    const saved = await loadDataset(store, "windows")
    const shards = saved?.shards ?? []
    expect(shards.map(({ events }) => events)).toEqual([[event], [], undefined])
    // A day without them is stored as it was before there were any.
    expect(JSON.stringify(shards[2])).toBe(JSON.stringify(unknown))

    const reads = async (one: object) => {
      const changed = { ...saved, shards: [{ ...busy, events: [one] }] }
      const name = "datasets/manifests/windows.json"
      await store.write(name, JSON.stringify(changed))
      return (await loadDataset(store, "windows")) !== null
    }
    expect(await reads({ ...event, knownTo: undefined })).toBe(true)
    // Without the time at which it became known no test could use it fairly.
    expect(await reads({ ...event, knownFrom: undefined })).toBe(false)
  })

  it("cannot be published without a shard, and the version before stays", async () => {
    const one = await saveShard(store, "windows", day(0))
    const before = await publishDataset(store, about, [one])
    await expect(publishDataset(store, about, [])).rejects.toThrow(
      "The dataset windows has no markets, so it was not published. Save at least one shard for it first."
    )
    expect(await loadDataset(store, "windows")).toEqual(before)
  })

  it("keep the shards of the version before when the answer of the store got lost", async () => {
    const one = await saveShard(store, "windows", day(0))
    const two = await saveShard(store, "windows", day(1))
    const before = await publishDataset(store, about, [one])
    let isLost = false
    const losing: DocumentStore = {
      ...store,
      compareAndSwap: async (...write) => {
        const etag = await store.compareAndSwap(...write)
        if (isLost) return etag
        isLost = true
        return null
      },
    }
    const manifest = await publishDataset(losing, about, [two])
    expect(isLost).toBe(true)
    expect(manifest.retired).toEqual([one.name])
    expect(await loadDataset(store, "windows")).toEqual(manifest)
    expect(await readShard(store, before, one)).not.toBeNull()
  })

  it("cannot be published with a shard that is not there", async () => {
    const shard = await saveShard(store, "windows", day(0))
    await expect(
      publishDataset(store, about, [shard, { ...shard, name: "gone.bin" }])
    ).rejects.toThrow("not in the store")
    await expect(publishDataset(store, about, [])).rejects.toThrow(
      "has no markets, so it was not published"
    )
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
