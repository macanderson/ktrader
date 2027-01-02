/**
 * The loop of the search for strategies: one run carries the round of the day on, or begins
 * the next one. `docs/search.md` has the whole, `@ktrader/core/search/README.md` the map of
 * what it runs.
 *
 * - **Off until somebody turns it on**, and it runs only with a plan and a proof
 *   (`loopProblem`). Turned off in the middle it stops within a minute and keeps its place.
 * - **Once at a time.** It takes a lease, and its state is written over the version that it
 *   read: a run that lost its lease cannot write over one that has it.
 * - **After a crash** the next run goes on behind the last save. The rules are always in the
 *   same order, so what was lost is scored again and counted once.
 * - **Within its limit.** `minutesADay` of computing on a UTC day, and it rests as long as
 *   it works, so that whoever shares the process has half of it.
 * - **It waits and says so** when every lane is through. It never scores the same rule on the
 *   same dataset again.
 *
 * It writes its own documents, one experiment a round in the registry, and candidates. It
 * starts no bot, changes none and touches no money. Who gives a candidate its paper bot is
 * an agent, through the capabilities, as an act of its own (`docs/shepherd.md`).
 */
import { looksOf } from "@ktrader/core/search/looks"
import type { Looks } from "@ktrader/core/search/looks"
import { together } from "@ktrader/core/search/coverage"
import { featureKey, searchRuleWords } from "@ktrader/core/search/rule"
import {
  axesOf,
  cutsOn,
  planProblem,
  variantsOf,
} from "@ktrader/core/search/plan"
import type { Lane, SearchPlan } from "@ktrader/core/search/plan"
import { newRound, roundSteps, survivorsOf } from "@ktrader/core/search/round"
import type { Ledger, RoundState } from "@ktrader/core/search/round"
import { scorerOf } from "@ktrader/core/search/score"
import type { Scorer } from "@ktrader/core/search/score"
import { NO_EDGE_LEVEL, TIERS_VERSION } from "@ktrader/core/search/tiers"
import { independentEdges } from "@ktrader/core/search/together"
import type { Db, DocumentStore, Viewer } from "@ktrader/db"

import { takeLease } from "../jobs/lease"
import type { Lease } from "../jobs/lease"
import { sentenceOf } from "../jobs/learn"
import type { JobReport, JobTools } from "../jobs/report"
import { abortAt, reportOf, sleep } from "../jobs/report"
import { DATASETS } from "../jobs/history"
import { writeCandidates } from "./candidates"
import { datasetProblem, marketsIn, shutFrom } from "./days"
import { beginExperiment, endExperiment } from "./experiment"
import {
  FIRST_SETTINGS,
  FIRST_STATE,
  HASH_LENGTH,
  ROUNDS_KEPT,
  scoredDocument,
  settingsDocument,
  stateDocument,
  tracksDocument,
} from "./records"
import type {
  RoundNote,
  SearchProof,
  SearchSettings,
  SearchState,
} from "./records"
import { storedDays, storedTrack } from "./tracks"

export const SEARCH_LEASE = "search"

const SECOND = 1_000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const END_MARGIN_MS = 30 * SECOND
const LEASE_MARGIN_MS = 30 * SECOND
/** How long it works before it writes down where it is. A crash loses no more than this. */
const SAVE_EVERY_MS = 30 * SECOND
/** How long it works before it lets others have the processor, for as long. */
const WORK_MS = 50

export interface SearchRequest extends JobTools {
  viewer: Viewer
  /** The registry of experiments lives in Postgres. Without it no round begins. */
  openDb: () => Promise<Db | null>
}

export interface SearchDid {
  state: "off" | "waiting" | "working" | "busy" | "no_file_storage"
  /** Rules that this run scored. */
  scored: number
  /** The round that it worked on. */
  round: number | null
  /** Milliseconds of computing. */
  worked: number
  problem: string | null
}

export const planName = ({ id, version }: Pick<SearchPlan, "id" | "version">) =>
  `${id}@${version.toString()}`

/** Why the loop may not run with these settings, in one sentence. Null when it may. */
export function loopProblem({
  plan,
  proof,
}: Pick<SearchSettings, "plan" | "proof">): string | null {
  if (!plan) return "It has no plan."
  const data = datasetProblem(plan.dataset)
  if (data !== null) return data
  const series = DATASETS.find(({ id }) => id === plan.dataset)?.series ?? ""
  const wrong = planProblem(plan, shutFrom(series))
  if (wrong !== null) return wrong
  return proofProblem(plan, proof)
}

export function proofProblem(
  plan: SearchPlan,
  proof: SearchProof | null
): string | null {
  if (!proof)
    return "Nobody has shown that its numbers are those of the backtest and that days without an edge send nothing on."
  if (proof.plan !== planName(plan) || proof.tiers !== TIERS_VERSION)
    return "Its proof is about another plan or other bars. Run the made-up rounds again."
  if (!(proof.parityRules >= 20) || proof.parityOff !== 0)
    return "Its numbers are not those of the backtest on twenty rules or more."
  if (!(proof.emptyRounds >= 100))
    return "Fewer than 100 rounds were run on days without an edge."
  if (proof.emptyPassed / proof.emptyRounds > NO_EDGE_LEVEL)
    return "Days without an edge send rules on more often than the level allows."
  return proof.plantedRounds > 0 && proof.plantedFound > 0
    ? null
    : "It never found an edge that was planted."
}

export async function runSearch(
  request: SearchRequest
): Promise<JobReport<SearchDid>> {
  const { store, clock } = request
  const startedTs = clock.now()
  const did: SearchDid = {
    ...{ state: "off", scored: 0, round: null, worked: 0, problem: null },
  }
  let left: string | null = null
  const done = () =>
    reportOf("search", request, startedTs, {
      did,
      left,
      failed: did.problem,
    })
  if (store.kind === "memory") {
    did.state = "no_file_storage"
    left = "The search needs file storage."
    return done()
  }
  const settings = (await settingsDocument.load(store)).value ?? FIRST_SETTINGS
  if (!settings.isOn) return done()
  const end = request.deadline - END_MARGIN_MS
  const { signal, cancel } = abortAt(clock, end, request.signal)
  let lease: Lease | null = null
  try {
    lease = await takeLease(
      store,
      SEARCH_LEASE,
      startedTs,
      request.deadline + LEASE_MARGIN_MS
    )
    if (!lease) {
      did.state = "busy"
      left = "Another run is searching right now."
      return done()
    }
    const loop = await openLoop(request, settings, end, signal, did)
    left = await loop()
  } catch (error) {
    if (!signal.aborted) did.problem = sentenceOf(error)
    left = "The next run goes on behind the last save."
  } finally {
    cancel()
    await lease?.release().catch(() => undefined)
  }
  return done()
}

/** Gives the work of one run. It answers with what is left. */
async function openLoop(
  request: SearchRequest,
  settings: SearchSettings,
  end: number,
  signal: AbortSignal,
  did: SearchDid
): Promise<() => Promise<string | null>> {
  const { store, clock } = request
  const loaded = await stateDocument.load(store)
  // Begun anew it would count from zero, and every bar with it.
  if (loaded.value === null && loaded.etag !== null)
    throw new Error(
      "The state of the search cannot be read. It stands still until it is put right, because a new one would forget how many rules were tried."
    )
  let state: SearchState = structuredClone(loaded.value ?? FIRST_STATE)
  let etag = loaded.etag
  const save = async (): Promise<void> => {
    state.ts = clock.now()
    const next = await stateDocument.replace(store, state, etag)
    if (next === null)
      throw new Error("Another run has written the state of the search.")
    etag = next
  }
  const wait = async (why: string, nextTs: number | null): Promise<string> => {
    did.state = "waiting"
    if (state.waitsFor !== why || state.nextTs !== nextTs) {
      state = { ...state, waitsFor: why, nextTs }
      await save()
    }
    return why
  }

  return async () => {
    const now = clock.now()
    // Candidates wait for their week, whatever else there is to do.
    if (await writeCandidates(request, state)) await save()
    const problem = loopProblem(settings)
    const { plan } = settings
    if (problem !== null || plan === null)
      return wait(problem ?? "It has no plan.", null)
    const today = Math.floor(now / DAY)
    if (state.spent.day !== today) state.spent = { day: today, ms: 0 }
    const most = settings.minutesADay * MINUTE
    if (state.spent.ms >= most)
      return wait(
        "It has computed for as long as it may today.",
        (today + 1) * DAY
      )
    if (state.round === null) {
      if (state.plan !== planName(plan))
        state = { ...state, plan: planName(plan), cuts: {}, lanes: {} }
      const nextTs = state.roundTs + settings.hoursBetween * HOUR
      if (state.roundTs > 0 && nextTs > now)
        return wait("It waits for the time of the next round.", nextTs)
      if (laneOf(plan, state) === null)
        return wait(
          "Every lane is through: all its rules were tried on these days. It goes on with a new plan.",
          null
        )
    } else if (state.plan !== planName(plan))
      return wait(
        `Round ${state.round.number.toString()} is not over and belongs to the plan ${state.plan ?? "before"}. Give that plan back, or let it end first.`,
        null
      )
    did.state = "working"
    const turn = pacer(request, end, signal, most - state.spent.ms)
    const spentBefore = state.spent.ms
    const counted = (): void => {
      did.worked = turn.worked()
      state.spent.ms = spentBefore + did.worked
    }

    const markets = await marketsIn(store, plan.dataset, plan.search, signal)
    await turn.rest()
    const looks = looksOf(markets, { learnFrom: markets })
    const scorer = scorerOf(looks)
    for (const axis of axesOf(plan)) {
      const key = featureKey(axis)
      if (key in state.cuts) continue
      state.cuts[key] = cutsOn(looks, plan, axis)
      await turn.rest()
    }
    const lane =
      plan.lanes.find(({ id }) => id === state.round?.lane) ??
      laneOf(plan, state)
    if (!lane) throw new Error("The round is about a lane that the plan lacks.")
    const variants = variantsOf(plan, lane, state.cuts)
    await turn.rest()
    const ledger = await readLedger(store, state.parts, plan.dataset)
    if (state.round === null) {
      const from = state.lanes[lane.id]?.next ?? 0
      state.lanes[lane.id] = { next: from, size: variants.length, lastTs: now }
      if (from >= variants.length) {
        // Only now is it known how many there are. The next run takes another lane.
        counted()
        await save()
        return "A lane is through. The next run takes another one."
      }
      const round = newRound(
        (state.rounds.at(-1)?.number ?? 0) + 1,
        plan,
        lane,
        from,
        variants.length
      )
      const refused = await beginExperiment(request, plan, lane, round, state)
      if (refused !== null) return wait(refused, null)
      state = { ...state, round, roundTs: now, waitsFor: null, nextTs: null }
      await save()
    }
    if (!state.round) throw new Error("There is no round.")
    did.round = state.round.number
    const began = state.round.scored
    const steps = roundSteps(
      {
        ...{ plan, lane, cuts: state.cuts, variants, looks, scorer, ledger },
        triesBefore: state.totals.effective,
        checkedBefore: state.checked.flatMap(({ dataset, rule }) =>
          dataset === plan.dataset ? [rule] : []
        ),
        openCheck: async () => {
          const kept = await marketsIn(store, plan.dataset, plan.check, signal)
          const there = looksOf(kept, { learnFrom: [...markets, ...kept] })
          return { looks: there, scorer: scorerOf(there) }
        },
      },
      state.round
    )
    let savedAt = 0
    const keep = async (): Promise<void> => {
      const fresh = steps.takeScored()
      // The part before the state: a crash in between writes the same part again.
      if (fresh.length > 0) {
        const part = scoredDocument(state.parts)
        const { etag: was } = await part.load(store)
        await part.replace(
          store,
          {
            dataset: plan.dataset,
            hashes: fresh.map(({ hash }) => hash).join(""),
            prints: fresh.map(({ print }) => print),
          },
          was
        )
        state.parts++
      }
      state.round = steps.state()
      did.scored = state.round.scored - began
      counted()
      await save()
      savedAt = turn.worked()
    }
    for (;;) {
      const isMore = await steps.step()
      await turn.rest()
      if (!isMore) break
      const isOver = turn.isOver()
      if (isOver || turn.worked() - savedAt >= SAVE_EVERY_MS) {
        await keep()
        if (isOver) return "The round goes on with the next run."
        const { value } = await settingsDocument.load(store)
        if (value?.isOn !== true) {
          did.state = "off"
          return "It was turned off. The round keeps its place."
        }
      }
    }
    await keep()
    await endRound(request, plan.dataset, state, looks, scorer)
    await writeCandidates(request, state)
    await save()
    return null
  }
}

/** The lane whose last round is the longest ago, of those with rules left. Null when all are through. */
function laneOf(plan: SearchPlan, { lanes }: SearchState): Lane | null {
  const open = plan.lanes.filter(({ id }) => {
    const lane = lanes[id]
    return !lane || lane.size === null || lane.next < lane.size
  })
  const lastOf = ({ id }: Lane): number => lanes[id]?.lastTs ?? 0
  return open.toSorted((a, b) => lastOf(a) - lastOf(b))[0] ?? null
}

/** Adds a round that is over to what stays of it. */
async function endRound(
  request: SearchRequest,
  dataset: string,
  state: SearchState,
  looks: Looks,
  scorer: Scorer
): Promise<void> {
  const { store, clock } = request
  const { round } = state
  if (!round) return
  const now = clock.now()
  const survivors = survivorsOf(round)
  const note: RoundNote = {
    ...{ number: round.number, lane: round.lane, plan: planName(round.plan) },
    ...{ startedTs: state.roundTs, endedTs: now },
    ...{ scored: round.scored, copies: round.copies },
    bar: round.bar?.t ?? 0,
    effective: round.bar?.effective ?? 0,
    passed: round.passed,
    replayed: round.replays.length,
    needBooks: round.needBooks,
    checked: round.checks.length,
    survived: survivors.length,
    experiment: await endExperiment(request, round),
  }
  const tracks = tracksDocument(round.number)
  const { etag } = await tracks.load(store)
  await tracks.replace(
    store,
    {
      tracks: round.stands.map(({ rule, hash }) =>
        storedTrack(looks, hash, scorer.trades(rule))
      ),
    },
    etag
  )
  const { totals, lanes } = state
  const lane = lanes[round.lane]
  state.lanes[round.lane] = {
    next: round.to,
    size: lane?.size ?? null,
    lastTs: state.roundTs,
  }
  state.totals = {
    scored: totals.scored + note.scored,
    copies: totals.copies + note.copies,
    effective: totals.effective + note.effective,
    passed: totals.passed + note.passed,
    replayed: totals.replayed + note.replayed,
    checked: totals.checked + note.checked,
    survived: totals.survived + note.survived,
  }
  state.coverage = together(state.coverage, round.coverage)
  state.rounds = [...state.rounds, note].slice(-ROUNDS_KEPT)
  state.checked.push(...checkedRules(round).map((rule) => ({ dataset, rule })))
  for (const { rule, hash, check } of survivors)
    state.survivors.push({
      ...{ hash, rule, check, dataset, round: round.number, ts: now },
      words: searchRuleWords(rule),
      ...{ candidate: null, candidateTs: null, waitsFor: null },
    })
  state.edges = independentEdges(
    await storedDays(store, state.survivors),
    round.number
  )
  state.round = null
}

const checkedRules = ({ checks, stands }: RoundState) =>
  checks.flatMap(({ hash }) =>
    stands.flatMap((one) => (one.hash === hash ? [one.rule] : []))
  )

async function readLedger(
  store: DocumentStore,
  parts: number,
  dataset: string
): Promise<Ledger> {
  const ledger: Ledger = { hashes: new Set(), prints: new Set() }
  for (let part = 0; part < parts; part++) {
    const { value } = await scoredDocument(part).load(store)
    if (!value)
      throw new Error(
        `Part ${part.toString()} of the scored rules is missing. Without it rules would be counted twice.`
      )
    if (value.dataset !== dataset) continue
    for (let at = 0; at < value.hashes.length; at += HASH_LENGTH)
      ledger.hashes.add(value.hashes.slice(at, at + HASH_LENGTH))
    for (const print of value.prints) ledger.prints.add(print)
  }
  return ledger
}

/** Counts the time of computing, and rests as long as it worked. */
function pacer(
  { clock }: Pick<SearchRequest, "clock">,
  end: number,
  signal: AbortSignal,
  most: number
) {
  let worked = 0
  let since = clock.now()
  return {
    worked: () => worked + (clock.now() - since),
    /** A run ends while there is time to save. */
    isOver: () =>
      signal.aborted || clock.now() >= end - 20 * SECOND || worked >= most,
    async rest(): Promise<void> {
      const took = clock.now() - since
      if (took < WORK_MS) return
      worked += took
      await sleep(clock, took)
      since = clock.now()
    },
  }
}
