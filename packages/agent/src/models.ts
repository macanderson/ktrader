/**
 * Which model answers: the cheapest one on OpenRouter that is good enough for the job.
 *
 * "Good enough" is a grade from 1 to 3 that a person gave each model below. "Cheapest" is
 * worked out for every request from OpenRouter's own prices, which are read at run time and
 * never written down here. A turn starts at the lowest grade that fits what was asked and
 * goes up when an answer shows that the model is not up to it (`turn.ts`).
 */

export type Grade = 1 | 2 | 3

export interface Candidate {
  /** OpenRouter's id. */
  id: string
  /**
   * 1: finds and calls the right tool and sums up the answer.
   * 2: plans several steps, writes a rule, compares strategies.
   * 3: what is left when nothing else managed.
   */
  grade: Grade
}

/** In the order in which they are tried when the prices cannot be read. */
export const CANDIDATES: readonly Candidate[] = [
  { id: "z-ai/glm-5.3-flash", grade: 1 },
  { id: "openai/gpt-6-luna", grade: 1 },
  { id: "google/gemini-3.5-flash-lite", grade: 1 },
  { id: "anthropic/claude-haiku-5.5", grade: 2 },
  { id: "z-ai/glm-5.3", grade: 2 },
  { id: "google/gemini-3.8-flash", grade: 2 },
  { id: "deepseek/deepseek-v4-pro", grade: 2 },
  { id: "anthropic/claude-sonnet-5.6", grade: 3 },
  { id: "openai/gpt-6.1-sol", grade: 3 },
  { id: "anthropic/claude-opus-5.6", grade: 3 },
]

/** A list from the settings: "z-ai/glm-5.3:2, openai/gpt-6-luna:1". Null when it is not one. */
export function parseCandidates(text: string): Candidate[] | null {
  const found = text
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => /^([\w.-]+\/[\w.-]+(?::[a-z]+)?):([123])$/.exec(part))
  if (found.length === 0 || found.includes(null)) return null
  return found.map((one) => ({
    id: one?.[1] ?? "",
    grade: Number(one?.[2]) as Grade,
  }))
}

/** One candidate with what OpenRouter says about it. Prices are in dollars for one token. */
export interface Offer extends Candidate {
  /** Null when the catalog could not be read. */
  price: { input: number; cached: number; output: number } | null
  /** Tokens that fit in, the answer included. */
  context: number | null
}

const HOUR = 3_600_000

/** The catalog is public and needs no key. Read at most once an hour, and the last one is kept when it fails. */
export function catalog(
  candidates: readonly Candidate[],
  { now, fetch: send = fetch }: { now: () => number; fetch?: typeof fetch }
): () => Promise<readonly Offer[]> {
  const unknown = candidates.map((one) => ({
    ...one,
    price: null,
    context: null,
  }))
  let kept: readonly Offer[] = unknown
  let readTs = Number.NEGATIVE_INFINITY
  let reading: Promise<void> | null = null

  async function read(): Promise<void> {
    try {
      const answer = await send("https://openrouter.ai/api/v1/models", {
        signal: AbortSignal.timeout(5_000),
      })
      if (!answer.ok) throw new Error(`the catalog answered ${answer.status}`)
      const offers = offersFrom(await answer.json(), candidates)
      if (offers.length > 0) kept = offers
      readTs = now()
    } catch {
      // Not now. The next turn asks again after a minute.
      readTs = now() - HOUR + 60_000
    }
  }
  return async () => {
    if (now() - readTs >= HOUR)
      await (reading ??= read().finally(() => (reading = null)))
    return kept
  }
}

/** The candidates that OpenRouter has today and that can call tools. */
export function offersFrom(
  answer: unknown,
  candidates: readonly Candidate[]
): Offer[] {
  const rows = (answer as { data?: unknown } | null)?.data
  if (!Array.isArray(rows)) return []
  const byId = new Map(
    rows.map((row: Record<string, unknown> | null) => [row?.id, row])
  )
  return candidates.flatMap((one) => {
    const row = byId.get(one.id)
    const pricing = row?.pricing as Record<string, unknown> | undefined
    const input = Number(pricing?.prompt)
    const output = Number(pricing?.completion)
    const calls = row?.supported_parameters
    if (!(input >= 0) || !(output >= 0)) return []
    if (Array.isArray(calls) && !calls.includes("tools")) return []
    const cached = Number(pricing?.input_cache_read ?? input)
    const context = Number(row?.context_length)
    return [
      {
        ...one,
        price: { input, output, cached: cached >= 0 ? cached : input },
        context: context > 0 ? context : null,
      },
    ]
  })
}

/** What an answer usually takes. Only the order of the models rests on it. */
const USUAL_OUTPUT = 600

/**
 * The models to try, best first: all of the needed grade or above, the cheapest for a
 * request of this size in front, then those below it as a last resort.
 *
 * @param held The model that answered before in this turn. Its prompt is in the provider's
 *   cache, so most of it costs less there.
 */
export function rank(
  offers: readonly Offer[],
  {
    grade,
    tokens,
    held,
  }: { grade: Grade; tokens: number; held?: string | null }
): Offer[] {
  const costOf = ({ id, price }: Offer): number =>
    price === null
      ? 0
      : tokens * (id === held ? price.cached : price.input) +
        USUAL_OUTPUT * price.output
  const fits = offers.filter(
    ({ context }) => context === null || tokens * 1.2 + 4_000 < context
  )
  const sorted = fits
    .map((offer) => ({ offer, cost: costOf(offer) }))
    // The sort is stable: without prices the order of the list stays.
    .sort((a, b) => a.cost - b.cost)
    .map(({ offer }) => offer)
  return [
    ...sorted.filter((one) => one.grade >= grade),
    ...sorted.filter((one) => one.grade < grade).reverse(),
  ]
}

const HARD =
  /\b(?:design|build|create|write|invent|improve|optimi[sz]e|tune|compare|analy[sz]e|why|explain|review|plan|research|investigate)\b[^.?!]*\b(?:strateg|rule|backtest|edge|loss|losing|perform|result|drawdown|bot)/i

/** The grade a message starts with. Most are a question that one or two tools answer. */
export const gradeFor = (message: string): Grade =>
  message.length > 600 || HARD.test(message) ? 2 : 1

/** Roughly how many tokens a request is. A bit too many is better than too few. */
export const tokensIn = (request: unknown): number =>
  Math.ceil(JSON.stringify(request).length / 3.5)
