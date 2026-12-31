/** Every capability with what does its work. The types see to it that none is missing. */
import { backtestReaders } from "./backtests"
import { botListChanges, botListReaders } from "./bot-list"
import { candidateChanges, candidateReaders } from "./candidates"
import { changes } from "./changes"
import { buildChart } from "./charts"
import { codingChanges, codingReaders } from "./coding"
import type { Changes, Readers } from "./handler"
import { marketReaders } from "./market"
import { recordReaders } from "./records"

export const READERS: Readers = {
  ...marketReaders,
  ...recordReaders,
  ...backtestReaders,
  ...candidateReaders,
  ...codingReaders,
  ...botListReaders,
  chart_draw: buildChart,
}

export const CHANGES: Changes = {
  ...changes,
  ...candidateChanges,
  ...codingChanges,
  ...botListChanges,
}
