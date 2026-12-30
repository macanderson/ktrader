/** Every capability with what does its work. The types see to it that none is missing. */
import { backtestReaders } from "./backtests"
import { candidateChanges, candidateReaders } from "./candidates"
import { changes } from "./changes"
import { buildChart } from "./charts"
import type { Changes, Readers } from "./handler"
import { marketReaders } from "./market"
import { recordReaders } from "./records"
import { readShepherd } from "./shepherd"

export const READERS: Readers = {
  ...marketReaders,
  ...recordReaders,
  ...backtestReaders,
  ...candidateReaders,
  chart_draw: buildChart,
  shepherd_read: readShepherd,
}

export const CHANGES: Changes = { ...changes, ...candidateChanges }
