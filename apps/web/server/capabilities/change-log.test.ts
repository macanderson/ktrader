/**
 * The one log of changes, as `changes_list` tells it to an agent and the Lab shows
 * it to the owner: what is in it, in which order, page by page, and what happens when a record
 * cannot be read. Every change here is made up.
 */
import { ask, settle, take } from "@ktrader/capabilities/approval"
import { STRATEGY_VERSIONS } from "@ktrader/core/strategy/catalog"
import { type Caller, SEALED_WORDS } from "@ktrader/live/jobs/seal"
import { beforeEach, describe, expect, it } from "vitest"

import {
  commandRecord,
  recordCommand,
  recordOutcome,
} from "../../app/api/bot/audit"
import {
  recordListChange,
  recordListOutcome,
} from "../../app/api/bots/list-log"
import { PUBLISHED } from "../../app/strategies/published"
import { LINES_ON_A_PAGE } from "../record/record"
import { OWNER, type TestTools, testTools } from "../testing/tools"

import { NO_REASON, readChangeLog } from "./change-log"
import { invoke } from "./invoke"
import { changeApprovals, fileOld, readApprovals } from "./store"

/** As a person's click stands in the log. */
const NOT_SAID = {
  reason: null,
  expected: null,
  expectedPercentADay: null,
  experiment: null,
  since: null,
}

/** After every version of the catalog was published, so that the newest changes are this test's. */
const START = Date.UTC(2027, 5, 5)
const MINUTE = 60_000
const PAPER = { ...OWNER, side: "paper" } as const

let tools: TestTools
beforeEach(() => {
  tools = testTools()
  tools.clock.now = START + 600 * MINUTE
})

/** Writes down a change that an agent made, the way `invoke` does. */
const agentMade = (
  id: string,
  ts: number,
  {
    capability = "bot_stop",
    outcome = "Stopped.",
    isOver = true,
    input = { bot: "paper" } as Record<string, unknown>,
  } = {}
): Promise<void> =>
  changeApprovals(tools.store, OWNER, (saved) => {
    const asked = ask(saved, {
      id,
      capability,
      input,
      summary: `Change ${id}.`,
      details: [{ label: "Bot", value: "Paper" }],
      via: "shepherd",
      conversation: null,
      askedTs: ts,
    })
    const taken = take(asked, id, { claim: id, now: ts }) ?? []
    return isOver ? settle(taken, id, { claim: id, ok: true, outcome }) : taken
  })

/** A command in the bot's own record, with what came of it. */
const commanded = async (id: string, ts: number, by?: string) => {
  await recordCommand(tools.store, PAPER, {
    id,
    ts,
    userId: "owner",
    ...(by !== undefined && { by }),
    command: { kind: "stop" },
    outcome: null,
  })
  await recordOutcome(
    tools.store,
    PAPER,
    { id },
    { kind: "done", ts, revision: 1 }
  )
}

/** A change in the record of the list of bots. `outcome` null: nothing came of it yet. */
const listed = async (
  id: string,
  ts: number,
  outcome: string | null,
  by = "page"
) => {
  await recordListChange(tools.store, OWNER, {
    ...{ id, ts, userId: "owner", by, outcome: null },
    what: `List change ${id}`,
  })
  if (outcome !== null)
    await recordListOutcome(tools.store, OWNER, { id, ts, outcome })
}

const logOf = (
  asked: { before?: string | null; most?: number } = {},
  caller: Caller = "person"
) =>
  readChangeLog(
    { before: asked.before ?? null, most: asked.most ?? 10 },
    {
      store: tools.store,
      viewer: OWNER,
      now: tools.now(),
      caller,
      openDb: tools.openDb,
    }
  )
const idsOf = async (...asked: Parameters<typeof logOf>): Promise<string[]> =>
  (await logOf(...asked)).page.rows.map(({ id }) => id)

describe("the log of changes", () => {
  it("joins what agents, people and new versions changed, newest first", async () => {
    await agentMade("a", START + 3 * MINUTE)
    await commanded("c", START + 2 * MINUTE, "page")
    await listed("l", START + MINUTE, "Done.")
    const { page, problems } = await logOf({ most: 4 })
    expect(problems).toEqual([])
    expect(page.rows).toEqual([
      {
        id: "agent/a",
        ts: START + 3 * MINUTE,
        what: "Stop the bot",
        about: "Change a.",
        details: [{ label: "Bot", value: "Paper" }],
        by: "the shepherd",
        bot: { id: "paper", name: "Paper" },
        state: "done",
        outcome: "Stopped.",
        ...NOT_SAID,
        reason: NO_REASON,
      },
      {
        id: "bot/paper/c",
        ts: START + 2 * MINUTE,
        what: "Stop",
        about: null,
        details: [],
        by: "the owner, on the Bot page",
        bot: { id: "paper", name: "Paper" },
        state: "done",
        outcome: "Written to the bot's commands.",
        ...NOT_SAID,
      },
      {
        id: "list/l",
        ts: START + MINUTE,
        what: "List change l",
        about: null,
        details: [],
        by: "the owner, on the Bot page",
        bot: null,
        state: "done",
        outcome: "Done.",
        ...NOT_SAID,
      },
      expect.objectContaining({
        id: expect.stringMatching(/^version\//) as unknown,
        by: "a new version of ktrader",
        state: "done",
      }),
    ])
  })

  it("has every published version, with the moment it was published", async () => {
    const { page } = await logOf({ most: 100 })
    const versions = page.rows.filter(({ id }) => id.startsWith("version/"))
    expect(versions.map(({ id }) => id).sort()).toEqual(
      STRATEGY_VERSIONS.map(({ id }) => `version/${id}`).sort()
    )
    const one = versions.find(({ id }) => id === "version/above-98@3")
    expect(one?.ts).toBe(Date.parse(PUBLISHED["above-98@3"]?.at ?? ""))
    expect(one?.what).toMatch(/^Publish .+ 3: /)
  })

  it("tells a change of an agent once, though the bot's own list has it too", async () => {
    await agentMade("a", START + MINUTE)
    for (const by of ["cli", "mcp", "app", "http", "shepherd"])
      await commanded(`c-${by}`, START + MINUTE + 1, by)
    await listed("l", START + MINUTE + 2, "Done.", "cli")
    expect((await idsOf()).filter((id) => !id.startsWith("version/"))).toEqual([
      "agent/a",
    ])
  })

  it("keeps a command from before anybody wrote down who gave it", async () => {
    await commanded("old", START)
    const [one] = (await logOf()).page.rows
    expect(one?.by).toMatch(/^not written down/)
  })

  it("has the reason and the expected result that an agent gave", async () => {
    const why = {
      reason: "It lost on 9 of 10 days.",
      expected: "No more loss.",
      expectedPercentADay: 0.5,
      experiment: "sample-exit",
    }
    await agentMade("a", START, { input: { bot: "paper", ...why } })
    expect((await logOf()).page.rows[0]).toMatchObject(why)
  })

  it("makes no reason up where none was recorded", async () => {
    await agentMade("asked", START + 4)
    await agentMade("never", START + 3, {
      capability: "own_price_save",
      input: {},
    })
    await commanded("who", START + 2)
    await commanded("click", START + 1, "page")
    const { page } = await logOf({ most: 100 })
    const { rows } = page
    // A version says why it was made since 1 January 2027.
    const old = rows.filter(({ id }) => id === "version/above-98@3")
    const told = [...rows.slice(0, 4), ...old]
    expect(told.map(({ id, reason }) => [id, reason])).toEqual([
      ["agent/asked", NO_REASON],
      // Nobody is asked for the reason of a note.
      ["agent/never", null],
      ["bot/paper/who", NO_REASON],
      ["bot/paper/click", null],
      ["version/above-98@3", NO_REASON],
    ])
  })

  it("leaves the experiments to their own list", async () => {
    await agentMade("e", START, { capability: "experiment_register" })
    await agentMade("r", START, { capability: "experiment_record_result" })
    expect((await idsOf())[0]).toMatch(/^version\//)
  })

  it("does not call a change made when nobody knows that, or when it was not", async () => {
    await agentMade("open", START + 3, { isOver: false })
    await listed("lost", START + 2, null)
    await listed("refused", START + 1, "The bot is gone.")
    const { page } = await logOf({ most: 3 })
    expect(page.rows.map(({ id, state }) => [id, state])).toEqual([
      ["agent/open", "unknown"],
      ["list/lost", "unknown"],
      ["list/refused", "not_done"],
    ])
  })

  it("goes on page by page and shows every change once, also those of the same moment and from the record", async () => {
    for (let n = 0; n < 45; n++) {
      await agentMade(`a${String(n).padStart(2, "0")}`, START + n * MINUTE)
      await fileOld(tools.store, OWNER, tools.now())
    }
    for (let n = 0; n < 7; n++) {
      await commanded(`same-${String(n)}`, START + 10 * MINUTE, "page")
      await listed(`same-${String(n)}`, START + 10 * MINUTE, "Done.")
    }
    // A month before, so in another document.
    await commanded("may", Date.UTC(2027, 4, 2), "page")
    // Most of them are in the record by now, and not on the list.
    expect((await readApprovals(tools.store, OWNER)).length).toBeLessThan(20)
    const all: string[] = []
    let before: string | null = null
    do {
      const { page } = await logOf({ before, most: 5 })
      expect(page.rows.length).toBeGreaterThan(0)
      all.push(...page.rows.map(({ id }) => id))
      before = page.next
    } while (before !== null)
    expect(new Set(all).size).toBe(all.length)
    expect(all.length).toBe(45 + 14 + 1 + STRATEGY_VERSIONS.length)
    expect(all).toEqual(await idsOf({ most: 500 }))
  })

  // Two lines each, so a whole page of the record lies above the one with the change that is asked
  // for. With fewer, the newest page is too short to end the search, and the test proves nothing.
  const MANY = LINES_ON_A_PAGE
  const FIRST = ["bot/paper/first", "list/first"]

  it("finds the owner's change below a page of an agent's, in both records", async () => {
    await commanded("first", START + 1, "page")
    await listed("first", START, "Done.")
    for (let n = 0; n < MANY; n++) {
      await commanded(`c${String(n)}`, START + MINUTE + n, "cli")
      await listed(`l${String(n)}`, START + MINUTE + n, "Done.", "cli")
    }
    const { page, problems } = await logOf({ most: 2 })
    expect(problems).toEqual([])
    expect(page.rows.map(({ id }) => id)).toEqual(FIRST)
  })

  it("finds what is older than the cursor below a page of newer changes, in both records", async () => {
    await commanded("first", START + 1, "page")
    await listed("first", START, "Done.")
    for (let n = 0; n < MANY; n++) {
      await commanded(`c${String(n)}`, START + MINUTE + n, "page")
      await listed(`l${String(n)}`, START + MINUTE + n, "Done.")
    }
    const { page } = await logOf({ most: 2 * MANY })
    expect(page.rows).toHaveLength(2 * MANY)
    expect(await idsOf({ before: page.next, most: 2 })).toEqual(FIRST)
  })

  it("says which record cannot be read, and shows the others", async () => {
    await agentMade("a", START)
    // A month from before the record: those are still read, beside the record.
    const months = commandRecord(PAPER).replace("command-record/", "commands/")
    await tools.store.write(`${months}2027-06.json`, "no list")
    const { page, problems } = await logOf()
    expect(page.rows[0]?.id).toBe("agent/a")
    expect(problems).toEqual([
      "A month of commands of Paper cannot be read, so its changes are missing here. Its file in file storage is damaged.",
    ])
  })

  it("says that changes are missing when file storage does not answer", async () => {
    const broken = () => Promise.reject(new Error("down"))
    tools.store = { ...tools.store, read: broken, list: broken }
    const { page, problems } = await logOf()
    expect(page.rows.every(({ id }) => id.startsWith("version/"))).toBe(true)
    expect(problems).toEqual([
      "File storage did not answer, so some changes are missing here. Load them again in a minute.",
    ])
  })
})

describe("changes_list", () => {
  const asker = () => ({
    ...{ viewer: OWNER, tools, via: "mcp" as const },
    conversation: null,
  })

  it("answers the same log, with what the next page is asked with", async () => {
    await agentMade("a", START + MINUTE)
    await agentMade("b", START)
    const ask = async (input: object) => {
      const answer = await invoke("changes_list", input, asker())
      if (!answer.ok) throw new Error(answer.refusal.error)
      return answer.value.value as { older: string | null; changes: object[] }
    }
    const first = await ask({ most: 1 })
    expect(first).toMatchObject({
      problems: [],
      changes: [
        {
          time: new Date(START + MINUTE).toISOString(),
          about: "Change a.",
          by: "the shepherd",
        },
      ],
    })
    expect(await ask({ most: 1, before: first.older })).toMatchObject({
      changes: [{ about: "Change b." }],
    })
  })

  it("hands an agent no number of a look at sealed days, and a person every word", async () => {
    await agentMade("look", START, {
      capability: "backtest_look",
      outcome: "It made 12% on sealed days.",
      input: { dataset: "btc-15m" },
    })
    const outcomeFor = async (caller: Caller) =>
      (await logOf({}, caller)).page.rows[0]?.outcome
    expect(await outcomeFor("agent")).toBe(SEALED_WORDS)
    expect(await outcomeFor("person")).toBe("It made 12% on sealed days.")
  })
})
