import { generateKeyPairSync } from "node:crypto"

import { OLD_BOTS } from "@ktrader/core/bots/list"
import { changeBotList, type Viewer } from "@ktrader/db"
import { memoryStore } from "@ktrader/db/blob"
import { ensureSchema } from "@ktrader/db/client"
import {
  openTestDatabase,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { sampleDays } from "@ktrader/live/testing/strategies"
import { saveTrack } from "@ktrader/live/testing/track"
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { sampleLedger, samplePaperLedger } from "../../e2e/reports-samples"
import { readKeyOf } from "../../server/read-key"
import { storageOf } from "../../server/storage"

import { askedStatement, type StatementAsk, statementQuery } from "./api"
import { forgetLedger, readStatement, type StatementTools } from "./load"
import { statementToolsOfPerson } from "./for-person"

/** 1 January 2027, 9 PM in New York. */
const NOW = Date.UTC(2027, 0, 2, 2)
const viewer: Viewer = { userId: "owner", role: "owner" }

const tools = (more: Partial<StatementTools> = {}): StatementTools => ({
  viewer,
  store: memoryStore(),
  caller: "person",
  openDb: () => Promise.resolve(null),
  now: () => NOW,
  key: () => Promise.resolve({ credentials: null }),
  sample: {
    real: sampleLedger("reports-account", NOW),
    paper: samplePaperLedger("reports-account", NOW),
  },
  ...more,
})

const DEFAULT: StatementAsk = {
  ...{ money: "real", bots: null, from: null, to: null },
  ...{ manual: false, balances: false },
}

beforeEach(forgetLedger)

describe("the statement as the page and the agent read it", () => {
  it("is by default without the trades placed by hand and without any cash", async () => {
    const answer = await readStatement(tools(), DEFAULT)
    if (answer.state !== "ready") throw new Error(answer.state)
    const { statement } = answer
    expect(statement.cash).toBeNull()
    expect(statement.ledger).toBeNull()
    expect(statement.confirms.every(({ balance }) => balance === null)).toBe(
      true
    )
    expect(statement.trades.some(({ by }) => by === "manual")).toBe(false)
    expect(statement.leftOut.trades).toBeGreaterThan(0)
    expect(answer.today).toBe("2027-01-01")
    expect(statement.period.to).toBe("2027-01-01")
  })

  it("shows all of it when both are asked for", async () => {
    const answer = await readStatement(tools(), {
      ...DEFAULT,
      manual: true,
      balances: true,
    })
    if (answer.state !== "ready") throw new Error(answer.state)
    const { statement } = answer
    expect(statement.trades.some(({ by }) => by === "manual")).toBe(true)
    expect(statement.leftOut.trades).toBe(0)
    expect(statement.cash?.deposits).toBeGreaterThan(0)
    expect(statement.ledger?.some(({ kind }) => kind === "withdrawal")).toBe(
      true
    )
  })

  it("never ends after today, and never begins after its end", async () => {
    const answer = await readStatement(tools(), {
      ...DEFAULT,
      from: "2027-02-01",
      to: "2027-03-01",
    })
    if (answer.state !== "ready") throw new Error(answer.state)
    expect(answer.statement.period).toEqual({
      ...{ from: "2027-01-01", to: "2027-01-01" },
    })
  })

  it("is of play money when asked, with the main paper bot alone unless others are chosen", async () => {
    const answer = await readStatement(tools(), {
      ...{ ...DEFAULT, money: "paper", balances: true },
    })
    if (answer.state !== "ready") throw new Error(answer.state)
    expect(answer.money).toBe("paper")
    expect(answer.chosen.map(({ id }) => id)).toEqual(["paper"])
    expect(answer.bots.map(({ id }) => id)).toEqual(["paper"])
    const { statement } = answer
    expect(statement.cash).toMatchObject({
      ...{ started: 1_000_000_000, deposits: 0, unexplained: 0 },
    })
    expect(statement.trades.every(({ bot }) => bot === "paper")).toBe(true)
    // The bot is called by its name in the groups, and no trade of it is among the real ones.
    const name = answer.chosen[0]?.name
    expect(statement.performance.groups.bot).toMatchObject([{ name }])
    const real = await readStatement(tools(), DEFAULT)
    if (real.state !== "ready") throw new Error(real.state)
    expect(real.statement.trades.some(({ bot }) => bot === "paper")).toBe(false)
  })

  it("never puts a bot with the other kind of money into it", async () => {
    for (const [money, bot] of [
      ["paper", "real"],
      ["real", "paper"],
    ] as const) {
      const answer = await readStatement(tools(), {
        ...{ ...DEFAULT, money, bots: [bot], balances: true },
      })
      expect(answer.state).toBe("wrong_bots")
      expect(Object.keys(answer)).not.toContain("statement")
    }
  })

  it("says that the key is missing, and asks again the next time", async () => {
    let asked = 0
    const none = tools({
      sample: undefined,
      key: () => {
        asked += 1
        return Promise.resolve({ credentials: null })
      },
    })
    expect((await readStatement(none, DEFAULT)).state).toBe("no_key")
    expect((await readStatement(none, DEFAULT)).state).toBe("no_key")
    expect(asked).toBe(2)
  })
})

describe("what stands beside a statement from the tests", () => {
  let test: TestDatabase
  beforeAll(async () => {
    test = await openTestDatabase()
    await ensureSchema(test.db)
  })
  afterAll(() => test.close())

  it("is of the main paper bot alone, unless another one is chosen", async () => {
    const mine = tools({
      sample: undefined,
      openDb: () => Promise.resolve(test.db),
    })
    await changeBotList(mine.store, viewer, () => [
      ...OLD_BOTS,
      {
        ...{ id: "b0000p", name: "Heron", side: "paper", series: null },
        ...{ share: null, version: null, createdTs: 0, archivedTs: null },
      },
    ])
    // Ten trades a day at 70¢, of which the main one won 8 and the other 7.
    const lines = (wins: number, bot?: string) =>
      sampleDays(NOW, 6, 10, 7_000, () => wins).map((live) => ({
        ...{ side: "paper" as const, ...(bot !== undefined && { bot }) },
        ...{ strategy: "s", series: "KXETH15M", runs: ["r1"] },
        ...{ live, profit: null },
        test: { trades: 900, days: 60, net: 300, margin: 100 },
      }))
    await saveTrack(mine.store, viewer, [...lines(8), ...lines(7, "b0000p")])
    const besideOf = async (bots: string[] | null) => {
      const answer = await readStatement(mine, {
        ...{ ...DEFAULT, money: "paper", bots, from: "2026-12-01" },
      })
      if (answer.state !== "ready") throw new Error(answer.state)
      const { tests } = answer
      return [tests?.bot, tests?.days.at(-1)?.made]
    }
    const [main, other] = [await besideOf(null), await besideOf(["b0000p"])]
    expect(main[0]).toBe("paper")
    expect(other[0]).toBe("b0000p")
    expect(main[1]).toBeGreaterThan(0)
    expect(other[1]).toBeLessThan(0)
    expect(await besideOf(["paper"])).toEqual(main)
  })
})

describe("the statement of a member", () => {
  const anna: Viewer = { accountId: "anna", userId: "user-a", role: "member" }
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2_048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  })
  const reached = vi.fn(() => Promise.reject(new Error("Nobody is asked.")))

  beforeEach(() => {
    reached.mockClear()
    vi.stubGlobal("fetch", reached)
    vi.stubEnv("KALSHI_API_KEY_ID", "the-owners-key")
    vi.stubEnv("KALSHI_PRIVATE_KEY", privateKey)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it("is not read with the key of the environment, which is the owner's", async () => {
    expect((await readKeyOf(viewer)).credentials).not.toBeNull()
    expect((await readKeyOf(anna)).credentials).toBeNull()
    const answer = await readStatement(
      await statementToolsOfPerson(storageOf(anna)),
      DEFAULT
    )
    expect(answer).toEqual({
      state: "no_key",
      problem:
        "Your account at Kalshi is not connected to ktrader, so there is no statement of it.",
    })
    expect(reached).not.toHaveBeenCalled()
  })

  it("is not the one that is kept for the owner", async () => {
    const asked: string[] = []
    const read = (who: Viewer) =>
      readStatement(
        tools({
          viewer: who,
          sample: undefined,
          key: () => {
            asked.push(who.userId)
            // The owner's reading goes on, so it is kept.
            return who === viewer
              ? new Promise(() => undefined)
              : readKeyOf(who)
          },
        }),
        DEFAULT
      )
    void read(viewer)
    void read(viewer)
    expect((await read(anna)).state).toBe("no_key")
    void read(viewer)
    expect(asked).toEqual(["owner", "user-a"])
  })
})

describe("the address of a statement", () => {
  it("carries a choice there and back", () => {
    const ask: StatementAsk = {
      ...{ money: "real", bots: null, from: "2026-12-01", to: "2026-12-31" },
      ...{ manual: true, balances: false },
    }
    expect(statementQuery(ask)).toBe("?from=2026-12-01&to=2026-12-31&manual=1")
    expect(
      askedStatement(new URLSearchParams(statementQuery(ask).slice(1)))
    ).toEqual(ask)
  })

  it("is the owner's default when it says nothing", () => {
    expect(statementQuery(DEFAULT)).toBe("")
    expect(askedStatement(new URLSearchParams())).toEqual(DEFAULT)
  })

  it("names the money and the bots, each once", () => {
    const ask: StatementAsk = {
      ...DEFAULT,
      ...{ money: "paper", bots: ["paper", "b00001"] },
    }
    expect(statementQuery(ask)).toBe("?money=paper&bot=paper&bot=b00001")
    expect(
      askedStatement(
        new URLSearchParams("money=paper&bot=paper&bot=b00001&bot=paper")
      )
    ).toEqual(ask)
    expect(askedStatement(new URLSearchParams("money=play"))).toHaveProperty(
      "problem"
    )
    expect(askedStatement(new URLSearchParams("bot=../x"))).toHaveProperty(
      "problem"
    )
  })

  it("refuses a day that is none and days the wrong way round", () => {
    expect(askedStatement(new URLSearchParams("from=tomorrow"))).toEqual({
      problem: "There is no day tomorrow.",
    })
    expect(
      askedStatement(new URLSearchParams("from=2026-12-31&to=2026-12-01"))
    ).toHaveProperty("problem")
  })
})
