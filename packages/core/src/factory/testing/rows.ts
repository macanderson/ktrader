/** Made-up rows for the tests of the ledger and the loop of the factory, here and in other packages. */
import type { IdeaCard } from "../answers"
import type { Draft, IdeaBody, TicketBody, WrittenLine } from "../ledger"
import { BOOK } from "../settings"

type DraftOf<Kind extends Draft["kind"]> = Extract<Draft, { kind: Kind }>

/** A new idea, as an engine writes it down. */
export const idea = (
  id: string,
  body: Partial<IdeaBody> = {},
  rest: Partial<DraftOf<"idea">> = {}
): DraftOf<"idea"> => ({
  ...{ id, rev: 1, kind: "idea", state: "new" },
  body: {
    ...{ mechanism: "Made up.", payer: "late buyers", footprint: "A jump." },
    ...{ prediction: "It falls back.", killTest: "Replay a month." },
    ...{ killIf: "No cent is left.", data: ["trades"], opens: "More." },
    ...{ paysCents: 2, tradesADay: 20, chance: 0.5, testDays: 28 },
    ...{ key: `${id}|jump|S|minutes`, engine: "papers@1", sleep: null },
    ...body,
  },
  ...{ by: "engine", cost: 1_000, usage: 100 },
  ...rest,
})

/** A card, as the author of an idea gives it back. */
export const card = (key: string, rest: Partial<IdeaCard> = {}): IdeaCard => ({
  ...{ mechanism: "Made up.", payer: "late buyers", footprint: "A jump." },
  ...{ prediction: "It falls back.", killTest: "Replay a month." },
  ...{ killIf: "No cent is left.", data: ["trades"], opens: "More." },
  ...{ paysCents: 2, tradesADay: 20, chance: 0.5, testDays: 28, key },
  ...rest,
})

/** A program that was frozen for the judge, with the key of its idea. */
export const freezeLine = (
  id: string,
  key: string,
  at = 0
): Extract<WrittenLine, { kind: "freeze" }> => ({
  ...{ form: BOOK.form, judge: "abc", kind: "freeze", at, id, key },
  ...{ program: id, commit: "c", parameters: [], variables: [] },
  ...{ trades: ["S"], reads: [], orders: "take", numbers: null, warmDays: 0 },
  ...{ mostContracts: 1, pace: { trades: 1, days: 1 }, openUntil: 0 },
})

/** A reading of one candidate with a clean check, and the start of it. */
export const readingLines = (
  id: string,
  word: "passed" | "not passed" | "broken",
  at: number
): [WrittenLine, WrittenLine] => [
  {
    ...{ form: BOOK.form, judge: "abc", kind: "started", at, ids: [id] },
    days: Array.from({ length: 28 }, (_, day) => at - (60 - day) * 86_400_000),
    ...{ seed: 1, isReplay: false },
  },
  {
    ...{ form: BOOK.form, judge: "abc", kind: "reading", at: at + 1, of: at },
    ...{ tries: 1, results: [{ id, word, sees: 2 }] },
    check: {
      ...{ at: at + 1, statedRate: 0.01, fakes: 20, fakesPassed: [] },
      ...{ fakesBroken: [], plantsFound: ["p"], plantsMissed: [] },
      canary: "quiet",
    },
    ...{ admits: true, numbers: null },
  },
]

/** A ticket that waits. */
export const ticket = (
  id: string,
  body: Partial<TicketBody> = {},
  rest: Partial<DraftOf<"ticket">> = {}
): DraftOf<"ticket"> => ({
  ...{ id, rev: 1, kind: "ticket", state: "waiting" },
  body: {
    ...{ job: "test", about: null, task: "Do it.", hasBegun: false },
    ...{ runs: 0, spent: null },
    ...{ failures: 0, error: null, lease: null, sleep: null, made: [] },
    ...body,
  },
  ...{ by: "factory-loop", cost: 0, usage: 0 },
  ...rest,
})
