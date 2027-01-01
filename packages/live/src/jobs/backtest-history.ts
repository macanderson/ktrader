/**
 * All history that a backtest reads: which datasets there are, which days each has, and the
 * markets of a day. The Backtest page, `backtest_run`, the CLI, MCP and the agent all read
 * through here, so they test on the same days. To read history from another store, answer
 * these three questions from it and change `backtestHistory`. Nothing else knows where it lies.
 *
 * An agent gets every dataset without its sealed days (`seal.ts`): their shards are not in
 * the manifests, so nothing behind this can name one and load it.
 */
import {
  type DatasetManifest,
  type DatasetShard,
  type DocumentStore,
  loadDataset,
  loadEarlierDataset,
  readShard,
} from "@ktrader/db"

import {
  loadWholeDatasets,
  type WholeDataset,
  withEarlierDays,
} from "./kept-days"
import { DATASETS } from "./history"
import { endOf } from "./saved-days"
import { type Caller, sealedAfter } from "./seal"

/** The days there are and that were left out: the last midnight of each, the first one first. */
export type SealedDays = readonly number[]

export interface BacktestHistory {
  /** Every dataset, Bitcoin's first. */
  datasets(): Promise<(WholeDataset & { sealedDays: SealedDays })[]>
  /** One of them. `own` has the days that learning reads, and the locked look goes by those alone. */
  dataset(id: string): Promise<{
    own: DatasetManifest
    whole: DatasetManifest
    sealedDays: SealedDays
  } | null>
  /** The markets of one day of `whole`, packed (`unpackBars`). Null when they are gone or damaged. */
  day(whole: DatasetManifest, shard: DatasetShard): Promise<Uint8Array | null>
}

/** Markets of this dataset that close after the answer are sealed. Infinity when none are. */
export const sealedAfterIn = (datasetId: string, caller: Caller): number =>
  sealedAfter(DATASETS.find(({ id }) => id === datasetId)?.series ?? "", caller)

/**
 * Whether the sums of money of a run rest on sealed order books. `looks` is how many looks at
 * books it used (`TestBasis`). Every bot wrote its first signal after the seal began, so in a
 * sealed series each look of a run is a sealed one. `../book-offers.ts` has left them out since
 * 1 January 2027, and three runs of that morning had them.
 */
export const usedSealedBooks = (
  datasetId: string,
  looks: number | null | undefined,
  caller: Caller
): boolean => (looks ?? 0) > 0 && sealedAfterIn(datasetId, caller) < Infinity

/** A manifest without the days that hold sealed markets, and which days those are. */
function openPart(
  manifest: DatasetManifest,
  caller: Caller
): { manifest: DatasetManifest; sealedDays: SealedDays } {
  const sealed = sealedAfterIn(manifest.info.id, caller)
  const isOpen = ({ to }: { to: number }): boolean => to <= sealed
  const { info, emptyDays } = manifest
  const shards = manifest.shards.filter(isOpen)
  const shut = manifest.shards.filter((one) => !isOpen(one))
  const empty = emptyDays?.filter((one) => !isOpen(one)) ?? []
  if (shut.length + empty.length === 0) return { manifest, sealedDays: [] }
  const without = (of: "markets" | "bytes"): number =>
    shut.reduce((sum, shard) => sum - shard[of], info[of])
  return {
    manifest: {
      ...manifest,
      info: {
        ...info,
        to: shards.at(-1)?.to ?? Math.min(info.to, sealed),
        markets: without("markets"),
        bytes: without("bytes"),
      },
      shards,
      ...(emptyDays && { emptyDays: emptyDays.filter(isOpen) }),
    },
    sealedDays: [...shut.map(endOf), ...empty.map(({ to }) => to)].sort(
      (a, b) => a - b
    ),
  }
}

export const backtestHistory = (
  store: DocumentStore,
  caller: Caller
): BacktestHistory => ({
  async datasets() {
    return (await loadWholeDatasets(store)).map((one) => {
      const { manifest: whole, sealedDays } = openPart(one.whole, caller)
      const { manifest } = openPart(one.manifest, caller)
      return { ...one, manifest, whole, sealedDays }
    })
  },
  async dataset(id) {
    const [own, earlier] = await Promise.all([
      loadDataset(store, id),
      loadEarlierDataset(store, id),
    ])
    if (!own) return null
    const { manifest: whole, sealedDays } = openPart(
      withEarlierDays(own, earlier).whole,
      caller
    )
    return { own: openPart(own, caller).manifest, whole, sealedDays }
  },
  day: (whole, shard) => readShard(store, whole, shard),
})
