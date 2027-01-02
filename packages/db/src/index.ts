/**
 * @ktrader/db: storage and ownership. Postgres holds the permanent journal and
 * everything personal; a private store of documents (`blob.ts`) holds what changes
 * every minute.
 *
 * Server only. A browser may load one part of it, `@ktrader/db/bars`, to unpack
 * the backtest data. `package.json` closes everything else to it.
 *
 * What belongs to customers is not listed here. Open a scope with `withAccount` or
 * `withOperator` and hand it to the functions of `@ktrader/db/accounts`, `audit`,
 * `access`, `catalog`, `connections`, `customer-bots`, `gates`, `profit` and
 * `signals`.
 *
 * In Next.js, a page or GET handler that uses any of this has to `await
 * connection()` (from `next/server`) first. Otherwise the build can run it once,
 * without a database, and visitors keep getting that answer.
 */
export { type Db, getDb } from "./client"
export {
  blobStore,
  DocumentsSettingError,
  type DocumentStore,
  folderStore,
  getDocuments,
  memoryStore,
  openDocuments,
  type StoredDocument,
} from "./blob"
export { packBars, unpackBars } from "./bars"
export { changeBotList, readBotList, type SavedBotList } from "./bot-list"
export { botFolder, botIdOf, type BotOwner, ownerOfBot } from "./bot-owner"
export {
  armBot,
  assignRule,
  assignSet,
  changeBotControl,
  clearBotOrder,
  type ControlReading,
  type MoneySettings,
  neededOf,
  readBotControl,
  readBotStatus,
  readBotSwitch,
  setBotLimits,
  setBotMoney,
  setBotPlan,
  setKalshiAccount,
  startOver,
  startPaperRun,
  stopBot,
  writeBotStatus,
} from "./bot"
export {
  listRunFills,
  readRunSignals,
  type RunFills,
  type RunSpan,
} from "./run-record"
export {
  activityOf,
  type ActivityReading,
  mergeActivity,
  MOST_ACTIVITY,
  readBotActivity,
  type SavedActivity,
} from "./bot-activity"
export {
  hourOfTurn,
  mergeTurns,
  readFrames,
  readDecisions,
  readTurns,
  type RunTurn,
  type SavedTurns,
  turnHourOf,
  turnsKeptSince,
} from "./bot-turns"
export { eventAgesFileOf, readEventAges } from "./bot-event-ages"
export { predictionFileOf, readPredictions } from "./bot-predictions"
export type { PredictionsRead, SavedPrediction } from "./bot-predictions"
export { readStudyLog, readStudyTurns, studyFileOf } from "./bot-study-log"
export { changeBotRelease, readBotRelease } from "./bot-release"
export {
  appendSignals,
  chainSignal,
  CHECKPOINT_LINES,
  checkSignalLog,
  checkSignals,
  isSignalEntry,
  type LogTail,
  NO_SIGNALS,
  readSignalLines,
  readSignals,
  type SignalCheck,
  SignalConflict,
  type SignalLogCheck,
  SignalWorkStopped,
} from "./bot-signals"
export { keepSignalLog, type LogKept } from "./bot-signals-keep"
export {
  type BotSaved,
  type LeaseAnswer,
  readBotState,
  replaceBotState,
  type RunLeg,
  type SavedRun,
  type SavedSignals,
  type StateReading,
  takeBotLease,
  type WatchedSignal,
} from "./bot-state"
export {
  addToEarlierDataset,
  type DatasetManifest,
  type DatasetShard,
  type EmptyDay,
  isLocked,
  type JsonDocument,
  jsonDocument,
  listDatasets,
  loadDataset,
  loadEarlierDataset,
  type Loaded,
  publishDataset,
  readShard,
  saveShard,
  updateDocument,
} from "./documents"
export {
  flushJournal,
  type FlushReport,
  type Minute,
  readArchivedHour,
  readMinutes,
  recordMinute,
  SCORED_SECONDS_LEFT,
} from "./journal"
export {
  type JournalEntry,
  listPredictions,
  listSettledPicks,
  listTierDays,
  listWhaleOrders,
  type PredictionQuery,
  type TierDay,
} from "./journal-queries"
export type { LeftOut } from "./left-out"
export { type JournalFiles, journalFiles } from "./journal-files"
export { OldDaysError } from "./journal-packed"
export {
  type JournalOptions,
  type JournalStore,
  journalStore,
  type LostJournal,
} from "./journal-store"
export { readOwnTrades, saveOwnTrade } from "./own-trades"
export {
  type Page,
  type PageRequest,
  type Position,
  readCursor,
  toPage,
} from "./paging"
export { sumTiers, type TierTotal, type TierTotalsQuery } from "./tier-totals"
export {
  type ApiCredential,
  type BotHistory,
  type BotRun,
  commitRule,
  countTried,
  deleteRule,
  getRun,
  listEquity,
  listFills,
  listEveryRun,
  listLegTallies,
  listOrders,
  listOrderTallies,
  listRules,
  listNewestRuns,
  listRuns,
  listTrials,
  readSettings,
  recordTrial,
  saveAlerts,
  saveBotHistory,
  saveCredential,
  type SavedRule,
  saveRule,
  saveSetting,
} from "./personal"
export {
  type MarketPayout,
  notedPayouts,
  notePayouts,
  payoutsOf,
  readNotedPayouts,
} from "./payouts"
export {
  type DeletedRun,
  deleteWholeRun,
  isOrderOf,
  listDeletedRuns,
  withoutDeleted,
  withoutRuns,
} from "./deleted-runs"
export {
  type ExperimentClash,
  type ExperimentQuery,
  type ExperimentRecorded,
  type ExperimentRegistered,
  type ExperimentRevised,
  type ExperimentRevision,
  type ExperimentWish,
  countExperimentLines,
  countExperiments,
  findExperimentClash,
  listExperiments,
  listExperimentSources,
  NO_EXPERIMENT_REGISTRY,
  type NoExperimentRegistry,
  noteExperimentRepeat,
  readExperiment,
  recordExperimentResult,
  registerExperiment,
  reviseExperimentPlan,
  type SubjectCount,
} from "./experiments"
export {
  importExperiments,
  type ImportPlan,
  type ImportProblem,
  type OldRecord,
  planImport,
} from "./experiments-import"
export {
  addReading,
  listReadings,
  type ReadingAdded,
  type ReadingProblem,
  type ReadingWish,
} from "./experiment-readings"
export {
  addSteps,
  finishStep,
  listSteps,
  setSteps,
  type StepFinished,
  type StepsAdded,
  type StepsSet,
  type StepWish,
} from "./experiment-steps"
export { type LabRecord, listLabRecords } from "./lab-records"
export {
  addBenchMoves,
  type BenchMovesAsked,
  listBenchMoves,
  logBenchMoves,
  newestBenchMoves,
  NO_BENCH_LOG,
  type NoBenchLog,
} from "./bench-moves"
export { isSameTenant, isSuperUser, NoTenantError, tenantOf } from "./tenant"
export {
  NotYoursError,
  tenantDocuments,
  tenantFolder,
} from "./tenant-documents"
export { type TenantStorage, tenantStorage } from "./tenant-storage"
export {
  addStrategyVersion,
  type ExperimentLinked,
  linkExperimentStrategy,
  listExperimentStrategies,
  listStrategies,
  NO_STRATEGY_STORE,
  type NoStrategyStore,
  publishStrategyVersion,
  readStrategyRecord,
  registerStrategy,
  retireStrategy,
  type StrategyRegistered,
  type StrategyRetired,
  type StrategyWish,
  type VersionAdded,
  type VersionPublished,
  type VersionWithdrawn,
  withdrawStrategyVersion,
} from "./strategies"
export { type CatalogTaken, takeStrategyCatalog } from "./strategy-catalog"
export {
  type AccountScope,
  type Operator,
  type OperatorScope,
  type Scope,
  withAccount,
  type Within,
  within,
  withOperator,
} from "./tenancy"
export {
  type AccountViewer,
  type ApiKey,
  can,
  type CredentialVault,
  environmentVault,
  type Feature,
  getProfile,
  getViewer,
  type KeyHandle,
  type KeyPurpose,
  type Profile,
  type Viewer,
} from "./viewer"
