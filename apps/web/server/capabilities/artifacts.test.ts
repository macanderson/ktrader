/** Reports as an agent makes them: where the numbers come from, and that an old one never changes. */
import type { ArtifactCard } from "@ktrader/capabilities/artifact"
import { tenantDocuments, type Viewer } from "@ktrader/db"
import { beforeEach, describe, expect, it } from "vitest"

import { readArtifact, renameArtifact } from "../artifacts/library"
import { invokeWithWhy } from "../testing/invoke"
import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { type Asker, forModel } from "./invoke"

let tools: TestTools
let asker: Asker
let cards: ArtifactCard[]

const askerOf = (viewer: Viewer): Asker => ({
  ...{ tools, viewer, via: "app", conversation: "talk" },
  onReport: (card) => cards.push(card),
})
beforeEach(() => {
  tools = testTools()
  cards = []
  asker = askerOf(OWNER)
})

const ask = async (
  name: string,
  input: object,
  who = asker
): Promise<unknown> => {
  const answer = await invokeWithWhy(name, input, who)
  return answer.ok ? answer.value.value : answer.refusal.error
}
/** Coins with their prices: the clock of the test moves them. */
const PRICES = {
  ...{ type: "table", title: "Prices", list: "prices", most: 3 },
  source: { tool: "coin_history", input: { coin: "BTC", minutes: 60 } },
  columns: [
    { label: "Time", field: "time" },
    { label: "Price", field: "dollars" },
  ],
}
const REPORT = {
  ...{ title: "Bitcoin last hour", kind: "market", period: "28 December" },
  blocks: [
    { type: "heading", text: "Prices" },
    { type: "text", text: "It rose a dollar each minute." },
    PRICES,
  ],
}
const make = async (input: object = REPORT): Promise<string> => {
  const said = await ask("artifact_create", input)
  const id = cards.at(-1)?.id
  if (id === undefined) throw new Error(String(said))
  return id
}
const read = async (id: string, version?: number, who = asker) => {
  const one = await readArtifact(
    { id, version },
    { store: who.tools.store, viewer: who.viewer }
  )
  if (!one.ok) throw new Error(one.refusal.error)
  return one.value
}

describe("a report that an agent makes", () => {
  it("has its numbers from the tool it names, and says which and when", async () => {
    const id = await make()
    const { artifact, entry } = await read(id)
    const table = artifact.blocks[2]
    if (table?.type !== "table") throw new Error("There is no table.")
    expect(table.rows).toHaveLength(3)
    expect(table.left).toBeGreaterThan(0)
    expect(table.rows[0]?.[1]).toMatch(/^\$9\d,\d{3}\.\d\d$/)
    expect(table.columns).toEqual([
      { label: "Time", isNumber: false },
      { label: "Price", isNumber: true },
    ])
    expect(table.origin.readTs).toBe(NOW)
    expect(table.origin.source).toContain("coin: BTC")
    expect(entry).toMatchObject({
      ...{ title: "Bitcoin last hour", conversation: "talk" },
      begins: "It rose a dollar each minute.",
    })
    expect(cards).toEqual([
      expect.objectContaining({ id, version: 1, kind: "market" }),
    ])
  })

  it("says what its tool could not read", async () => {
    const { history } = tools
    tools.history = async (ts) => ({
      ...(await history(ts)),
      statuses: [{ error: "One exchange did not answer." }] as never,
    })
    const { artifact } = await read(await make())
    expect(artifact.blocks[2]).toMatchObject({
      origin: { lacks: ["One exchange did not answer."] },
    })
  })

  it("has a chart that the server draws, whole", async () => {
    const id = await make({
      ...REPORT,
      blocks: [
        {
          type: "chart",
          chart: {
            ...{ title: "Bitcoin", minutes: 60 },
            panes: [{ series: [{ data: "coin_price" }] }],
          },
        },
      ],
    })
    const [chart] = (await read(id)).artifact.blocks
    expect(JSON.stringify(chart).length).toBeGreaterThan(1_000)
    // A model gets its summary.
    const answer = await invokeWithWhy("artifact_read", { id }, asker)
    if (!answer.ok) throw new Error(answer.refusal.error)
    expect(forModel("artifact_read", answer.value).length).toBeLessThan(3_000)
  })

  it("says what an agent wrote or worked out itself", async () => {
    const id = await make({
      ...REPORT,
      blocks: [
        { type: "given_figures", items: [{ label: "My guess", value: "7" }] },
      ],
    })
    expect(JSON.stringify(await ask("artifact_read", { id }))).toContain(
      "written by the agent"
    )
  })

  it.each([
    [
      "an unknown field names those there are",
      { ...PRICES, columns: [{ label: "P", field: "price" }] },
      /Block 1: coin_history has nothing at "price".*dollars/,
    ],
    [
      "an unknown list names those there are",
      { ...PRICES, list: "rows" },
      /no list at "rows".*prices \(a list\)/,
    ],
    [
      "a change is no source",
      { ...PRICES, source: { tool: "bot_stop", input: { bot: "real" } } },
      /cannot fill in a report/,
    ],
    [
      "the open web is no source",
      { ...PRICES, source: { tool: "web_search", input: { search: "x" } } },
      /cannot fill in a report/,
    ],
    [
      "a row of another length",
      {
        ...{ type: "given_table", columns: [{ label: "A" }] },
        rows: [["1", "2"]],
      },
      /Row 1 has 2 cells/,
    ],
  ])("is refused with a reason: %s", async (_, block, why) => {
    expect(
      await ask("artifact_create", { ...REPORT, blocks: [block] })
    ).toMatch(why)
    expect(await ask("artifact_list", {})).toMatchObject({ reports: [] })
  })

  it("takes no HTML: what looks like it stays words", async () => {
    expect(
      await ask("artifact_create", {
        ...REPORT,
        blocks: [{ type: "html", html: "<script>1</script>" }],
      })
    ).not.toMatch(/Made the report/)
  })
})

describe("a new version", () => {
  it("leaves the old one as it was, keeps what it is told to and reads the rest anew", async () => {
    const id = await make()
    const before = await read(id)
    tools.clock.now += 3_600_000
    await ask("artifact_revise", {
      id,
      title: "Bitcoin, two hours",
      blocks: [
        { type: "note", text: "Read an hour later." },
        { type: "keep", block: "b2" },
        { type: "again", block: "b3" },
      ],
    })
    expect((await read(id, 1)).artifact.blocks).toEqual(before.artifact.blocks)
    const { artifact, version, entry } = await read(id)
    expect(version).toBe(2)
    expect(entry.versions.map((one) => one.version)).toEqual([1, 2])
    expect(artifact.title).toBe("Bitcoin, two hours")
    expect(artifact.blocks.map((block) => block.id)).toEqual(["b4", "b2", "b3"])
    const [, , was] = before.artifact.blocks
    const now = artifact.blocks[2]
    expect(artifact.blocks[1]).toEqual(before.artifact.blocks[1])
    expect(now).not.toEqual(was)
    expect(cards.at(-1)).toMatchObject({ id, version: 2 })
  })

  it("goes on after a save that broke off before the list named it, and writes over nothing", async () => {
    const id = await make()
    const name = (version: number) => `artifacts/owner/${id}/${version}.json`
    const textOf = async (version: number) =>
      new TextDecoder().decode((await tools.store.read(name(version)))?.body)
    const first = await textOf(1)
    await tools.store.write(name(2), new TextEncoder().encode(first))
    await ask("artifact_revise", { id, period: "Half-saved before" })
    expect(cards.at(-1)).toMatchObject({ id, version: 3 })
    const { entry, artifact } = await read(id)
    expect(entry.versions.map(({ version }) => version)).toEqual([1, 3])
    expect(artifact.period).toBe("Half-saved before")
    expect([await textOf(1), await textOf(2)]).toEqual([first, first])
  })

  it("keeps a name that the owner gave while it was being made", async () => {
    const id = await make()
    const { history } = tools
    tools.history = async (ts) => {
      await renameArtifact(
        { id, title: "My own name" },
        { store: tools.store, viewer: OWNER }
      )
      return history(ts)
    }
    await ask("artifact_revise", {
      ...{ id, blocks: [{ type: "again", block: "b3" }] },
    })
    const { version, artifact } = await read(id)
    expect([version, artifact.title]).toEqual([2, "My own name"])
  })

  it("is refused when another one was made from the same version meanwhile", async () => {
    const id = await make()
    const { history } = tools
    let isFirst = true
    tools.history = async (ts) => {
      if (isFirst) {
        isFirst = false
        await ask("artifact_revise", { id, period: "The other one" })
      }
      return history(ts)
    }
    expect(
      await ask("artifact_revise", {
        ...{ id, blocks: [{ type: "again", block: "b3" }] },
      })
    ).toMatch(/changed or deleted this report/)
    const { version, artifact } = await read(id)
    expect([version, artifact.period]).toEqual([2, "The other one"])
    const { documents } = await tools.store.list(`artifacts/owner/${id}/`)
    expect(documents).toHaveLength(2)
  })

  it("says so when a block or a report is not there", async () => {
    const id = await make()
    expect(
      await ask("artifact_revise", {
        ...{ id, blocks: [{ type: "keep", block: "b9" }] },
      })
    ).toMatch(/There is no block b9. There are: b1, b2, b3/)
    expect(await ask("artifact_revise", { id: "nobody" })).toMatch(
      /no report with this id/
    )
  })
})

describe("the library", () => {
  it("finds a report by its words and its kind, and renames and deletes it", async () => {
    const id = await make()
    await make({ ...REPORT, title: "My bots", kind: "performance" })
    const titles = async (query: object) =>
      (
        (await ask("artifact_list", query)) as { reports: { title: string }[] }
      ).reports.map(({ title }) => title)
    expect(await titles({})).toHaveLength(2)
    expect(await titles({ search: "HOUR bitcoin" })).toEqual([
      "Bitcoin last hour",
    ])
    expect(await titles({ kind: "performance" })).toEqual(["My bots"])
    await ask("artifact_rename", { id, title: "The hour" })
    expect((await read(id)).artifact.title).toBe("The hour")
    await ask("artifact_delete", { id })
    expect(await titles({})).toEqual(["My bots"])
    expect(await ask("artifact_read", { id })).toMatch(/no report/)
    // No version stays behind.
    const { documents } = await tools.store.list(`artifacts/owner/${id}/`)
    expect(documents).toEqual([])
  })

  it("is another one for another tenant, with the same store behind it", async () => {
    const shared = tools.store
    const person = (name: string): Asker => {
      const viewer: Viewer = {
        ...{ accountId: `tenant-${name}`, userId: name, role: "member" },
      }
      return {
        ...askerOf(viewer),
        tools: { ...tools, store: tenantDocuments(shared, viewer) },
      }
    }
    const [anna, bert] = [person("anna"), person("bert")]
    // A source that her account does not include is refused, as it is without a report.
    expect(await ask("artifact_create", REPORT, anna)).toMatch(/^Block 3: /)
    const blocks = REPORT.blocks.slice(0, 2)
    await ask("artifact_create", { ...REPORT, blocks }, anna)
    const id = cards.at(-1)?.id ?? ""
    expect((await read(id, undefined, anna)).entry.id).toBe(id)
    for (const [name, input] of [
      ["artifact_read", { id }],
      ["artifact_revise", { id, title: "Mine" }],
      ["artifact_rename", { id, title: "Mine" }],
      ["artifact_delete", { id }],
    ] as const)
      expect(await ask(name, input, bert), name).toMatch(/no report/)
    expect(await ask("artifact_list", {}, bert)).toMatchObject({ reports: [] })
    expect((await read(id, undefined, anna)).artifact.title).toBe(REPORT.title)
  })
})
