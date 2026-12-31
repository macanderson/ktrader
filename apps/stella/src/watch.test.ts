import { expect, it } from "vitest"

import { lookAt } from "./watch"

const NOW = Date.UTC(2027, 0, 4)
const SESSION = { repository: "macanderson/ktrader", branch: "stella/x-1" }
const MINUTE_MS = 60_000

function look({
  pull = {},
  runs = [],
  statuses = [],
  restsMs = 0,
}: {
  pull?: object | null
  runs?: [status: string, conclusion: string | null, name?: string][]
  statuses?: string[]
  restsMs?: number
}) {
  const asked: string[] = []
  const answers: [RegExp, unknown][] = [
    [/\/pulls\?/, pull === null ? [] : [{ number: 5 }]],
    [
      /\/pulls\/5$/,
      {
        number: 5,
        html_url: "https://pull/5",
        state: "open",
        merged_at: null,
        merge_commit_sha: "test-merge",
        mergeable_state: "clean",
        head: { sha: "headheadhead" },
        base: { ref: "main" },
        ...pull,
      },
    ],
    [
      /\/check-runs/,
      {
        check_runs: runs.map(([status, conclusion, name], index) => ({
          name: name ?? `check ${index}`,
          status,
          conclusion,
          html_url: `https://check/${index}`,
        })),
      },
    ],
    [
      /\/status\?/,
      {
        statuses: statuses.map((state) => ({
          context: "Vercel",
          state,
          target_url: "https://vercel/1",
        })),
      },
    ],
  ]
  return lookAt(
    {
      get: <T>(address: string) => {
        asked.push(address)
        return Promise.resolve(
          (answers.find(([form]) => form.test(address))?.[1] ?? null) as T
        )
      },
    },
    { ...SESSION, updatedTs: NOW - restsMs },
    NOW
  ).then((seen) => ({ ...seen, asked }))
}

it("asks for the pull request of the session's own branch", async () => {
  const { asked } = await look({})
  expect(asked[0]).toBe(
    "/repos/macanderson/ktrader/pulls?state=all&per_page=1&head=macanderson%3Astella%2Fx-1"
  )
  // GitHub makes a merge commit to try things out before anything is merged.
  expect(asked.join()).not.toContain("test-merge")
})

it("has nothing to look at without a pull request", async () => {
  expect(await look({ pull: null })).toMatchObject({
    pull: null,
    news: null,
    isOver: true,
  })
})

it("waits while any check runs, also when another has failed", async () => {
  const seen = await look({
    runs: [
      ["completed", "failure"],
      ["queued", null],
    ],
  })
  expect(seen).toMatchObject({ news: null, isOver: false })
  expect(seen.pull?.checks).toBe("running")
  expect((await look({ statuses: ["pending"] })).news).toBeNull()
})

it("counts what Vercel writes as a check", async () => {
  const { news, pull } = await look({
    runs: [["completed", "success"]],
    statuses: ["failure"],
  })
  expect(pull?.checks).toBe("red")
  expect(news).toContain("- Vercel: https://vercel/1")
})

it("is green when checks were skipped or replaced by newer ones", async () => {
  const { pull, news } = await look({
    runs: [
      ["completed", "cancelled", "test"],
      ["completed", "success", "test"],
      ["completed", "skipped"],
    ],
  })
  expect(pull?.checks).toBe("green")
  expect(news).toContain("CI is green")
})

it("is red when a check was cancelled for good, as GitHub does with one that takes too long", async () => {
  const { pull, news } = await look({
    runs: [
      ["completed", "success"],
      ["completed", "cancelled", "test"],
    ],
  })
  expect(pull?.checks).toBe("red")
  expect(news).toContain("- test (cancelled): https://check/1")
})

it("waits for checks to start, and after five minutes says that there are none", async () => {
  const young = await look({ restsMs: 4 * MINUTE_MS })
  expect(young).toMatchObject({ news: null, isOver: false })
  const old = await look({ restsMs: 6 * MINUTE_MS })
  expect(old.news).toMatch(/^No check runs on Pull request #5[^]*merge it/)
  expect(old.key).not.toBe(young.key)
})

it("says when there is a conflict, also while checks run", async () => {
  const { news } = await look({
    pull: { mergeable_state: "dirty" },
    runs: [["in_progress", null]],
  })
  expect(news).toContain("has a conflict with main")
})

it("is over when somebody closed the pull request", async () => {
  expect(
    await look({
      pull: { state: "closed" },
      runs: [["completed", "failure"]],
    })
  ).toMatchObject({ news: null, isOver: true, pull: { state: "closed" } })
})
