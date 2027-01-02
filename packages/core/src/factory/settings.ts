/** The numbers of the judge for programs. Each says where it comes from. */

/**
 * Names how the judge counts. One that counts another way gets another name, and starts without checks.
 * `FORM` of `.github/checks/judge.mjs` in the private repository follows it: a line of another form is not read.
 */
export const PROGRAM_JUDGE_FORM = "p2"

/** The forms whose first reading lets a candidate into the forward judge. Never add one that has written lines. */
const ADMITTING_FORMS: readonly string[] = ["p2"]

/** The share of all proven programs that may be false: the owner's number, as for the JSON rules. */
export const ACCEPTED_FALSE = 0.1

/**
 * Whether a first reading lets a candidate into the forward judge, and so to paper. On since both guards passed their
 * test. Days that were saved a minute early are seen by neither of them, so a first reading admits nobody to real
 * money (`Standing.admittedTo`). Decided by the lead session, 1 January 2027 (no ADR number: cloud session), after
 * 300 made-up batches were seen.
 */
export const FIRST_READING_ADMITS = ADMITTING_FORMS.includes(PROGRAM_JUDGE_FORM)

/**
 * What every batch of first readings holds, and when its words are not believed any more. 20 fakes and 2 misses are
 * given. The others were found on made-up batches (`guards-study.ts`, seeds 301 to 600), as the smallest that hold,
 * and held once more on fresh ones with this code (seeds 601 to 900). The second figures are:
 * - 3 plants of size 1.25: an honest judge is in false doubt in 4.6% of its batches (limit 5%, so narrowly), and one that finds
 *   half of what it should is shown within 5.
 * - `margin` 3: an honest judge is still on after 120 batches in 96.4% of runs (limit 95%). One that lets one fake
 *   of twenty pass is off within 8 batches in 95%. So when the sum switches the first reading off, the admissions of
 *   the last `recall` batches go back into doubt, the one that switched it off among them (`bookOf`).
 * - `canaryBar` 3.82: 3.72 times the spread of an honest canary that trades for nothing. 0 alarms in 300 honest
 *   batches, 300 in 300 whose lab was one minute early.
 */
export const PROGRAM_BATCH = {
  fakes: 20,
  plants: 3,
  plantSize: 1.25,
  margin: 3,
  misses: 2,
  recall: 8,
  canaryBar: 3.82,
} as const

/** How `bookOf` and `readingsDue` read the ledger for the judge of today. */
export const BOOK = { form: PROGRAM_JUDGE_FORM, ...PROGRAM_BATCH } as const

/**
 * How many live days a candidate gets for 28 that were read, and how many errors they have to lie above nothing.
 * Decided 1 January 2027 by the agent that built it (no ADR number: cloud session), by a test on made-up days whose
 * rule was written down before (`forward-study.ts`). On fresh seeds 97.6% of the true ones get there that the first bar
 * just asks for, 1.8% of the worthless ones, and 3.4% of those that stop at their best moment: 1,500 of each, limits
 * 95% and 5%. 56 days were too few: 93.6% of the true ones.
 */
export const AGREEMENT = { days: 70, bar: 2.2 } as const

/**
 * Start values of the loop (`loop.ts`), from the spec of the factory in the private repository. None is a limit that
 * anybody set: what may be spent and how many work at once is in `LoopWish`. Each gives way to one that solves more
 * planted tests for a dollar.
 */
export const LOOP = {
  /** A worker that says nothing for this long is taken for dead. One that works longer says so in between. */
  leaseMs: 15 * 60_000,
  /** In a row. Then the ticket sleeps, and a repair of it is asked for. */
  failures: 3,
  /** How long a repair sleeps that failed so often itself. */
  repairSleepMs: 7 * 86_400_000,
  /** Without a finished test, and without a new idea, this long is a fault. */
  idleTestMs: 48 * 3_600_000,
  idleIdeaMs: 7 * 86_400_000,
  /** New ideas are asked for while fewer wait for their test. */
  ideasAhead: 5,
  /** From this day of a month on, a batch with fakes and plants is asked for when the month has had none. */
  plantsFromDay: 20,
  /** A reading that began this long ago and has no answer was left by whoever began it. */
  answerMs: 86_400_000,
  /** What one ticket may cost is the dearest of its job in this time. */
  dearestMs: 7 * 86_400_000,
  /** Letters of a task and of its parts, and of an error. A row takes 20,000, and a task holds two parts or an error. */
  taskLetters: 19_000,
  partLetters: 9_000,
  errorLetters: 4_000,
  /** The most letters of what a worker is told about its ticket beside the task: a page. Of one field of a card in it. */
  contextLetters: 4_000,
  fieldLetters: 500,
  /** A worker that asked, or reported, this lately is there. Then the loop counts on it for a critique. */
  thereMs: 2 * 3_600_000,
  /** A critique that nobody took for this long is dropped, whoever is there, and the test goes on without it. */
  critiqueMs: 86_400_000,
  /**
   * The share of the tickets for ideas that an engine keeps that does worse than chance, how many of its ideas have to end
   * before anybody says so, and over how many of the last tickets the shares are counted.
   */
  engineLeast: 0.03,
  engineIdeas: 10,
  engineTickets: 50,
  /** What a run counts when nobody says what it cost and nothing is known yet: 2 dollars, a million tokens. */
  assumed: { cost: 2_000_000, usage: 1_000_000 },
  /** The record that an engine or a kind of payer without one starts from: one of its ideas in twenty passes. */
  prior: { passed: 1, tried: 20 },
} as const
