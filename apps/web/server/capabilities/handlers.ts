/** Every capability with what does its work. The types see to it that none is missing. */
import { artifactChanges, artifactReaders } from "./artifacts"
import { searchArxiv } from "./arxiv"
import { backtestReaders } from "./backtests"
import { readStrategyBench } from "./bench"
import { botListChanges, botListReaders } from "./bot-list"
import { candidateChanges } from "./candidates"
import { candidateReaders } from "./candidates-read"
import { changeReaders } from "./change-log"
import { changes } from "./changes"
import { buildChart } from "./charts"
import { codingChanges, codingReaders } from "./coding"
import { readAges } from "./event-ages"
import { planChanges } from "./experiment-plan"
import { readingChanges } from "./experiment-readings"
import { runChanges } from "./experiment-runs"
import { experimentChanges } from "./experiments"
import { experimentImport } from "./experiments-import"
import { experimentReaders } from "./experiments-read"
import { factoryChanges } from "./factory"
import { readFactoryState } from "./factory-read"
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
import { sharingChanges, sharingReaders } from "./sharing"
import { sessionChanges, sessionReaders } from "./sessions"
import { statementChanges, statementReaders } from "./statement"
import { strategyReaders } from "./strategies"
import { strategyHistoryReaders } from "./strategy-history"
import { strategyRecordChanges } from "./strategy-records"
import { underlyingReaders } from "./underlyings"
import { userChanges, userReaders } from "./users"
import { variableModelChanges, variableModelReaders } from "./variable-models"
import { watchChanges } from "./watch-judge"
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
  bench_read: readStrategyBench,
  gap_scan_read: readGapScan,
  factory_read: readFactoryState,
  ...sharingReaders,
  ...changeReaders,
  ...codingReaders,
  ...sessionReaders,
  ...issueReaders,
  ...botListReaders,
  arxiv_search: searchArxiv,
  ...webReaders,
  ...userReaders,
  ...underlyingReaders,
  chart_draw: buildChart,
  ...artifactReaders,
  shepherd_read: readShepherd,
  record_read: readRecord,
  ...variableModelReaders,
  event_ages_read: readAges,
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
  ...artifactChanges,
  ...statementChanges,
  ...botListChanges,
  ...gapScanChanges,
  ...factoryChanges,
  ...variableModelChanges,
  ...sharingChanges,
  ...userChanges,
  ...watchChanges,
}
