/**
 * Everything the handlers reach the outside with. One object, so that a test hands in its
 * own and no handler opens a store, a clock or a connection by itself.
 */
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"

import type { IssueServer } from "@ktrader/agent/issues"
import type { CodingServer } from "@ktrader/agent/sessions"
import { isSuperUser } from "@ktrader/db"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"
import { askArxiv } from "@ktrader/feeds/arxiv/search"
import { loadKrakenPrices } from "@ktrader/feeds/kraken-prices"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { createMinuteHistories } from "@ktrader/live/history"
import { countedFetch } from "@ktrader/live/jobs/kalshi"

import { deployedJobsHealth } from "../../app/api/jobs/health/health"
import { deployedCheck } from "../../app/api/kalshi/check/check"
import { deployedRecorderHealth } from "../../app/api/recorder/health/health"
import type { BotTools } from "../../app/api/bot/service"
import { botTools, onList } from "../../app/api/bot/tools"
import type { BotSide } from "../../app/bot/side"
import type { BacktestTools } from "../../lib/backtest/server/service"

import type { Answer } from "../http"
import { getDeadline, waitUntil } from "../running"
import { signalsFor, storageOf } from "../storage"
import { userTools, type UserTools } from "../users/service"

import { codingServer } from "./coding-server"
import { issueServer } from "./issues"
import { startJob } from "./job"
import { type Studies, studiesOf } from "./study-runs"

export interface Tools {
  store: DocumentStore
  openDb(): Promise<Db | null>
  /** Where ktrader's own signals are. Null for somebody who may not see them. */
  signals(): Promise<Pick<Tools, "store" | "openDb"> | null>
  now(): number
  newId(): string
  env: Readonly<Record<string, string | undefined>>
  /** One of the two bots from before the list. */
  bot(side: BotSide): Promise<BotTools>
  /** Any bot of `bots_list`, by its id. */
  listedBot(id: string): Promise<Answer<BotTools>>
  backtest: BacktestTools
  rest: Pick<KalshiRest, "event" | "markets" | "books" | "trades" | "candles">
  /** A coin by the minute, over the last 26 hours. Bitcoin unless another is named. */
  history: ReturnType<typeof createMinuteHistories>
  /** What coins cost right now, in dollars by coin: Kraken's last trades. */
  coinPrices(coins: readonly string[]): Promise<ReadonlyMap<string, number>>
  /** One request to arXiv. Only for `arxiv.ts`, which knows whose turn it is. */
  arxiv(address: string): Promise<string>
  /** Reaches the provider of the agent's key. Only for `web.ts`. */
  askProvider: typeof fetch
  wait(ms: number): Promise<unknown>
  /** The three checks, each as its own address answers. */
  checks: Record<"jobs" | "recorder" | "kalshi", () => Promise<Response>>
  startJob: typeof startJob
  /** Stella's server, for the coding sessions. Null when this deployment has none. */
  coding: CodingServer | null
  /** Stella's server, which asks GitHub for the issues. Null when this deployment has none. */
  issues: IssueServer | null
  /** Starts runs of the Study workflow. Null without `LAB_GITHUB_TOKEN`. */
  studies: Studies | null
  /** The users of ktrader. Null for everybody but the super user. */
  users: UserTools | null
  /** Keeps this function alive for work that goes on after its answer. */
  waitUntil(work: Promise<unknown>): void
  /** When this function is cut off, whatever it is doing. Such work has to be over by then. */
  cutOffTs(): number
}

/** The limit of the routes that start such work, for a server that cuts nothing off by itself. */
const LONGEST_MS = 800_000

// Kept between requests: they remember what no longer changes and how much may be asked.
// The shepherd uses them within its job, which counts its requests.
const rest = new KalshiRest({ fetch: countedFetch("capabilities") })
const history = createMinuteHistories(rest)

const refuseCheck = (): Promise<Response> =>
  Promise.reject(new Error("Only the super user may see how the system does."))

/** For one tenant: what belongs to another is out of reach of every handler. */
export function openTools(viewer: Viewer): Tools {
  const now = (): number => Date.now()
  const { store, openDb } = storageOf(viewer)
  const isOwner = isSuperUser(viewer)
  // Whoever comes in through a capability is an agent, also with the owner's own rights.
  const bot = async (side: BotSide): Promise<BotTools> => ({
    ...(await botTools(side, viewer)),
    caller: "agent",
  })
  return {
    store,
    openDb,
    signals: () => signalsFor(viewer),
    now,
    newId: randomUUID,
    env: process.env,
    bot,
    listedBot: (id) => onList(id, bot),
    backtest: {
      store,
      database: openDb,
      viewer,
      caller: "agent",
      now,
      newId: randomUUID,
    },
    rest,
    history,
    coinPrices: (coins) => loadKrakenPrices(coins),
    arxiv: (address) => askArxiv(address),
    askProvider: fetch,
    wait: (ms) => sleep(ms),
    // How the system does is the super user's alone: `system` in `registry.ts`, and here again.
    checks: isOwner
      ? {
          jobs: () => deployedJobsHealth(() => Promise.resolve(viewer)),
          recorder: deployedRecorderHealth,
          kalshi: deployedCheck,
        }
      : { jobs: refuseCheck, recorder: refuseCheck, kalshi: refuseCheck },
    startJob,
    coding: isOwner ? codingServer(process.env) : null,
    issues: isOwner ? issueServer(process.env) : null,
    studies: isOwner ? studiesOf(process.env) : null,
    users: isOwner ? userTools(viewer) : null,
    waitUntil,
    cutOffTs: () => getDeadline()?.getTime() ?? now() + LONGEST_MS,
  }
}
