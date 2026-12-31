/**
 * All history that a backtest reads: which datasets there are, which days each has, and the
 * markets of a day. The Backtest page, `backtest_run`, the CLI, MCP and the agent all read
 * through here, so they test on the same days. To read history from another store, answer
 * these three questions from it and change `backtestHistory`. Nothing else knows where it lies.
 */
import {
  type DatasetManifest,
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

export interface BacktestHistory {
  /** Every dataset, Bitcoin's first. */
  datasets(): Promise<WholeDataset[]>
  /** One of them. `own` has the days that learning reads, and the locked look goes by those alone. */
  dataset(
    id: string
  ): Promise<{ own: DatasetManifest; whole: DatasetManifest } | null>
  /** The markets of one day of `whole`, packed (`unpackBars`). Null when they are gone or damaged. */
  day(
    whole: DatasetManifest,
    shard: DatasetManifest["shards"][number]
  ): Promise<Uint8Array | null>
}

export const backtestHistory = (store: DocumentStore): BacktestHistory => ({
  datasets: () => loadWholeDatasets(store),
  async dataset(id) {
    const [own, earlier] = await Promise.all([
      loadDataset(store, id),
      loadEarlierDataset(store, id),
    ])
    return own && { own, whole: withEarlierDays(own, earlier).whole }
  },
  day: (whole, shard) => readShard(store, whole, shard),
})
