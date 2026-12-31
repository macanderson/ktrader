/**
 * Anthropic's own models: which is the newest, how hard each can think and what each costs.
 * The list comes from Anthropic (`listClaudes` in `anthropic.ts`), so a new model needs no
 * change here. Only its price does. Pure, so the panel reads this file too.
 */
import { type Effort, EFFORTS } from "./provider"

export interface Claude {
  id: string
  /** As Anthropic writes it: "Claude Opus 5.6". */
  name: string
  createdTs: number
  /** Empty for a model that takes none. */
  efforts: Effort[]
  /** Whether it decides by itself how long to think. */
  thinks: boolean
}

export const FAMILIES = ["opus", "sonnet", "haiku", "fable"] as const
export type Family = (typeof FAMILIES)[number]

const NEWEST = "newest:"
/** Stands for the newest model of a family, whichever that is when a message is sent. */
export const newestOf = (family: Family): string => `${NEWEST}${family}`

export const DEFAULT_MODEL = newestOf("opus")
export const DEFAULT_EFFORT: Effort = "medium"

export const familyOf = (id: string): Family | null =>
  FAMILIES.find((family) => id.split("-").includes(family)) ?? null

const known = (id: string, name: string): Claude => ({
  id,
  name,
  createdTs: 0,
  efforts: [...EFFORTS],
  thinks: true,
})

/** Stands in while Anthropic's list cannot be read, as before there is a key. */
export const KNOWN_CLAUDES: readonly Claude[] = [
  known("claude-opus-5-6", "Claude Opus 5.6"),
  known("claude-sonnet-5-6", "Claude Sonnet 5.6"),
  known("claude-haiku-5-5", "Claude Haiku 5.5"),
  known("claude-fable-5-2", "Claude Fable 5.2"),
]

/** The newest model of each family that is on the list. */
export const newestClaudes = (
  claudes: readonly Claude[]
): { family: Family; claude: Claude }[] =>
  FAMILIES.flatMap((family) => {
    const [claude] = claudes
      .filter(({ id }) => familyOf(id) === family)
      .sort((a, b) => b.createdTs - a.createdTs)
    return claude ? [{ family, claude }] : []
  })

/** The model that a setting means. Anthropic says so itself when a name is none. */
export function claudeFor(model: string, claudes: readonly Claude[]): Claude {
  if (model.startsWith(NEWEST)) {
    const isMeant = ({ family }: { family: Family }): boolean =>
      newestOf(family) === model
    const found =
      newestClaudes(claudes).find(isMeant) ??
      newestClaudes(KNOWN_CLAUDES).find(isMeant)
    if (found) return found.claude
  }
  return claudes.find(({ id }) => id === model) ?? known(model, model)
}

/** The effort that a model takes: the one that is wanted, or else the next lower one that it knows. */
export const effortFor = (
  { efforts }: Pick<Claude, "efforts">,
  wanted: Effort | null
): Effort | null =>
  wanted === null
    ? null
    : (EFFORTS.slice(0, EFFORTS.indexOf(wanted) + 1)
        .reverse()
        .find((effort) => efforts.includes(effort)) ??
      efforts[0] ??
      null)

/** Dollars for a million tokens: read, read from the cache, written. platform.claude.com, "Pricing". */
const PRICES: Readonly<Record<string, readonly [number, number, number]>> = {
  "claude-fable-5-2": [8, 0.2, 40],
  "claude-fable-5-1": [10, 0.25, 50],
  "claude-fable-5": [10, 1, 50],
  "claude-opus-5-6": [4, 0.2, 20],
  "claude-opus-5-5": [4, 0.2, 20],
  "claude-opus-5": [5, 0.5, 25],
  "claude-opus-4-8": [5, 0.5, 25],
  "claude-opus-4-7": [5, 0.5, 25],
  "claude-opus-4-6": [5, 0.5, 25],
  "claude-sonnet-5-6": [2, 0.1, 10],
  "claude-sonnet-5-5": [2, 0.1, 10],
  "claude-sonnet-5": [2, 0.2, 10],
  "claude-sonnet-4-6": [3, 0.3, 15],
  "claude-haiku-5-5": [0.1, 0.01, 0.5],
  "claude-haiku-4-5": [1, 0.1, 5],
}
/** What goes into the cache costs this much more than what is only read. It stays there for 5 minutes. */
const INTO_CACHE = 1.25
/** Above this many tokens read, everything costs this many times as much. */
const LONG: Readonly<Record<string, { above: number; times: number }>> = {
  "claude-haiku-5-5": { above: 100_000, times: 5 },
}

export interface TokensUsed {
  read: number
  cached: number
  intoCache: number
  written: number
}

/** What an answer cost in dollars, or null for a model whose price is not known here. */
export function costOf(
  model: string,
  { read, cached, intoCache, written }: TokensUsed
): number | null {
  const id = model.replace(/-\d{8}$/, "")
  const price = PRICES[id]
  if (!price) return null
  const [forRead, forCached, forWritten] = price
  const long = LONG[id]
  const times = long && read + cached + intoCache > long.above ? long.times : 1
  return (
    ((read * forRead +
      intoCache * forRead * INTO_CACHE +
      cached * forCached +
      written * forWritten) *
      times) /
    1_000_000
  )
}

/** What an answer counts against a limit when nobody says what it cost: its tokens at the price of its model, or at the dearest one that is known here. */
export const assumedCost = (model: string, used: TokensUsed): number =>
  costOf(model, used) ??
  Math.max(...Object.keys(PRICES).map((id) => costOf(id, used) ?? 0))
