/** What the tests of the Lab's commands share: a database, an agent that calls them, and made-up experiments. */
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  startOver,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { afterAll, beforeAll, beforeEach } from "vitest"

import { type Asker, invoke, type Outcome } from "../capabilities/invoke"

import { OWNER, type TestTools, testTools } from "./tools"

/** Nobody ran it, and no number in the tests is a result of ktrader's research. */
export const SAMPLE = {
  id: "sample-exit-65",
  title: "A sample exit",
  question: "Does the sample rule earn more when it sells early?",
  hypothesis: "Selling at 65 cents earns 1 cent a contract more.",
  subject: "sample-rule",
  variation: { exit: "bid<=65", delaySeconds: 1 },
  data: { source: "made-up books", from: "2026-11-01", to: "2026-11-30" },
}
/** The same on weeks that no agent may see. */
export const UNSEEN = {
  ...SAMPLE,
  data: { source: "KXBTC15M minute bars", from: "2026-12-06", to: null },
}
export const DECIDES = {
  ...{ metric: "net per contract", unit: "cents", bar: 1 },
  ...{ direction: "at_least", baseline: null },
}
export const JUDGE = {
  ...{ id: SAMPLE.id, kind: "judge", metric: "net per contract" },
  ...{ unit: "cents", value: 1.5, runUrl: "https://example.com/run/1" },
}

export interface Refused {
  status: number
  reason: string
  error: string
}
export interface LabBench {
  test: TestDatabase
  tools: TestTools
  asker: Asker
  /** What a command answered. A refusal fails the test, with its words. */
  done(name: string, input: object): Promise<Outcome>
  /** What an agent gets of it. */
  told(name: string, input: object): Promise<Record<string, unknown>>
  /** The refusal. An answer fails the test. */
  refused(name: string, input: object): Promise<Refused>
}

/** A bench that is empty again before each test. Readings cannot be deleted, so the tables are made anew. */
export function labBench(): LabBench {
  const bench = {} as LabBench
  bench.done = async (name, input) => {
    const answer = await invoke(name, input, bench.asker)
    if (!answer.ok) throw new Error(`${name}: ${answer.refusal.error}`)
    return answer.value
  }
  bench.told = async (name, input) =>
    (await bench.done(name, input)).value as Record<string, unknown>
  bench.refused = async (name, input) => {
    const answer = await invoke(name, input, bench.asker)
    if (answer.ok) throw new Error(`${name} was not refused`)
    return { status: answer.status, ...answer.refusal }
  }
  beforeAll(async () => {
    bench.test = await openTestDatabase()
    await ensureSchema(bench.test.db)
  })
  afterAll(() => bench.test.close())
  beforeEach(async () => {
    await startOver(bench.test)
    bench.tools = testTools(OWNER, () => Promise.resolve(bench.test.db))
    bench.asker = {
      viewer: OWNER,
      tools: bench.tools,
      via: "mcp",
      agentId: "tester",
      conversation: null,
    }
  })
  return bench
}
