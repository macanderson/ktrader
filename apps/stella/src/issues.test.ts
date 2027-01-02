/** Issues against a GitHub that keeps what it is sent, and that a test can break. */
import { generateKeyPairSync } from "node:crypto"

import type { IssueAsked } from "@ktrader/agent/issues"
import { expect, it } from "vitest"

import { issueAsked, openIssues } from "./issues"
import { Refusal } from "./sessions"

const APP = {
  id: "77",
  key: generateKeyPairSync("rsa", { modulusLength: 2048 })
    .privateKey.export({ type: "pkcs1", format: "pem" })
    .toString(),
}
const DATA = "macanderson/ktrader-data"
const TOKEN = "ghs_made_up_for_a_test"

interface Kept {
  number: number
  html_url: string
  title: string
  body: string | null
  state: string
  state_reason: string | null
  labels: { name: string }[]
  user: { login: string }
  author_association: string
  created_at: string
  updated_at: string
  comments: number
  pull_request?: object
}
interface Asked {
  method: string
  path: string
  query: URLSearchParams
  by: string
  sent: Record<string, unknown>
}

function bench() {
  const clock = { ts: Date.UTC(2027, 0, 4) }
  const asked: Asked[] = []
  const kept: Kept[] = []
  const comments: {
    html_url: string
    body: string
    user: { login: string }
    author_association: string
    created_at: string
  }[] = []
  const github = {
    permissions: { issues: "write" } as Record<string, string>,
    isInstalled: true,
    /** Answers in place of GitHub. `lost`: it does what it was asked, and the answer gets lost. */
    instead: (_: Asked): Response | "lost" | undefined => undefined,
  }
  const iso = () => new Date(clock.ts).toISOString()
  const add = (rest: Partial<Kept> = {}): Kept => {
    const number = kept.length + 1
    const one: Kept = {
      ...{ number, title: `Number ${number}`, body: null, state: "open" },
      html_url: `https://github.com/${DATA}/issues/${number}`,
      ...{ state_reason: null, labels: [], user: { login: "a-bot" } },
      ...{ author_association: "NONE", comments: 0 },
      ...{ created_at: iso(), updated_at: iso() },
      ...rest,
    }
    kept.push(one)
    return one
  }
  const none = () => new Response('{"message":"Not Found"}', { status: 404 })

  function answer({ method, path, sent }: Asked): Response {
    if (path === `/repos/${DATA}/installation`)
      return github.isInstalled
        ? Response.json({ id: 4, permissions: github.permissions })
        : none()
    if (path === "/app/installations/4/access_tokens")
      return Response.json({
        token: TOKEN,
        expires_at: new Date(clock.ts + 3_600_000).toISOString(),
      })
    if (path === "/search/issues")
      return Response.json({ total_count: kept.length, items: kept })
    if (path === `/repos/${DATA}/labels`)
      return Response.json([{ name: "kind: bug" }, { name: "question" }])
    if (path === `/repos/${DATA}/issues`)
      return method === "POST"
        ? Response.json(
            add({
              title: sent.title as string,
              // GitHub keeps no line end at the end.
              body: (sent.body as string).trimEnd() || null,
              labels: (sent.labels as string[]).map((name) => ({ name })),
            })
          )
        : Response.json([...kept].reverse())
    const [, number, rest] = /\/issues\/(\d+)(\/comments)?$/.exec(path) ?? []
    const one = kept.find((each) => each.number === Number(number))
    if (!one) return none()
    if (rest && method === "POST") {
      one.comments++
      comments.push({
        html_url: `${one.html_url}#issuecomment-${comments.length + 1}`,
        ...{ body: sent.body as string, user: { login: "a-bot" } },
        ...{ author_association: "NONE", created_at: iso() },
      })
      return Response.json(comments.at(-1))
    }
    if (rest) return Response.json(comments)
    if (method === "PATCH") {
      const { labels, ...others } = sent as { labels?: string[] }
      Object.assign(one, others)
      if (labels) one.labels = labels.map((name) => ({ name }))
    }
    return Response.json(one)
  }

  const issues = openIssues({
    app: () => APP,
    now: () => clock.ts,
    wait: () => Promise.resolve(),
    fetch: (input, init) => {
      const url = new URL(input as string)
      const one: Asked = {
        method: init?.method ?? "GET",
        path: url.pathname,
        query: url.searchParams,
        by: new Headers(init?.headers).get("authorization") ?? "",
        sent: init?.body
          ? (JSON.parse(init.body as string) as Record<string, unknown>)
          : {},
      }
      asked.push(one)
      const instead = github.instead(one)
      if (instead instanceof Response) return Promise.resolve(instead)
      const answered = answer(one)
      return instead === "lost"
        ? Promise.reject(new Error(`The line broke with ${TOKEN}.`))
        : Promise.resolve(answered)
    },
  })
  /** As the door hands it on. */
  const ask = (one: object) => issues.answer(issueAsked.parse(one))
  const refusal = async (one: object): Promise<Refusal> => {
    const error = await ask(one).then(
      () => null,
      (thrown: unknown) => thrown
    )
    if (!(error instanceof Refusal)) throw new Error("It was not refused.")
    expect(error.message).not.toContain(TOKEN)
    expect(error.message).toMatch(/\.$/)
    return error
  }
  return { clock, asked, kept, comments, github, add, ask, refusal }
}

const LIST = {
  ...{ do: "list", repository: DATA, state: "open", labels: [] },
  ...{ text: null, page: 1 },
} satisfies IssueAsked
const CREATE = {
  ...{ do: "create", repository: DATA, title: "The clock is late" },
  ...{ body: "By a minute.\n", labels: ["kind: bug"] },
} satisfies IssueAsked

it("signs in for the issues of the one repository alone, and keeps that for an hour", async () => {
  const { ask, asked, clock } = bench()
  await ask(LIST)
  await ask(LIST)
  const mints = () => asked.filter(({ path }) => path.endsWith("access_tokens"))
  expect(mints()).toMatchObject([
    {
      sent: {
        repositories: ["ktrader-data"],
        permissions: { issues: "write" },
      },
    },
  ])
  expect(asked.at(-1)?.by).toBe(`Bearer ${TOKEN}`)
  clock.ts += 58 * 60_000
  await ask(LIST)
  expect(mints()).toHaveLength(2)
})

it("searches with words that cannot reach another repository", async () => {
  const { ask, asked, add } = bench()
  add({ labels: [{ name: "kind: bug" }] })
  expect(
    await ask({
      ...LIST,
      labels: ["kind: bug"],
      text: 'late repo:somebody/else "x',
      page: 2,
    })
  ).toMatchObject({
    total: 1,
    issues: [{ repository: DATA, number: 1, labels: ["kind: bug"] }],
  })
  const query = asked.at(-1)?.query
  expect(query?.get("q")).toBe(
    `repo:${DATA} is:issue state:open label:"kind: bug" "late" "repo:somebody/else" "x"`
  )
  expect(query?.get("page")).toBe("2")
  await ask({ ...LIST, state: "all" })
  expect(asked.at(-1)?.query.get("q")).toBe(`repo:${DATA} is:issue`)
})

it("reads one with all of its comments, over several pages of GitHub's", async () => {
  const { ask, asked, add } = bench()
  add({ body: "Text.", comments: 250 })
  await ask({ do: "comment", repository: DATA, number: 1, body: "First." })
  expect(await ask({ do: "read", repository: DATA, number: 1 })).toMatchObject({
    issue: { number: 1, body: "Text." },
    comments: Array.from({ length: 3 }, () => ({ body: "First." })),
  })
  expect(asked.slice(-3).map(({ query }) => query.get("page"))).toEqual([
    "1",
    "2",
    "3",
  ])
})

it("files, edits, closes, reopens and comments", async () => {
  const { ask, kept, comments } = bench()
  expect(await ask(CREATE)).toMatchObject({
    repeated: false,
    issue: { number: 1, state: "open", labels: ["kind: bug"] },
  })
  const on = { do: "update", repository: DATA, number: 1 }
  await ask({ ...on, title: "New", body: "Other.", labels: ["question"] })
  expect(kept[0]).toMatchObject({
    ...{ title: "New", body: "Other.", labels: [{ name: "question" }] },
    state: "open",
  })
  expect(
    await ask({ ...on, state: "closed", closedAs: "not_planned" })
  ).toMatchObject({ state: "closed", closedAs: "not_planned", title: "New" })
  expect(await ask({ ...on, state: "open" })).toMatchObject({
    state: "open",
    closedAs: null,
  })
  expect(
    await ask({ do: "comment", repository: DATA, number: 1, body: "Done." })
  ).toMatchObject({ repeated: false, url: comments[0]?.html_url })
})

it("files the same issue once: asked twice, at the same moment, after a lost answer and after a restart", async () => {
  const { ask, kept, github, clock } = bench()
  const both = await Promise.all([ask(CREATE), ask(CREATE)])
  expect(both).toMatchObject([
    { repeated: false, issue: { number: 1 } },
    { repeated: true, issue: { number: 1 } },
  ])
  expect(kept).toHaveLength(1)

  // The answer got lost, and GitHub has the issue.
  github.instead = ({ method, path }) =>
    method === "POST" && path.endsWith("/issues") ? "lost" : undefined
  const other = { ...CREATE, title: "Another" }
  expect(await ask(other)).toMatchObject({ issue: { number: 2 } })
  expect(await ask(other)).toMatchObject({
    repeated: true,
    issue: { number: 2 },
  })
  expect(kept).toHaveLength(2)

  // A server that started anew knows nothing and finds it at GitHub.
  const fresh = bench()
  fresh.add({ title: CREATE.title, body: "By a minute." })
  expect(await fresh.ask(CREATE)).toMatchObject({
    repeated: true,
    issue: { number: 1 },
  })
  expect(fresh.kept).toHaveLength(1)

  // A list of GitHub's that lags behind hides nothing that was made a moment ago.
  github.instead = ({ method, path }) =>
    method === "GET" && path.endsWith("/issues") ? Response.json([]) : undefined
  const third = { ...CREATE, title: "A third" }
  expect(await ask(third)).toMatchObject({ repeated: false })
  expect(await ask(third)).toMatchObject({
    repeated: true,
    issue: { number: 3 },
  })
  expect(kept).toHaveLength(3)

  // A day later somebody means a new one.
  github.instead = () => undefined
  clock.ts += 25 * 3_600_000
  expect(await ask(CREATE)).toMatchObject({ repeated: false })
  expect(kept).toHaveLength(4)
})

it("says to send the same call again when nobody can tell whether it happened", async () => {
  const { refusal, ask, kept, github } = bench()
  github.instead = ({ path }) =>
    path.endsWith("/issues") ? new Response("", { status: 502 }) : undefined
  const find = await refusal(CREATE)
  expect(find).toMatchObject({ status: 502, reason: "no_answer" })
  let isDown = false
  github.instead = ({ method, path }) => {
    if (!path.endsWith("/issues")) return undefined
    if (method === "POST") {
      isDown = true
      return "lost"
    }
    return isDown ? new Response("", { status: 503 }) : undefined
  }
  expect((await refusal(CREATE)).message).toMatch(
    /may or may not have happened\. Send the same call again/
  )
  github.instead = () => undefined
  expect(await ask(CREATE)).toMatchObject({ repeated: true })
  expect(kept).toHaveLength(1)
})

it("adds the same comment once within an hour", async () => {
  const { ask, add, comments, clock } = bench()
  add()
  const one = { do: "comment", repository: DATA, number: 1, body: "Done." }
  await ask(one)
  expect(await ask(one)).toMatchObject({ repeated: true })
  expect(comments).toHaveLength(1)
  clock.ts += 61 * 60_000
  expect(await ask(one)).toMatchObject({ repeated: false })
})

it("takes no other repository, whatever it is called", () => {
  for (const repository of [
    "macanderson/stella",
    "macanderson/ktrader/../stella",
    "MACANDERSON/ktrader",
    "",
  ])
    for (const one of [LIST, CREATE])
      expect(
        issueAsked.safeParse({ ...one, repository }).error?.issues[0]?.message
      ).toBe(
        "Only the issues of macanderson/ktrader and macanderson/ktrader-data can be reached."
      )
})

it("names the permission that is missing, and sees at once when it is there", async () => {
  const { refusal, ask, github, asked } = bench()
  github.permissions = {}
  expect(await refusal(LIST)).toMatchObject({
    ...{ status: 403, reason: "missing_permission" },
    message: expect.stringMatching(
      /"Issues: No access".*"Issues: Read and write"/
    ) as string,
  })
  // Reading is enough to read.
  github.permissions = { issues: "read" }
  await ask(LIST)
  expect((await refusal(CREATE)).message).toContain('"Issues: Read-only"')
  github.permissions = { issues: "write" }
  expect(await ask(CREATE)).toMatchObject({ repeated: false })
  expect(asked.filter(({ method }) => method === "POST").at(-1)?.sent).toEqual({
    ...{ title: CREATE.title, body: CREATE.body, labels: CREATE.labels },
  })

  const other = bench()
  other.github.isInstalled = false
  expect(await other.refusal(LIST)).toMatchObject({
    status: 403,
    message: expect.stringContaining("adds the repository") as string,
  })
  const taken = bench()
  taken.github.instead = ({ method, path }) =>
    method === "POST" && path.endsWith("/issues")
      ? Response.json(
          { message: "Resource not accessible by integration" },
          { status: 403 }
        )
      : undefined
  expect(await taken.refusal(CREATE)).toMatchObject({
    reason: "missing_permission",
  })
})

it("leaves pull requests alone", async () => {
  const { add, refusal, kept } = bench()
  add({ pull_request: {} })
  const on = { repository: DATA, number: 1 }
  for (const one of [
    { do: "read", ...on },
    { do: "update", ...on, state: "closed" },
    { do: "comment", ...on, body: "Done." },
  ])
    expect((await refusal(one)).message).toContain("is a pull request")
  expect(kept[0]).toMatchObject({ state: "open", comments: 0 })
})

it("puts GitHub's refusals into plain words, without the token", async () => {
  const { add, refusal, github, kept } = bench()
  add()
  expect(
    await refusal({ do: "read", repository: DATA, number: 99 })
  ).toMatchObject({ status: 404, reason: "no_issue" })
  expect(await refusal({ ...CREATE, labels: ["kind: bgu"] })).toMatchObject({
    reason: "no_label",
    message: `${DATA} has no label "kind: bgu". It has: kind: bug; question.`,
  })
  expect(kept).toHaveLength(1)
  const says: [Response, number, string | RegExp][] = [
    [
      new Response("{}", { status: 403, headers: { "retry-after": "30" } }),
      429,
      /Nothing was changed\. Try again in 30 seconds/,
    ],
    [
      new Response("{}", {
        status: 403,
        headers: {
          "x-ratelimit-remaining": "0",
          "x-ratelimit-reset": (Date.UTC(2027, 0, 4, 0, 5) / 1_000).toString(),
        },
      }),
      429,
      /in 300 seconds/,
    ],
    [new Response("{}", { status: 401 }), 502, /cannot sign in/],
    [new Response("{}", { status: 410 }), 404, /was deleted/],
    [new Response(null, { status: 301 }), 404, /was moved/],
    [
      Response.json(
        {
          message: `Validation Failed ${TOKEN}`,
          errors: [{ field: "title", code: "too_long" }],
        },
        { status: 422 }
      ),
      400,
      /^GitHub refused this: Validation Failed \[hidden\] title: too_long/,
    ],
  ]
  for (const [answer, status, message] of says) {
    github.instead = ({ method }) =>
      method === "PATCH" ? answer.clone() : undefined
    const refused = await refusal({
      ...{ do: "update", repository: DATA, number: 1 },
      title: "New",
    })
    expect(refused.status).toBe(status)
    expect(refused.message).toMatch(message)
  }
})

it("says what is missing while the server has no app", async () => {
  const issues = openIssues({ app: () => null, now: () => 0 })
  await expect(issues.answer(LIST)).rejects.toThrow(/GITHUB_APP_ID/)
})
