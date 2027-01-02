/** Made-up rows for the tests of the ledger and the loop of the factory, here and in other packages. */
import type { Draft, IdeaBody, TicketBody } from "../ledger"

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
