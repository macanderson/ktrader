"use client"

import { SAMPLES } from "@ktrader/charts/samples"
import type { BacktestResult, Desk } from "@ktrader/core"
import { BITCOIN_15M, BITCOIN_HOURLY } from "@ktrader/kalshi/coins"
import { factsOf, SERIES_FACTS } from "@ktrader/kalshi/contract-kinds"
import * as React from "react"

import { BOT_SAMPLES, sampleCall } from "@/app/kit/bot-samples"
import { sampleFlowHistory, unknownFlowDesk } from "@/app/kit/flow-samples"
import {
  closedDesk,
  closingDesk,
  practiceFeed,
  quietBacktest,
  SAMPLE_NOW,
  sampleAccounts,
  sampleAlerts,
  sampleBacktest,
  sampleBins,
  sampleCalendar,
  sampleDesk,
  sampleNews,
  sampleOrders,
  samplePicks,
  samplePredictions,
  sampleScoreLines,
  sampleSources,
  sampleTiers,
  sampleTrials,
} from "@/app/kit/samples"
import { noCandidates, sampleCandidates } from "@/app/kit/candidate-samples"
import { sampleShepherd, shepherdNeverAwake } from "@/app/kit/shepherd-samples"
import type { SampleName } from "@/app/kit/sample-names"
import { contractName, contractPath } from "@/app/trading/contracts"
import { NOT_TRADED } from "@/app/trading/model"
import { AgentChart } from "@/components/agent/chart"
import { type Live, LiveProvider } from "@/components/live-provider"
import { HourLive } from "@/components/contract/hour-live"
import { UpDownLive } from "@/components/contract/up-down-live"
import { LabHeader } from "@/components/lab/header"
import { PageHeader } from "@/components/page-header"
import { StatusBar } from "@/components/shell/status-bar"
import {
  BacktestHeader,
  BacktestSkeleton,
  BacktestView,
} from "@/components/views/backtest"
import { BotSkeleton } from "@/components/views/bot"
import { CandidatesView } from "@/components/views/candidates"
import { FlowHistoryView, FlowView } from "@/components/views/flow"
import {
  JournalHeader,
  JournalSkeleton,
  JournalView,
} from "@/components/views/journal"
import { LabSkeleton, LabView } from "@/components/views/lab"
import { sampleSkill } from "./sample-skill"
import { MarketList, MarketsSkeleton } from "@/components/views/markets"
import { NewsHeader, NewsSkeleton, NewsView } from "@/components/views/news"
import {
  ShepherdHeader,
  ShepherdSkeleton,
  ShepherdView,
} from "@/components/views/shepherd"

const [blendedScore] = sampleScoreLines
const DAY = 86_400_000

const backtest = (result: BacktestResult) => (
  <>
    <BacktestHeader />
    <BacktestView
      data={{
        dataset: {
          title: "Sample contracts",
          from: SAMPLE_NOW - 88 * DAY,
          to: SAMPLE_NOW,
        },
        result,
        trials: sampleTrials,
      }}
    />
  </>
)

const news = (
  <>
    <NewsHeader />
    <NewsView
      data={{
        events: sampleCalendar,
        items: sampleNews,
        sources: sampleSources,
      }}
    />
  </>
)

/** The live part of a contract type's page, under the name that the page gives it. */
const ofContract = (series: string, live: React.ReactNode) => (
  <>
    <h1 className="sr-only">{contractName(factsOf(series))}</h1>
    {live}
  </>
)
const upDown = ofContract(BITCOIN_15M.series, <UpDownLive />)

const VIEWS: Record<SampleName, React.ReactNode> = {
  "up-down": upDown,
  "up-down-closing": upDown,
  "up-down-closed": upDown,
  "up-down-practice": upDown,
  hour: ofContract(BITCOIN_HOURLY[0], <HourLive family="above" />),
  flow: (
    <FlowView
      history={
        <FlowHistoryView
          reading={{ state: "ready", history: sampleFlowHistory }}
        />
      }
    />
  ),
  "flow-unknown": (
    <FlowView
      history={<FlowHistoryView reading={{ state: "unreachable" }} />}
    />
  ),
  markets: (
    <>
      <PageHeader title="Markets" />
      <MarketList
        contracts={SERIES_FACTS.map((facts) => ({ facts, ...NOT_TRADED }))}
      />
    </>
  ),
  backtest: backtest(sampleBacktest),
  "backtest-no-trades": backtest(quietBacktest),
  ...BOT_SAMPLES,
  news,
  "news-quiet": news,
  journal: (
    <>
      <JournalHeader />
      <JournalView
        data={{
          score: blendedScore ?? null,
          bins: sampleBins,
          picks: samplePicks,
          entries: samplePredictions,
          tiers: sampleTiers,
        }}
      />
    </>
  ),
  lab: (
    <>
      <LabHeader tab="odds" />
      <LabView scores={sampleScoreLines} skill={sampleSkill()} />
    </>
  ),
  shepherd: (
    <>
      <ShepherdHeader />
      <div className="grid gap-10">
        <ShepherdView reading={sampleShepherd} />
        <CandidatesView page={sampleCandidates} />
      </div>
    </>
  ),
  "shepherd-off": (
    <>
      <ShepherdHeader />
      <div className="grid gap-10">
        <ShepherdView reading={shepherdNeverAwake} />
        <CandidatesView page={noCandidates} />
      </div>
    </>
  ),
  charts: (
    <div className="grid gap-6 lg:grid-cols-2">
      {Object.entries(SAMPLES).map(([name, chart]) => (
        <AgentChart key={name} chart={chart} />
      ))}
    </div>
  ),
  loading: (
    <div className="grid gap-16">
      <UpDownLive />
      <HourLive family="above" />
      <FlowView />
      <MarketsSkeleton />
      <BacktestSkeleton />
      <BotSkeleton />
      <NewsSkeleton />
      <JournalSkeleton />
      <LabSkeleton />
      <ShepherdSkeleton />
    </div>
  ),
}

const DESKS: Partial<Record<SampleName, Desk>> = {
  "up-down-closing": closingDesk,
  "up-down-closed": closedDesk,
  "up-down-practice": { ...sampleDesk, feeds: [practiceFeed] },
  "flow-unknown": unknownFlowDesk,
  // Half a minute before the press conference, inside its quiet time.
  "news-quiet": closingDesk,
}

const live = (name: SampleName): Live =>
  name === "loading"
    ? { state: "connecting" }
    : {
        state: "ready",
        desk: DESKS[name] ?? sampleDesk,
        alerts: name === "up-down-closed" ? [] : sampleAlerts,
        // What was listed before Kalshi went quiet is not the whole list any more.
        orders: name === "flow-unknown" ? [] : sampleOrders,
        call: name in BOT_SAMPLES ? sampleCall : null,
      }

/** The page that a sample shows, for what the bar at the top has on it. */
const pathOf = (name: SampleName): string =>
  name.startsWith("up-down")
    ? contractPath(factsOf(BITCOIN_15M.series))
    : name === "hour"
      ? contractPath(factsOf(BITCOIN_HOURLY[0]))
      : `/${name.split("-")[0]}`

/** A whole page with sample data, for comparing it with the design. */
export function SampleView({ name }: { name: SampleName }) {
  return (
    <LiveProvider live={live(name)} frozenAt={DESKS[name]?.ts ?? SAMPLE_NOW}>
      <div className="-mx-4 mb-4 md:-mx-6">
        <StatusBar path={pathOf(name)} accounts={sampleAccounts} />
      </div>
      {VIEWS[name]}
    </LiveProvider>
  )
}
