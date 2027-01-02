/** The statement as an agent asks for it: what it says of paper, that it can be kept, and entered lines. */
import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import type { Viewer } from "@ktrader/db"
import { ensureSchema } from "@ktrader/db/client"
import { saveBotHistory } from "@ktrader/db/personal"
import { addTenant } from "@ktrader/db/testing/accounts"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { fill, order, outcome, run } from "@ktrader/db/testing/samples"
import { outcomes } from "@ktrader/db/schema"
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"

import { forgetLedger } from "../../app/reports/load"
import { PAPER_MARK } from "../../app/reports/words"
import { readArtifact } from "../artifacts/library"
import { readEntries, removeEntry } from "../statements"
import { invokeWithWhy } from "../testing/invoke"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import type { Asker } from "./invoke"

const ANNA: Viewer = { userId: "anna", role: "member", accountId: "anna" }
const RUN = "p1234abcd"
const ASK = { money: "paper", from: "2026-12-01", to: "2026-12-31" }

describe("the statement for an agent", () => {
  let test: TestDatabase
  let tools: TestTools
  let cards: ArtifactCard[]
  beforeAll(async () => {
    test = await openTestDatabase()
    await ensureSchema(test.db)
    await addTenant(test.db, ANNA)
    await test.db
      .insert(outcomes)
      .values({ ...outcome({ closeTs: NOW, result: "yes" }), recordedTs: NOW })
    await saveBotHistory(test.db, OWNER, {
      run: run({ id: RUN, startedTs: NOW - 60_000 }),
      orders: [
        order({
          ...{ clientId: `${RUN}-1`, status: "filled", qty: 1_000 },
          ...{ filledQty: 1_000, price: 4_000 },
        }),
      ],
      fills: [
        fill({
          ...{ clientId: `${RUN}-1`, price: 4_000, qty: 1_000 },
          ...{ fee: 100_000, ts: NOW - 30_000 },
        }),
      ],
    })
  })
  afterAll(() => test.close())
  beforeEach(() => {
    forgetLedger()
    cards = []
    tools = testTools(OWNER, () => Promise.resolve(test.db))
  })
  const ask = async (name: string, input: object) => {
    const asker: Asker = {
      ...{ tools, viewer: OWNER, via: "app", conversation: "talk" },
      onReport: (card) => cards.push(card),
    }
    const answer = await invokeWithWhy(name, input, asker)
    return (answer.ok ? answer.value.value : answer.refusal.error) as Record<
      string,
      unknown
    >
  }

  it("says what a bot on paper made, that it is play money, and what each number means", async () => {
    const said = await ask("account_statement", { ...ASK, balances: true })
    expect(said).toMatchObject({
      ...{ isPlayMoney: true, bots: [{ id: "paper" }] },
      performance: {
        profitBeforeFeesDollars: 6,
        feesDollars: 0.1,
        profitAfterFeesDollars: 5.9,
        // One day is too little for these.
        ...{ sharpeRatio: null, timeWeightedReturnPercent: null },
        ordersFilledPercent: 100,
      },
      newestTrades: [{ bot: "paper", orders: [expect.any(String)] }],
    })
    expect(said.meanings).toHaveProperty("Win rate")
  })

  it("keeps a statement in the library, and shows its card", async () => {
    const said = await ask("statement_save", ASK)
    const [card] = cards
    if (!card) throw new Error(JSON.stringify(said))
    expect(said.done).toContain(`/library/${card.id}`)
    const kept = await readArtifact(
      { id: card.id },
      { store: tools.store, viewer: OWNER }
    )
    if (!kept.ok) throw new Error(kept.refusal.error)
    expect(kept.value.artifact).toMatchObject({
      ...{ kind: "statement", mark: PAPER_MARK, cover: true },
      title: "ktrader account statement, Dec 1, 2026 to Dec 31, 2026",
    })
    expect(
      await readArtifact({ id: card.id }, { store: tools.store, viewer: ANNA })
    ).toMatchObject({ ok: false })
  })

  it("takes a line that Kalshi does not list, once, and takes it back", async () => {
    const entries = [
      { day: "2026-12-20", kind: "interest", amount: "1.25", note: "Monthly" },
    ]
    const add = async () =>
      (await ask("statement_entries_add", { entries })).done
    expect(await add()).toBe("Added 1.")
    expect(await add()).toBe("Added 0, and 1 were there already.")
    const shelf = { store: tools.store, viewer: OWNER }
    const [line] = await readEntries(shelf)
    expect(line).toMatchObject({ source: "entered", amount: 1_250_000 })
    // Another tenant has no such line, and cannot take this one back.
    expect(await readEntries({ ...shelf, viewer: ANNA })).toEqual([])
    const gone = { id: line?.id ?? "" }
    expect(
      await removeEntry(gone.id, { ...shelf, viewer: ANNA })
    ).toMatchObject({ ok: false, status: 404 })
    expect(await readEntries(shelf)).toHaveLength(1)
    await ask("statement_entry_remove", gone)
    expect(await readEntries(shelf)).toEqual([])
  })
})
