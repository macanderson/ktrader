/** Every capability with what does its work. The types see to it that none is missing. */
import { searchArxiv } from "./arxiv"
import { backtestReaders } from "./backtests"
import { botListChanges, botListReaders } from "./bot-list"
import { candidateChanges } from "./candidates"
import { candidateReaders } from "./candidates-read"
import { changeReaders } from "./change-log"
import { changes } from "./changes"
import { buildChart } from "./charts"
import { codingChanges, codingReaders } from "./coding"
import { planChanges } from "./experiment-plan"
import { readingChanges } from "./experiment-readings"
import { runChanges } from "./experiment-runs"
import { experimentChanges } from "./experiments"
import { experimentImport } from "./experiments-import"
import { experimentReaders } from "./experiments-read"
import { factoryChanges, readFactoryState } from "./factory"
import { gapScanChanges, readGapScan } from "./gap-scan"
import type { Changes, Readers } from "./handler"
import { issueChanges, issueReaders } from "./issues"
import { readOverview } from "./lab-overview"
import { marketReaders } from "./market"
import { positionReaders } from "./positions"
import { readRecord } from "./record-read"
import { recordReaders } from "./records"
import { searchChanges, searchReaders } from "./search"
import { readShepherd } from "./shepherd"
import { sessionChanges, sessionReaders } from "./sessions"
import { statementReaders } from "./statement"
import { strategyReaders } from "./strategies"
import { strategyHistoryReaders } from "./strategy-history"
import { strategyRecordChanges } from "./strategy-records"
import { underlyingReaders } from "./underlyings"
import { webReaders } from "./web"

export const READERS: Readers = {
  ...marketReaders,
  ...recordReaders,
  ...positionReaders,
  ...statementReaders,
  ...strategyReaders,
  ...strategyHistoryReaders,
  ...backtestReaders,
  ...candidateReaders,
  ...experimentReaders,
  lab_overview: readOverview,
  ...searchReaders,
  gap_scan_read: readGapScan,
  factory_read: readFactoryState,
  ...changeReaders,
  ...codingReaders,
  ...sessionReaders,
  ...issueReaders,
  ...botListReaders,
  arxiv_search: searchArxiv,
  ...webReaders,
  ...underlyingReaders,
  chart_draw: buildChart,
  shepherd_read: readShepherd,
  record_read: readRecord,
}

export const CHANGES: Changes = {
  ...changes,
  ...candidateChanges,
  ...experimentChanges,
  ...experimentImport,
  ...planChanges,
  ...readingChanges,
  ...runChanges,
  ...strategyRecordChanges,
  ...searchChanges,
  ...codingChanges,
  ...sessionChanges,
  ...issueChanges,
  ...botListChanges,
  ...gapScanChanges,
  ...factoryChanges,
}
