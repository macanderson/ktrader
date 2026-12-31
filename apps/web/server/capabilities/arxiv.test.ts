import { SourceError } from "@ktrader/feeds/http"
import { beforeEach, describe, expect, it } from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"
import { forModel, invoke } from "./invoke"

const DOCUMENT = "arxiv/turns.json"
const HOUR = 3_600_000

const paper = (id: string) =>
  `<entry><id>http://arxiv.org/abs/${id}v1</id><title>Paper ${id}</title>
   <published>2026-12-22T10:46:38Z</published><updated>2026-12-24T01:00:00Z</updated>
   <summary>What it found.</summary><category term="q-fin.TR"/></entry>`
const found = (total: number, ...ids: string[]) =>
  `<feed><totalResults>${total}</totalResults>${ids.map(paper).join("")}</feed>`

let tools: TestTools
/** When each request began and ended, and where it went. */
let sent: { from: number; to: number; address: string }[]
/** What arXiv answers, or throws, and after how long. */
let arxiv: () => string
let takesMs: number

const ask = (address: string): Promise<string> => {
  const from = tools.clock.now
  tools.clock.now += takesMs
  sent.push({ from, to: tools.clock.now, address })
  try {
    return Promise.resolve(arxiv())
  } catch (error) {
    return Promise.reject(error as Error)
  }
}

beforeEach(() => {
  tools = { ...testTools(), arxiv: ask }
  sent = []
  arxiv = () => found(1, "2612.00001")
  takesMs = 700
})

const search = async (words: string, more: object = {}) => {
  const answer = await invoke(
    "arxiv_search",
    { search: words, ...more },
    { viewer: OWNER, via: "app", conversation: null, tools }
  )
  return answer.ok ? answer.value.value : answer.refusal
}

describe("arxiv_search", () => {
  it("answers with papers and with the next page", async () => {
    arxiv = () => found(5, "2612.00001", "2612.00002")
    expect(await search("all:odds", { most: 2, skip: 1 })).toEqual({
      found: 5,
      papers: [
        {
          id: "2612.00001v1",
          title: "Paper 2612.00001",
          authors: [],
          firstVersion: "2026-12-22",
          thisVersion: "2026-12-24",
          subjects: ["q-fin.TR"],
          summary: "What it found.",
          url: "https://arxiv.org/abs/2612.00001v1",
        },
        expect.objectContaining({ id: "2612.00002v1" }),
      ],
      next: 3,
    })
    const [first] = sent
    expect(new URL(first!.address).searchParams.get("start")).toBe("1")
    arxiv = () => found(5, "2612.00005")
    expect(await search("all:odds", { skip: 4 })).toMatchObject({ next: null })
    arxiv = () => found(0)
    expect(await search("all:none")).toEqual({
      found: 0,
      papers: [],
      next: null,
    })
  })

  it("names a few of many authors", async () => {
    const authors = Array.from(
      { length: 9 },
      (_, index) => `<author><name>A ${index}</name></author>`
    ).join("")
    arxiv = () =>
      found(1, "2612.00001").replace("<summary>", `${authors}<summary>`)
    expect(await search("all:odds")).toMatchObject({
      papers: [
        { authors: ["A 0", "A 1", "A 2", "A 3", "A 4", "A 5", "and 3 more"] },
      ],
    })
  })

  it("sends the same search once a day", async () => {
    const first = await search("all:odds")
    tools.clock.now += HOUR
    expect(await search(" all:odds ")).toEqual(first)
    expect(sent).toHaveLength(1)
    await search("all:odds", { order: "best" })
    expect(sent).toHaveLength(2)
    // The next day begins at midnight in UTC, and arXiv has new papers.
    tools.clock.now = NOW + 5 * HOUR
    await search("all:odds")
    expect(sent).toHaveLength(3)
  })

  it("sends one request at a time, each three seconds after the one before", async () => {
    const words = ["all:a1", "all:b2", "all:c3", "all:d4"]
    await Promise.all(words.map((word) => search(word)))
    expect(sent).toHaveLength(4)
    for (const [index, { from }] of sent.entries())
      if (index > 0)
        expect(from - sent[index - 1]!.to).toBeGreaterThanOrEqual(3_000)
  })

  it("asks once when two want the same at once", async () => {
    const both = await Promise.all([search("all:odds"), search("all:odds")])
    expect(both[0]).toEqual(both[1])
    expect(sent).toHaveLength(1)
  })

  it("waits for a server that never came back, and then goes on", async () => {
    await tools.store.write(
      DOCUMENT,
      new TextEncoder().encode(
        JSON.stringify({ holder: "gone", freeTs: NOW + 9_000, answers: [] })
      )
    )
    expect(await search("all:odds")).toMatchObject({ found: 1 })
    expect(sent[0]?.from).toBe(NOW + 9_000)
  })

  it("gives up when its turn is too far away, and says when to come back", async () => {
    await tools.store.write(
      DOCUMENT,
      new TextEncoder().encode(
        JSON.stringify({ holder: null, freeTs: NOW + 31_000, answers: [] })
      )
    )
    expect(await search("all:odds")).toMatchObject({
      reason: "busy",
      error: expect.stringContaining("2026-12-28T19:23:01.000Z") as string,
    })
    expect(tools.clock.now).toBe(NOW)
    expect(sent).toEqual([])
  })

  it.each([
    ["a minute", 0, 60_000],
    ["as long as arXiv asks for", 600_000, 600_000],
  ])(
    "leaves arXiv alone after a failure for %s",
    async (_, askedMs, pauseMs) => {
      arxiv = () => {
        throw new SourceError("Answered with HTTP 503.", askedMs)
      }
      expect(await search("all:odds")).toMatchObject({
        reason: "arxiv",
        error: expect.stringMatching(
          /^arXiv gave no answer\. Answered with HTTP 503\. Try again from .* on\.$/
        ) as string,
      })
      arxiv = () => found(1, "2612.00001")
      const failedTs = tools.clock.now
      tools.clock.now = failedTs + pauseMs - 31_000
      expect(await search("all:odds")).toMatchObject({ reason: "busy" })
      expect(sent).toHaveLength(1)
      tools.clock.now = failedTs + pauseMs
      expect(await search("all:odds")).toMatchObject({ found: 1 })
    }
  )

  it("passes on what is wrong with a search, and lets the next one in", async () => {
    arxiv = () =>
      `<feed><totalResults>1</totalResults><entry><id>https://arxiv.org/api/errors</id>
       <title>Error</title><summary>Invalid query string: 'ti:"a'</summary></entry></feed>`
    expect(await search('ti:"a')).toMatchObject({
      reason: "search",
      error: expect.stringContaining("Invalid query string") as string,
    })
    arxiv = () => found(1, "2612.00001")
    expect(await search('ti:"a"')).toMatchObject({ found: 1 })
  })

  it("does not take a page that is not arXiv's for an answer", async () => {
    arxiv = () => "<html><body>Sign in</body></html>"
    expect(await search("all:odds")).toMatchObject({
      reason: "arxiv",
      error: expect.stringContaining("not from arXiv") as string,
    })
    tools.clock.now += 60_000
    arxiv = () => found(1, "2612.00001")
    expect(await search("all:odds")).toMatchObject({ found: 1 })
  })

  it("begins again when what it kept is damaged", async () => {
    await tools.store.write(DOCUMENT, new TextEncoder().encode("{"))
    expect(await search("all:odds")).toMatchObject({ found: 1 })
  })

  it("keeps the answers of today and no more than it needs", async () => {
    for (let index = 0; index < 25; index++) {
      await search(`all:word${index}`)
      tools.clock.now += 10_000
    }
    const kept = async () => {
      const saved = await tools.store.read(DOCUMENT)
      return JSON.parse(new TextDecoder().decode(saved!.body)) as {
        answers: { address: string }[]
      }
    }
    const { answers } = await kept()
    expect(answers).toHaveLength(20)
    expect(answers[0]?.address).toContain("word24")
    tools.clock.now += 24 * HOUR
    await search("all:next")
    expect((await kept()).answers).toHaveLength(1)
  })

  it("takes a long search", async () => {
    const words = `all:"${"é ".repeat(240)}"`
    expect(await search(words)).toMatchObject({ found: 1 })
    expect(await search(words)).toMatchObject({ found: 1 })
    expect(sent).toHaveLength(1)
  })

  it("fits into what a model sees, even the longest page", async () => {
    // arXiv takes no summary above 1,920 letters.
    const long = (id: string) =>
      paper(id)
        .replace("What it found.", "word ".repeat(384))
        .replace(/<title>.*<\/title>/, `<title>${"T".repeat(300)}</title>`)
        .replace(
          "<summary>",
          `${`<author><name>${"N".repeat(60)}</name></author>`.repeat(200)}<summary>`
        )
    const ids = Array.from({ length: 10 }, (_, index) => `2612.0000${index}`)
    arxiv = () =>
      `<feed><totalResults>10</totalResults>${ids.map(long).join("")}</feed>`
    const page = await search("all:odds", { most: 10 })
    expect(page).toMatchObject({ found: 10, next: null })
    const seen = forModel("arxiv_search", { kind: "done", value: page })
    expect(JSON.parse(seen)).toEqual(page)
  })
})
