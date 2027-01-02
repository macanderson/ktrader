/**
 * What the Strategies tab of the Lab shows: the strategies of the code catalog, with every
 * version, and no result. Those that the owner deleted are marked, not left out. What a
 * version made is on its own page, `/strategies/<version>`.
 */
import type { Rule } from "@ktrader/core"
import { ruleInWords } from "@ktrader/core/rules/describe"
import {
  type CatalogStrategy,
  findStrategy,
  STRATEGIES,
} from "@ktrader/core/strategy/catalog"

import type { BotTools } from "@/app/api/bot/service"
import { readDeletedStrategies } from "@/app/strategies/deleted"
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

const marketOf = (rule: Rule): string =>
  ruleInWords(rule).parts.find(({ label }) => label === "Market")?.text ??
  rule.market

type Deleted = ReadonlySet<string>

const shown = (
  { id, name, note, versions }: CatalogStrategy,
  deleted: Deleted
): LabStrategy => ({
  id,
  name,
  note,
  markets: [...new Set(versions.map(({ rule }) => marketOf(rule)))],
  versions: versions
    .map((version) => ({
      id: version.id,
      n: version.n,
      name: version.name,
      note: version.note,
      rule: ruleInWords(version.rule).sentence,
      isDeleted: deleted.has(version.hash),
    }))
    .reverse(),
})

type Tools = Pick<BotTools, "store" | "viewer">

export const DELETED_PROBLEM =
  "File storage did not answer, so the page cannot say which strategies you deleted. Load the page again in a minute."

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

/** In the order of the catalog. */
export async function readLabStrategies(
  tools: Tools
): Promise<{ strategies: LabStrategy[]; problems: string[] }> {
  const { deleted, problems } = await readDeleted(tools)
  return { strategies: STRATEGIES.map((one) => shown(one, deleted)), problems }
}

/** `found` is null when the catalog has no strategy with this id. */
export async function readLabStrategy(
  id: string,
  tools: Tools
): Promise<{ found: LabStrategy | null; problems: string[] }> {
  const one = findStrategy(id)
  if (!one) return { found: null, problems: [] }
  const { deleted, problems } = await readDeleted(tools)
  return { found: shown(one, deleted), problems }
}
