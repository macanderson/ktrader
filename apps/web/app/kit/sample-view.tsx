"use client"

import type { BacktestResult, Desk } from "@ktrader/core"
import * as React from "react"

import { sampleFlowHistory, unknownFlowDesk } from "@/app/kit/flow-samples"
import {
  closedDesk,
  closingDesk,
  equityOf,
  practiceFeed,
  quietBacktest,
  SAMPLE_NOW,
  sampleAlerts,
  sampleBacktest,
  sampleBins,
  sampleBot,
  sampleBotEvents,
  sampleCalendar,
  sampleDesk,
  sampleNews,
  sampleOrders,
  samplePlaybook,
  samplePredictions,
  sampleRule,
  sampleScoreLines,
  sampleSources,
  sampleTiers,
  sampleTrials,
  silentBot,
  stoppedBot,
  stoppedBotEvents,
} from "@/app/kit/samples"
import type { SampleName } from "@/app/kit/sample-names"
import { type Live, LiveProvider } from "@/components/live-provider"
import { StatusBar } from "@/components/shell/status-bar"
import {
  BacktestHeader,
  BacktestSkeleton,
  BacktestView,
} from "@/components/views/backtest"
import {
  type BotData,
  BotHeader,
  BotSkeleton,
  BotView,
} from "@/components/views/bot"
import { FlowHistoryView, FlowView } from "@/components/views/flow"
import {
  JournalHeader,
  JournalSkeleton,
  JournalView,
} from "@/components/views/journal"
import { LabHeader, LabSkeleton, LabView } from "@/components/views/lab"
import { LevelsView } from "@/components/views/levels"
import { MarketsView } from "@/components/views/markets"
import { NewsHeader, NewsSkeleton, NewsView } from "@/components/views/news"
import { NowView } from "@/components/views/now"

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

const bot = (data: Pick<BotData, "status" | "equity"> & Partial<BotData>) => (
  <>
    <BotHeader />
    <BotView
      data={{
        control: {
          plan: {
            kind: "rule",
            rule: sampleRule,
            counted: false,
            checksum: null,
          },
          armedUntil: SAMPLE_NOW + DAY / 6,
        },
        playbook: null,
        events: sampleBotEvents,
        ...data,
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

const VIEWS: Record<SampleName, React.ReactNode> = {
  now: <NowView />,
  "now-closing": <NowView />,
  "now-closed": <NowView />,
  "now-practice": <NowView />,
  levels: <LevelsView />,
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
  markets: <MarketsView />,
  backtest: backtest(sampleBacktest),
  "backtest-no-trades": backtest(quietBacktest),
  bot: bot({ status: sampleBot, equity: equityOf(5, -8.1) }),
  "bot-stopped": bot({
    status: stoppedBot,
    equity: equityOf(6, -31.4),
    events: stoppedBotEvents,
  }),
  "bot-playbook": bot({
    status: silentBot,
    equity: equityOf(9, 12.6),
    control: { plan: { kind: "playbook" }, armedUntil: 0 },
    playbook: samplePlaybook,
  }),
  news,
  "news-quiet": news,
  journal: (
    <>
      <JournalHeader />
      <JournalView
        data={{
          score: blendedScore ?? null,
          bins: sampleBins,
          entries: samplePredictions,
          tiers: sampleTiers,
        }}
      />
    </>
  ),
  lab: (
    <>
      <LabHeader />
      <LabView scores={sampleScoreLines} />
    </>
  ),
  loading: (
    <div className="grid gap-16">
      <NowView />
      <LevelsView />
      <FlowView />
      <MarketsView />
      <BacktestSkeleton />
      <BotSkeleton />
      <NewsSkeleton />
      <JournalSkeleton />
      <LabSkeleton />
    </div>
  ),
}

const DESKS: Partial<Record<SampleName, Desk>> = {
  "now-closing": closingDesk,
  "now-closed": closedDesk,
  "now-practice": { ...sampleDesk, feeds: [practiceFeed] },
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
        alerts: name === "now-closed" ? [] : sampleAlerts,
        // What was listed before Kalshi went quiet is not the whole list any more.
        orders: name === "flow-unknown" ? [] : sampleOrders,
      }

/** A whole page with sample data, for comparing it with the design. */
export function SampleView({ name }: { name: SampleName }) {
  return (
    <LiveProvider live={live(name)} frozenAt={DESKS[name]?.ts ?? SAMPLE_NOW}>
      <div className="-mx-4 mb-4 md:-mx-6">
        <StatusBar />
      </div>
      {VIEWS[name]}
    </LiveProvider>
  )
}
