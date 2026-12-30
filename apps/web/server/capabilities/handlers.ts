/** Every capability with what does its work. The types see to it that none is missing. */
import { backtestReaders } from "./backtests"
import { candidateChanges, candidateReaders } from "./candidates"
import { changes } from "./changes"
import { buildChart } from "./charts"
import type { Changes, Readers } from "./handler"
import { marketReaders } from "./market"
import { recordReaders } from "./records"
import { underlyingReaders } from "./underlyings"

export const READERS: Readers = {
  ...marketReaders,
  ...recordReaders,
  ...backtestReaders,
  ...candidateReaders,
  ...underlyingReaders,
  chart_draw: buildChart,
}

export const CHANGES: Changes = { ...changes, ...candidateChanges }
