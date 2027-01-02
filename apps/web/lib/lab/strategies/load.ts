/**
 * What the Strategies tab of the Lab shows: the strategies of the code catalog, which the bots
 * trade, with every version, and what the store of the Lab has beside them (ADR 0014): when a
 * version was published or withdrawn, the experiments for and against it, and the strategies
 * and versions that are in the store alone. No result of a test or a bot is here: what a
 * version made is on its own page, `/strategies/<version>`. Those that the owner deleted are
 * marked, not left out.
 *
 * The page does not need the store. Without it, it shows the catalog.
 */
import type { Rule } from "@ktrader/core"
import { type RuleChange, ruleChanges } from "@ktrader/core/rules/rule-changes"
import { ruleInWords } from "@ktrader/core/rules/describe"
import { type StrategyBody, toRule } from "@ktrader/core/strategy/body"
import {
  type CatalogStrategy,
  type CatalogVersion,
  findStrategy,
  STRATEGIES,
} from "@ktrader/core/strategy/catalog"
import type {
  StrategyRecord,
  StrategyVersionRecord,
} from "@ktrader/core/strategy/record"
import {
  type Db,
  listStrategies,
  NO_STRATEGY_STORE,
  readStrategyRecord,
} from "@ktrader/db"

import type { BotTools } from "@/app/api/bot/service"
import { readDeletedStrategies } from "@/app/strategies/deleted"
import {
  type BesideVersion,
  experimentsBeside,
} from "@/server/capabilities/strategy-experiments"
import { logError } from "@/server/log"

export interface LabVersion {
  /** "learned-odds@2" */
  id: string
  n: number
  name: string
  note: string
  /** The rule in one or two sentences. */
  rule: string
  /** Whether the owner deleted it: no list to pick from offers it. */
  isDeleted: boolean
  /** Whether the code has it. A bot can trade only such a version, and only such a one has a page with tests. */
  isInCode: boolean
}

export interface LabStrategy {
  /** "learned-odds" */
  id: string
  name: string
  /** What it bets on. */
  note: string
  /** The kinds of contract that its versions trade, each once. */
  markets: string[]
  /** Newest first. */
  versions: LabVersion[]
}

/** A version with its history, for the page of one strategy. */
export interface LabVersionWhole extends LabVersion {
  /** What is another than in the version before it. Empty for the first one. */
  changes: RuleChange[]
  /** UTC days, as 2026-12-30. Null before that, and when the store does not say. */
  published: string | null
  withdrawn: string | null
  /** The experiments that test it, led to it or speak against it. */
  experiments: BesideVersion[]
}

export interface LabStrategyWhole extends LabStrategy {
  /** Who loses what it earns. Null when nobody has said. */
  payer: string | null
  /** When it was given up, and why. */
  retired: { day: string; why: string } | null
  versions: LabVersionWhole[]
}

const marketOf = (rule: Rule): string =>
  ruleInWords(rule).parts.find(({ label }) => label === "Market")?.text ??
  rule.market

type Deleted = ReadonlySet<string>

/** One version from the code or from the store alone, with its rule. */
type Known = Pick<
  CatalogVersion,
  "id" | "n" | "name" | "note" | "rule" | "hash"
> & { isInCode: boolean }

/** The size says nothing here: the words of a rule name it only as a part of its own. */
const ruleOf = (body: StrategyBody): Rule =>
  toRule(body, { kind: "contracts", contracts: 1 })

/** Those of the code, and then those that the store has beside them, in the order of their numbers. */
function versionsOf(
  catalog: readonly CatalogVersion[],
  stored: readonly StrategyVersionRecord[]
): Known[] {
  const inCode = new Set(catalog.map(({ id }) => id))
  return [
    ...catalog.map((version) => ({ ...version, isInCode: true })),
    ...stored
      .filter(({ id }) => !inCode.has(id))
      .map(({ id, n, name, note, body, contentHash }) => ({
        ...{ id, n, name, note, rule: ruleOf(body), hash: contentHash },
        isInCode: false,
      })),
  ].sort((a, b) => a.n - b.n)
}

const shownVersion = (
  { id, n, name, note, rule, hash, isInCode }: Known,
  deleted: Deleted
): LabVersion => ({
  ...{ id, n, name, note, isInCode },
  rule: ruleInWords(rule).sentence,
  isDeleted: deleted.has(hash),
})

/** `catalog` is null for a strategy that is in the store alone, and `stored` for one that is in the code alone. */
interface Both {
  catalog: CatalogStrategy | null
  stored: StrategyRecord | null
}

const aboutOf = ({
  catalog,
  stored,
}: Both): Pick<LabStrategy, "id" | "name" | "note"> | null =>
  catalog ??
  (stored && { id: stored.id, name: stored.name, note: stored.thesis })

const knownOf = ({ catalog, stored }: Both): Known[] =>
  versionsOf(catalog?.versions ?? [], stored?.versions ?? [])

const marketsOf = (versions: readonly Known[]): string[] => [
  ...new Set(versions.map(({ rule }) => marketOf(rule))),
]

function shown(both: Both, deleted: Deleted): LabStrategy[] {
  const about = aboutOf(both)
  const versions = knownOf(both)
  return about === null
    ? []
    : [
        {
          ...{ id: about.id, name: about.name, note: about.note },
          markets: marketsOf(versions),
          versions: versions.map((one) => shownVersion(one, deleted)).reverse(),
        },
      ]
}

type Tools = Pick<BotTools, "store" | "viewer" | "openDb" | "caller">

export const DELETED_PROBLEM =
  "File storage did not answer, so the page cannot say which strategies you deleted. Load the page again in a minute."
export const STORE_PROBLEM =
  "The database did not answer, so the dates and the experiments of the strategies are missing. Load the page again in a minute."
/** The code is what bots trade, so its rule is the one that is shown. */
export const differsProblem = (ids: readonly string[]): string =>
  `The database has another rule under the same name for ${ids.join(", ")}. The page shows the rule that bots trade.`

/** The hashes of what the owner deleted. None, and a problem that says so, when storage does not answer. */
async function readDeleted({
  store,
  viewer,
}: Tools): Promise<{ deleted: Deleted; problems: string[] }> {
  try {
    const gone = await readDeletedStrategies(store, viewer)
    return { deleted: new Set(gone.map(({ hash }) => hash)), problems: [] }
  } catch (error) {
    logError("reading which strategies were deleted", error)
    return { deleted: new Set(), problems: [DELETED_PROBLEM] }
  }
}

/** What `read` finds in the store of the Lab, or `nothing` without a database or before its tables are there. */
async function fromStore<T>(
  { openDb }: Tools,
  nothing: T,
  read: (db: Db) => Promise<T>
): Promise<{ stored: T; problems: string[] }> {
  try {
    const db = await openDb()
    return { stored: db ? await read(db) : nothing, problems: [] }
  } catch (error) {
    logError("reading the strategies of the Lab", error)
    return { stored: nothing, problems: [STORE_PROBLEM] }
  }
}

/** In the order of the catalog, and then those of the store alone. */
export async function readLabStrategies(
  tools: Tools
): Promise<{ strategies: LabStrategy[]; problems: string[] }> {
  const [{ deleted, problems }, { stored, problems: storeProblems }] =
    await Promise.all([
      readDeleted(tools),
      fromStore<StrategyRecord[]>(tools, [], async (db) => {
        const all = await listStrategies(db, tools.viewer)
        return all === NO_STRATEGY_STORE ? [] : all
      }),
    ])
  const both: Both[] = [
    ...STRATEGIES.map((catalog) => ({
      catalog,
      stored: stored.find(({ id }) => id === catalog.id) ?? null,
    })),
    ...stored
      .filter(({ id }) => findStrategy(id) === null)
      .map((one) => ({ catalog: null, stored: one })),
  ]
  return {
    strategies: both.flatMap((one) => shown(one, deleted)),
    problems: [...problems, ...storeProblems],
  }
}

const dayOf = (ts: number | null | undefined): string | null =>
  ts == null ? null : new Date(ts).toISOString().slice(0, 10)

interface Stored {
  strategy: StrategyRecord | null
  experiments: ReadonlyMap<string, BesideVersion[]>
}
const NOTHING_STORED: Stored = { strategy: null, experiments: new Map() }

/** `found` is null when neither the catalog nor the store has a strategy with this id. */
export async function readLabStrategy(
  id: string,
  tools: Tools
): Promise<{ found: LabStrategyWhole | null; problems: string[] }> {
  const catalog = findStrategy(id)
  const [{ deleted, problems }, { stored, problems: storeProblems }] =
    await Promise.all([
      readDeleted(tools),
      fromStore<Stored>(tools, NOTHING_STORED, async (db) => {
        const strategy = await readStrategyRecord(db, tools.viewer, id)
        const experiments = await experimentsBeside(db, tools, id)
        return strategy === NO_STRATEGY_STORE ||
          experiments === NO_STRATEGY_STORE
          ? NOTHING_STORED
          : { strategy, experiments }
      }),
    ])
  const { strategy, experiments } = stored
  const both = { catalog, stored: strategy }
  const [about] = shown(both, deleted)
  if (!about)
    return { found: null, problems: catalog ? problems : storeProblems }
  const known = knownOf(both)
  const record = new Map(strategy?.versions.map((one) => [one.id, one]))
  const differs = known.filter(({ id: versionId, hash }) => {
    const there = record.get(versionId)
    return there !== undefined && there.contentHash !== hash
  })
  const versions = known.map((one, index): LabVersionWhole => {
    const before = known[index - 1]
    return {
      ...shownVersion(one, deleted),
      changes: before ? ruleChanges(before.rule, one.rule) : [],
      published: dayOf(record.get(one.id)?.publishedTs),
      withdrawn: dayOf(record.get(one.id)?.withdrawnTs),
      experiments: experiments.get(one.id) ?? [],
    }
  })
  const retired = dayOf(strategy?.retiredTs)
  return {
    found: {
      ...about,
      payer: strategy?.payer ?? null,
      retired:
        retired === null
          ? null
          : { day: retired, why: strategy?.retiredWhy ?? "" },
      versions: versions.reverse(),
    },
    problems: [
      ...problems,
      ...storeProblems,
      ...(differs.length > 0
        ? [differsProblem(differs.map((one) => one.id))]
        : []),
    ],
  }
}
