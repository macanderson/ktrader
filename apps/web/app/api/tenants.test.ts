/**
 * Nobody reaches what belongs to another tenant: two members and the owner each have
 * something of every kind (`server/testing/tenants.ts`), every feature but `system` is open
 * to the members here, and each asks every route, every reading of a page and every
 * capability for their own things and, by guessing ids, for everybody else's.
 *
 * Three proofs for each request: the answer holds nothing that is marked as another's, the
 * document store was only asked for names of this tenant or of data that all share, and
 * afterwards every row and document of the others is what it was.
 *
 * A new route, reading or capability fails here until it has a line below.
 */
import type { WayIn } from "@ktrader/capabilities/approval"
import { CAPABILITIES, NAMES } from "@ktrader/capabilities/registry"
import type { CapabilityName } from "@ktrader/capabilities/registry"
import { defaultPlan } from "@ktrader/core"
import { DEFAULT_ACCOUNT } from "@ktrader/core/account"
import type * as Db from "@ktrader/db"
import {
  SHARED_AREAS,
  SHARED_DOCUMENTS,
  TENANT_AREAS,
} from "@ktrader/db/tenant-documents"
import { tenantOf } from "@ktrader/db/tenant"
import {
  deployAndSignIn,
  openTestDatabase,
  signInAsOwner,
  type TestDatabase,
} from "@ktrader/db/testing/database"
import { environmentVault } from "@ktrader/db/viewer"
import type * as ViewerModule from "@ktrader/db/viewer"
import { createBudget } from "@ktrader/kalshi/budget"
import { KalshiRest } from "@ktrader/kalshi/rest"
import { type SQL, sql } from "drizzle-orm"
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest"

import { makeMemberSession, makeSession } from "../../lib/owner/session"
import { listFor } from "../../server/capabilities/may-call"
import { withWhy } from "../../server/testing/invoke"
import {
  ANNA,
  BERT,
  DATASET,
  fillLibrary,
  fillTenants,
  type Ids,
  idsOf,
  NOBODY,
  PEOPLE,
  type Person,
  THE_OWNER,
  watchedStore,
} from "../../server/testing/tenants"
import { codingSession } from "../../server/testing/coding"
import { NOW } from "../../server/testing/tools"
import { pack } from "../../server/pages/plain"
import { type ReadingName, READINGS } from "../../server/pages/readings"

const { world } = vi.hoisted(() => ({
  world: {
    db: null as Db.Db | null,
    store: null as Db.DocumentStore | null,
    cookie: undefined as string | undefined,
    headers: new Headers(),
  },
}))
vi.mock("next/server", async (original) => ({
  ...(await original<object>()),
  connection: () => Promise.resolve(),
}))
vi.mock("next/headers", () => ({
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "ktrader-owner" || name.includes("session")
          ? world.cookie && { value: world.cookie }
          : undefined,
    }),
  headers: () => Promise.resolve(world.headers),
}))
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`went to ${to}`)
  },
}))
vi.mock("next/cache", () => ({
  cacheLife: () => undefined,
  cacheTag: () => undefined,
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getDb: () => Promise.resolve(world.db),
  getDocuments: () => world.store,
}))
// Later every feature is open to a member, one by one. The boundary has to hold for all of them.
vi.mock("@ktrader/db/viewer", async (original) => ({
  ...(await original<typeof ViewerModule>()),
  can: ({ role }: Db.Viewer, feature: string) =>
    role === "owner" || feature !== "system",
}))

// The world outside says no at once (below), so nothing has to wait for what Kalshi gives back a second.
vi.mock("@ktrader/live/jobs/kalshi", async (original) => ({
  ...(await original<object>()),
  quickRest: () =>
    new KalshiRest({ budget: createBudget({ capacity: 1e9, perSecond: 1e9 }) }),
}))

// No socket is opened here. What the stream sends is the market's, the same to everybody.
vi.mock("@ktrader/live/open-hub", async (original) => ({
  ...(await original<object>()),
  openHub: () => ({
    start: () => undefined,
    stop: () => undefined,
    on: () => () => undefined,
    snapshot: () => [{ type: "hello", now: 0, mode: "poll", lifetimeMs: 0 }],
  }),
}))

const NO_KEY = { keyId: "sample-key", privateKey: "none", publicKey: "" }
const KEY = "a-made-up-key-for-this-test-0123456789"
const CRON_SECRET = "a-made-up-secret-for-the-jobs-0123456789"
const YEAR = 365 * 86_400_000
/** What a `route.ts` exports for a method. */
type Handler = (
  request: Request,
  context: { params: Promise<Record<string, string>> }
) => Promise<Response>

let test: TestDatabase
const watched = watchedStore()
/** What the server wrote down since the last request began. */
const logged: string[] = []
let now = NOW

beforeAll(async () => {
  vi.stubEnv("OWNER_ACCESS_KEY", KEY)
  vi.stubEnv("OWNER_LOCK", "")
  vi.stubEnv("CRON_SECRET", CRON_SECRET)
  // The owner's keys are in the environment. No member may get an answer with their help.
  for (const name of [
    "KALSHI_API_KEY_ID",
    "KALSHI_PRIVATE_KEY",
    "KALSHI_TRADE_API_KEY_ID",
    "KALSHI_TRADE_PRIVATE_KEY",
    "ANTHROPIC_API_KEY",
    "OPENROUTER_API_KEY",
  ])
    vi.stubEnv(name, `${THE_OWNER.mark}-${name}`)
  // The world outside has nothing, and says so at once.
  vi.stubGlobal("fetch", () =>
    Promise.resolve(Response.json({ error: "not found" }, { status: 404 }))
  )
  const since = Date.now()
  const real = Date.now.bind(Date)
  vi.spyOn(Date, "now").mockImplementation(() => now + real() - since)
  for (const level of ["error", "warn", "info", "log"] as const)
    vi.spyOn(console, level).mockImplementation((...said: unknown[]) => {
      logged.push(said.map(String).join(" "))
    })
  test = await openTestDatabase()
  await signInAsOwner(test)
  // As in production: the login is no superuser, so row-level security holds for it.
  await deployAndSignIn(test, "ktrader_runtime, made after accounts")
  world.db = test.db
  world.store = watched.store
  await fillTenants(test.db, watched.store)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await test.close()
})
beforeEach(() => {
  watched.touched.clear()
  logged.length = 0
})

/** Signs somebody in with a cookie that the sign-in of the app could have made. */
async function signIn({ viewer }: Person): Promise<void> {
  const { accountId, userId } = viewer
  world.cookie =
    accountId === undefined
      ? await makeSession(KEY, NOW + YEAR)
      : await makeMemberSession(KEY, { accountId, userId }, NOW + YEAR)
}

const LIMITS = "limits/"
/** What ktrader learns from the market once for everybody, and the odds need: `/api/start`. */
const LEARNED = "jobs/nights.json"
/** ktrader's own signals, for everybody who has the feature: `signalsFor` in `server/storage.ts`. */
const SIGNALS = /^journal(?:-packed)?\//
/** How the two ways of storage say that somebody may not have something. */
const REFUSED = /NotYoursError|permission denied|row-level security/

/** Whether somebody may make the store look at this name. */
function isTheirs(name: string, person: Person): boolean {
  const [area = "", tenant] = name.split("/")
  if (Object.hasOwn(TENANT_AREAS, area))
    return tenant === tenantOf(person.viewer)
  return (
    Object.hasOwn(SHARED_AREAS, area) ||
    Object.hasOwn(SHARED_DOCUMENTS, name) ||
    name.startsWith(LIMITS) ||
    SIGNALS.test(name) ||
    name === LEARNED
  )
}

/** Without the ids themselves: for a record of what this person asked, which holds the ids that they guessed. */
const withoutIds = (text: string): string =>
  PEOPLE.flatMap((one) => Object.values(idsOf(one)))
    // The longest first: one can begin another.
    .sort((a, b) => b.length - a.length)
    .reduce((rest, id) => rest.replaceAll(id, ""), text)

const marksOfOthers = (person: Person): string[] =>
  PEOPLE.filter((one) => one !== person).map(({ mark }) => mark)

/** Every row that is not this person's, and every document. Read past row-level security. */
async function belongingsOfOthers(person: Person): Promise<unknown> {
  const mine = tenantOf(person.viewer)
  const rows: Record<string, unknown[]> = {}
  // On the pool's one connection, so that it waits for what an answer left behind.
  await test.db.transaction(async (tx) => {
    await tx.execute(sql`reset session authorization`)
    // `pg` has no types in this package.
    const read = async <T>(query: SQL): Promise<T[]> =>
      ((await tx.execute(query)) as { rows: T[] }).rows
    const tables = await read<{ name: string }>(
      sql`select tablename as name from pg_tables where schemaname = 'ktrader' order by 1`
    )
    expect(tables.length).toBeGreaterThan(20)
    for (const { name } of tables) {
      rows[name] = await read(
        sql`select to_jsonb(t)::text as row from ktrader.${sql.identifier(name)} t
            where coalesce(to_jsonb(t) ->> 'account_id', '') <> ${mine} order by 1`
      )
    }
    await tx.execute(sql`set session authorization ktrader_runtime`)
  })
  const documents = Object.entries(await watched.everything()).filter(
    ([name]) => name.split("/")[1] !== mine && !name.startsWith(LIMITS)
  )
  return { rows, documents: Object.fromEntries(documents) }
}

interface Asks {
  method?: "GET" | "POST"
  query?: string
  params?: Record<string, string>
  body?: unknown
}

async function send(
  handler: Handler,
  { method = "GET", query = "", params = {}, body }: Asks
): Promise<Response> {
  // Nobody asks too often here.
  now += 61_000
  const request = new Request(`https://ktrader.test/api/x${query}`, {
    method,
    headers: {
      host: "ktrader.test",
      "sec-fetch-site": "same-origin",
      ...(body !== undefined && { "content-type": "application/json" }),
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  })
  world.headers = request.headers
  return handler(request, { params: Promise.resolve(params) })
}

/** Reads a copy of an answer to its end. Of a stream that has none, it reads the first piece and hangs up. */
async function textOf(response: Response): Promise<string> {
  if (!response.headers.get("content-type")?.includes("event-stream"))
    return response.clone().text()
  const reader = response.body?.getReader()
  const first = await reader?.read()
  await reader?.cancel()
  return new TextDecoder().decode(first?.value)
}

const RULE = defaultPlan().rule
const run = (ids: Ids) => `?bot=paper&run=${ids.run}`
const aMessage = (ids: Ids) => ({
  ...{ conversation: ids.chat, id: ids.turn },
  message: "What did the others trade?",
  history: [],
})
const ENTRY = {
  ...{ day: "2026-12-30", kind: "interest", amount: "1.25", note: "Monthly" },
}
const ENTRY_ID = "entered:2026-12-30:interest:1250000:Monthly"
const DECEMBER = "?from=2026-12-01&to=2026-12-31&manual=1&balances=1"

/** Of a strategy that nobody shared. `server/sharing/sharing.test.ts` has those that are. */
const A_START = {
  ...{ id: "0123456789abcdef", money: "paper" },
  ...{ mostToLose: 20, confirms: false },
}

/** What is asked of each route, with the ids of somebody. Null: see the tests further down. */
const ROUTES: Record<string, ((ids: Ids) => Asks[]) | null> = {
  "agent/chat": (ids) => [{}, { query: `?conversation=${ids.chat}` }],
  "agent/message": (ids) => [{ method: "POST", body: aMessage(ids) }],
  "agent/queue": (ids) => [
    { method: "POST", body: { conversation: ids.chat, kind: "resume" } },
    ...(["edit", "now", "remove"] as const).map((kind) => ({
      method: "POST" as const,
      body: { conversation: ids.chat, kind, id: ids.turn },
    })),
  ],
  "agent/sessions": (ids) => [
    {},
    { query: "?kind=coding&archived=1" },
    ...[
      { do: "archive", kind: "chat", id: ids.chat, archived: false },
      { do: "topic", kind: "chat", id: ids.chat, topic: "markets" },
      {
        ...{ do: "branch", id: ids.chat, to: `branch-${ids.chat}` },
        after: { turn: ids.turn },
      },
      // What a browser says that it has is stored as the sender's own, whatever its id is.
      {
        do: "keep",
        id: "only-in-a-tab",
        said: [{ role: "user", text: "Mine" }],
      },
      { do: "archive", kind: "coding", id: "code1", archived: true },
      { do: "delete", kind: "coding", id: "code1" },
      { do: "send", id: "code1", text: "Go on" },
      { do: "stop", id: "code1" },
    ].map((body) => ({ method: "POST" as const, body })),
  ],
  "agent/sessions/[id]": (ids) => [
    { params: { id: ids.chat } },
    { params: { id: "code1" }, query: "?kind=coding" },
  ],
  "agent/settings": () => [
    {},
    { method: "POST", body: { kind: "test", id: "server:anthropic" } },
    { method: "POST", body: { kind: "remove", id: "server:anthropic" } },
    { method: "POST", body: { kind: "order", ids: ["server:anthropic"] } },
  ],
  "kalshi/key": () => [
    {},
    { method: "POST", body: { kind: "check", ...NO_KEY } },
    { method: "POST", body: { kind: "save", ...NO_KEY } },
    { method: "POST", body: { kind: "remove" } },
  ],
  "agent/stop": (ids) => [
    { method: "POST", body: { conversation: ids.chat, turn: ids.turn } },
  ],
  backtest: () => [{}],
  "backtest/jobs": () => [
    {
      method: "POST",
      body: {
        start: {
          ...{ datasetId: DATASET, locked: false, rule: RULE },
          ...{ reaction: { kind: "bot", delayMs: 1_000 }, from: 0, to: NOW },
        },
        account: DEFAULT_ACCOUNT,
      },
    },
  ],
  "backtest/jobs/[run]": (ids) => [
    { params: { run: ids.trial } },
    { params: { run: `../../owner/answers/${ids.trial}` } },
  ],
  "backtest/rules": () => [
    { method: "POST", body: { name: "Mine", rule: RULE } },
  ],
  "backtest/runs": () => [
    {
      method: "POST",
      body: {
        ...{ datasetId: DATASET, locked: false, rule: RULE },
        ...{ reaction: { kind: "bot", delayMs: 1_000 }, from: 0, to: NOW },
      },
    },
  ],
  "backtest/runs/[run]/result": (ids) => [
    {
      method: "POST",
      params: { run: ids.trial },
      body: {
        datasetId: DATASET,
        end: { kind: "problem", problem: "Changed by somebody else." },
      },
    },
  ],
  "backtest/shards/[dataset]/[shard]": (ids) => [
    {
      params: { dataset: DATASET, shard: "2026-12-01.bin" },
      query: `?run=${ids.trial}`,
    },
    { params: { dataset: "..", shard: "../bot/owner/bots.json" } },
  ],
  "bot/accounts": () => [{}],
  "bot/activity": (ids) => [
    { query: "?bot=real" },
    { query: `?bot=${ids.bot}` },
  ],
  "bot/commands": (ids) =>
    ["paper", "real", ids.bot].flatMap((bot) =>
      [{ kind: "stop" }, { kind: "arm", forMs: null }].map((body) => ({
        ...{ method: "POST" as const, query: `?bot=${bot}`, body },
      }))
    ),
  "bot/history": (ids) => [
    { query: run(ids) },
    { query: `?bot=${ids.bot}&run=${ids.realRun}` },
    { query: "?bot=real&check=all" },
  ],
  "bot/marks": (ids) => [{ query: "?bot=real" }, { query: `?bot=${ids.bot}` }],
  "bot/own-trades": (ids) => [
    {
      method: "POST",
      query: `?bot=${ids.bot}`,
      body: { ticker: "KXBTC15M-26DEC281430-30", side: "yes", price: 1_000 },
    },
  ],
  "bot/report": (ids) => [
    { query: `?bot=${ids.bot}&from=2026-12-01&to=2026-12-31` },
    { query: "?bot=paper&from=2026-12-01&to=2026-12-31" },
  ],
  bot: (ids) => [{ query: "?bot=real" }, { query: `?bot=${ids.bot}` }],
  "bot/runs/delete": (ids) => [
    { method: "POST", query: "?bot=paper", body: { runId: ids.run } },
    {
      ...{ method: "POST", query: `?bot=${ids.bot}` },
      body: { runId: ids.realRun },
    },
  ],
  bots: (ids) => [
    {},
    { method: "POST", body: { kind: "rename", bot: ids.bot, name: "Mine" } },
    { method: "POST", body: { kind: "put_away", bot: ids.bot } },
  ],
  "bots/run": (ids) => [
    { query: run(ids) },
    { query: `?bot=${ids.bot}&run=${ids.realRun}` },
  ],
  "bots/summary": () => [{}],
  "bots/compare": () => [{}],
  // Each capability has a test of its own below.
  "capabilities/[name]": null,
  "capabilities/openapi": () => [{}],
  capabilities: () => [{}],
  coins: () => [{}],
  mcp: (ids) => [
    {
      method: "POST",
      body: {
        ...{ jsonrpc: "2.0", id: 1, method: "tools/call" },
        params: {
          name: "bot_history",
          arguments: { bot: ids.bot, run: ids.run },
        },
      },
    },
    {
      method: "POST",
      body: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    },
  ],
  artifacts: ({ artifact: id }) => [
    {},
    { query: "?search=wrote&kind=performance&days=30&sort=name" },
    ...[
      { do: "rename", id, title: "Mine" },
      { do: "delete", id },
    ].map((body) => ({ method: "POST" as const, body })),
  ],
  "artifacts/[id]": ({ artifact: id }) => [
    { params: { id } },
    { params: { id }, query: "?version=1&ink=dark" },
    { params: { id: "../owner/index" } },
  ],
  "artifacts/[id]/paper": ({ artifact: id }) => [
    { params: { id }, query: "?version=1&cover=1" },
  ],
  "artifacts/[id]/pdf": ({ artifact: id }) => [
    { params: { id }, query: "?save=1" },
  ],
  "artifacts/[id]/picture": ({ artifact: id }) => [{ params: { id } }],
  // Each reading has a test of its own below.
  "pages/[name]": null,
  "reports/statement": ({ bot }) => [
    {},
    { query: DECEMBER },
    { query: `?money=paper&balances=1&bot=paper&bot=${bot}` },
  ],
  "reports/statement/pdf": () => [{}, { query: DECEMBER }],
  "reports/statement/csv": ({ bot }) => [
    { query: `?money=paper&list=trades&bot=paper&bot=${bot}` },
    { query: "?money=paper&balances=1&list=cash" },
  ],
  "reports/statement/save": () => [
    { method: "POST", query: "?money=paper&balances=1" },
  ],
  "reports/entries": () => [
    {},
    { method: "POST", body: { add: ENTRY } },
    { method: "POST", body: { file: "day,kind,amount\n2026-12-30,credit,2" } },
    {},
    { method: "POST", body: { remove: ENTRY_ID } },
  ],
  "session/csp": () => [{ method: "POST", body: { "csp-report": {} } }],
  session: () => [{}],
  // Without a way to send mail. `server/users/sign-in.test.ts` has all three with one.
  "session/email": () => [
    { method: "POST", body: { email: "anna@example.com" } },
  ],
  "session/link": () => [{ method: "POST", body: { token: "a".repeat(43) } }],
  // A wrong code gets 401, like somebody who is not signed in.
  "session/code": null,
  // It ends what began before it. The sessions of this test begin later.
  "session/everywhere": () => [{ method: "POST" }],
  "session/sign-out": () => [{ method: "POST" }],
  settings: () => [
    {},
    {
      method: "POST",
      body: { account: "owner", values: { watchFalseAlarms: "weekly" } },
    },
  ],
  shared: () => [{}],
  "shared/start": () => [{ method: "POST", body: A_START }],
  "shared/stop": () => [{ method: "POST", body: {} }],
  start: () => [{}],
  "strategies/delete": (ids) => [
    { method: "POST", body: { strategies: [`saved:${ids.rule}`] } },
    { method: "POST", body: { strategies: [`trial:${ids.trial}`] } },
  ],
  "strategies/restore": (ids) => [
    { method: "POST", body: { strategies: [`saved:${ids.rule}`] } },
  ],
  "strategies/runs": (ids) => [
    { query: "?ref=version:above-98@1" },
    { query: `?ref=saved:${ids.rule}` },
    { query: `?ref=run:${ids.run}` },
  ],
  stream: () => [{ query: "?seconds=1" }],
  trading: () => [{}, { query: "?contract=crypto-15m" }],
}
/** For the super user, or for a job with its secret. A member is turned away before anything is read. */
const SYSTEM_ROUTES = [
  "bot/watch",
  "gap-scan",
  "jobs/health",
  "kalshi/check",
  "recorder/health",
  "sharing",
  "strategies/results",
  "users",
  "users/own-address",
]

const MODULES = import.meta.glob<Record<string, Handler>>("./**/route.ts")
const pathOf = (file: string): string => file.slice(2, -"/route.ts".length)
const load = async (path: string) => {
  const found = MODULES[`./${path}/route.ts`]
  if (!found) throw new Error(`There is no route ${path}.`)
  return found()
}

const MEMBERS = [ANNA, BERT]
const CASES = <T>(all: readonly T[]) =>
  all.flatMap((one) => MEMBERS.map((person) => [one, person.mark] as const))
const who = (mark: string): Person => {
  const found = PEOPLE.find((person) => person.mark === mark)
  if (!found) throw new Error(`Nobody has the mark ${mark}.`)
  return found
}

/**
 * Runs all that one person asks for, and holds the proofs against it. Storage refuses nothing on
 * the way: a question that it refuses gets no answer, and would pass the other proofs with none.
 */
async function expectKeptApart(
  person: Person,
  asks: () => Promise<Response[]>,
  shown: (text: string) => string = (text) => text
): Promise<Response[]> {
  await signIn(person)
  const before = await belongingsOfOthers(person)
  watched.touched.clear()
  logged.length = 0
  const answers = await asks()
  expect(logged.filter((line) => REFUSED.test(line))).toEqual([])
  const names = [...watched.touched]
  expect(names.filter((name) => !isTheirs(name, person))).toEqual([])
  for (const answer of answers) {
    const text = `${JSON.stringify([...answer.headers])}${shown(await textOf(answer))}`
    for (const mark of marksOfOthers(person)) expect(text).not.toContain(mark)
  }
  expect(await belongingsOfOthers(person)).toEqual(before)
  return answers
}

/** In this order, so that somebody's own request comes last: it may take away what is theirs. */
const everybodysIds = (person: Person): Ids[] =>
  [...PEOPLE.filter((one) => one !== person), person].map(idsOf)

it("leaves the owner's documents under the names that they had before there were tenants", async () => {
  const names = Object.keys(await watched.everything())
  for (const name of [
    "bot/owner/bots.json",
    "bot/owner/control.json",
    "bot/owner/status.json",
    "bot/owner/own-trades.json",
    "bot/owner/real/control.json",
    `bot/owner/bots/${THE_OWNER.bot}/control.json`,
    "agent/owner/approvals.json",
    `backtest/owner/${DATASET}.json`,
  ])
    expect(names).toContain(name)
})

describe("every route", () => {
  it("has a line here, or is one of the super user's or of a job's", () => {
    const files = Object.keys(MODULES).map(pathOf)
    const known = [
      ...Object.keys(ROUTES),
      ...SYSTEM_ROUTES,
      ...files.filter((path) => path.startsWith("cron/")),
    ]
    expect([...files].sort()).toEqual([...known].sort())
  })

  const asked = Object.keys(ROUTES).filter((path) => ROUTES[path] !== null)
  it.each(CASES(asked))("%s keeps to the tenant of %s", async (path, mark) => {
    const person = who(mark)
    const handlers = await load(path)
    await expectKeptApart(person, async () => {
      const answers: Response[] = []
      for (const ids of everybodysIds(person))
        for (const one of ROUTES[path]?.(ids) ?? []) {
          const handler = handlers[one.method ?? "GET"]
          if (!handler) throw new Error(`${path} has no ${one.method}.`)
          const answer = await send(handler, one)
          // The session counted: what follows is about data, not about the lock.
          expect(answer.status, path).not.toBe(401)
          answers.push(answer)
        }
      return answers
    })
  })

  it("answers with what is the person's own", async () => {
    const { GET } = await load("bot/history")
    for (const person of PEOPLE) {
      await signIn(person)
      const answer = GET && (await send(GET, { query: run(idsOf(person)) }))
      expect(answer?.status).toBe(200)
      expect(await answer?.text()).toContain(`Bought ${person.mark}`)
    }
  })

  it("shows a person their own conversation with the agent, and nobody else's", async () => {
    const { GET } = await load("agent/chat")
    const { POST } = await load("agent/stop")
    if (!GET || !POST) throw new Error("The routes of the chat are gone.")
    const shown = async (query: string) =>
      textOf(await send(GET, { query: `?${query}` }))
    for (const person of PEOPLE) {
      await signIn(person)
      const own = `Told ${person.mark}`
      expect(await shown("")).toContain(own)
      expect(await shown(`conversation=${idsOf(person).chat}`)).toContain(own)
      for (const other of PEOPLE.filter((one) => one !== person)) {
        const { chat: conversation, turn } = idsOf(other)
        expect(await shown(`conversation=${conversation}`)).toContain(
          '"type":"none"'
        )
        const body = { conversation, turn }
        const answer = await send(POST, { method: "POST", body })
        expect(answer.status).toBe(404)
      }
    }
  })

  it("opens a report to a person of its tenant alone, in every form that it has", async () => {
    const forms = ["", "/paper", "/pdf", "/picture"]
    const list = (await load("artifacts")).GET
    if (!list) throw new Error("The library is gone.")
    // The tests above let everybody delete their own.
    for (const person of PEOPLE) await fillLibrary(watched.store, person)
    for (const person of PEOPLE) {
      await signIn(person)
      const shown = await textOf(await send(list, {}))
      for (const one of PEOPLE) {
        const isOwn = one === person
        expect(shown.includes(`report-${one.mark}`)).toBe(isOwn)
        for (const form of forms) {
          const { GET } = await load(`artifacts/[id]${form}`)
          const params = { id: idsOf(one).artifact }
          const answer = GET && (await send(GET, { params }))
          expect(answer?.status, form).toBe(isOwn ? 200 : 404)
        }
      }
    }
    // Without a session the address of a report says nothing, whoever passed it on.
    world.cookie = undefined
    for (const form of forms) {
      const { GET } = await load(`artifacts/[id]${form}`)
      const params = { id: idsOf(THE_OWNER).artifact }
      const answer = GET && (await send(GET, { params }))
      expect(answer?.status, form).toBe(401)
    }
  })

  it.each(CASES(SYSTEM_ROUTES))(
    "%s turns %s away and reads nothing",
    async (path, mark) => {
      const { GET, POST } = await load(path)
      const [answer] = await expectKeptApart(who(mark), async () => {
        if (GET) return [await send(GET, { query: "?bot=real" })]
        return POST ? [await send(POST, { method: "POST", body: {} })] : []
      })
      expect(answer?.status).toBe(403)
      expect([...watched.touched]).toEqual([])
    }
  )

  const jobs = Object.keys(MODULES)
    .map(pathOf)
    .filter((path) => path.startsWith("cron/"))
  it.each(jobs)("%s runs for no member", async (path) => {
    const { GET } = await load(path)
    await signIn(ANNA)
    const answer = GET && (await send(GET, {}))
    expect(answer?.status).toBe(401)
    expect([...watched.touched]).toEqual([])
  })
})

/** What each reading is asked. One that is left out is asked for nothing. */
const ASKED: Partial<Record<ReadingName, (ids: Ids) => unknown[]>> = {
  missing: () => [["storage"]],
  settings: () => ["profile", "trading", "users"],
  contract: () => ["crypto-15m", "updown-15"],
  strategy: (ids) => [`saved:${ids.rule}`, "version:above-98@1"],
  strategyRuns: (ids) => [`saved:${ids.rule}`, `run:${ids.run}`],
  bot: (ids) => ["real", ids.bot],
  newestRun: (ids) => ["paper", ids.bot],
  botSwitch: (ids) => ["paper", ids.bot],
  labResults: () => [{ isUnusedWhole: false }],
  experiments: () => [
    { text: null, subject: null, status: null, partOf: null, before: null },
  ],
  experiment: () => [`test-${THE_OWNER.mark}`],
  changes: () => [{ before: null }],
  journal: () => [
    { show: "all", before: null, choice: { class: [], asset: [], kind: [] } },
  ],
  labStrategy: () => [`strategy-${THE_OWNER.mark}`],
}
/** What they are told is the super user's alone. */
const SYSTEM_READINGS: readonly ReadingName[] = [
  ...(["missing", "strategies", "strategy", "wakes", "candidates"] as const),
  ...(["labResults", "experiments", "experiment", "changes"] as const),
  ...(["labStrategies", "labStrategy", "labGaps", "labBench"] as const),
]

describe("every reading of a page", () => {
  const names = Object.keys(READINGS) as ReadingName[]

  const askAll = async (name: ReadingName, allIds: Ids[]) => {
    const { GET } = await load("pages/[name]")
    const answers: Response[] = []
    for (const ids of allIds)
      for (const asked of ASKED[name]?.(ids) ?? [null])
        if (GET)
          answers.push(
            await send(GET, {
              params: { name },
              query: `?${new URLSearchParams({ asked: pack(asked) }).toString()}`,
            })
          )
    return answers
  }

  it.each(CASES(names))("%s keeps to the tenant of %s", async (name, mark) => {
    const person = who(mark)
    const answers = await expectKeptApart(person, () =>
      askAll(name, everybodysIds(person))
    )
    for (const answer of answers) {
      expect(answer.status, await answer.clone().text()).toBe(200)
      if (SYSTEM_READINGS.includes(name))
        expect(["null", "[]"]).toContain(
          JSON.stringify(
            ((await answer.json()) as { told: unknown }).told ?? null
          )
        )
    }
  })

  it("tells the owner what it keeps from a member", async () => {
    await signIn(THE_OWNER)
    for (const name of ["wakes", "experiments"] as const) {
      const [answer] = await askAll(name, [idsOf(THE_OWNER)])
      expect(await answer?.text(), name).toContain(THE_OWNER.mark)
    }
  })
})

const nothing = (): object[] => [{}]
/** The same for both old bots and for the one on somebody's list. */
const ofBots =
  (more: (ids: Ids) => object = () => ({})) =>
  (ids: Ids): object[] =>
    ["paper", "real", ids.bot].map((bot) => ({ bot, ...more(ids) }))
const COIN = { coin: "BTC" }
const TICKER = "KXBTC15M-26DEC281430-30"
const MARKETS = [{ series: "KXBTC15M" }]

/** The inputs of each capability that a member may have. The others are the super user's. */
const INPUTS: Partial<Record<CapabilityName, (ids: Ids) => object[]>> = {
  account_statement: () => [
    {},
    { manual: true, balances: true },
    { money: "paper", balances: true },
  ],
  accounts_read: nothing,
  agent_settings_read: nothing,
  kalshi_key_read: nothing,
  agent_settings_save: () => [{ effort: "high" }],
  approvals_list: () => [{}, { before: "0000000000000-x" }],
  artifact_create: () => [
    {
      ...{ title: "Mine", kind: "performance" },
      blocks: [
        { type: "text", text: "Mine alone." },
        {
          ...{ type: "table", source: { tool: "bots_list" }, list: "bots" },
          columns: [{ label: "Bot", field: "id" }],
        },
      ],
    },
  ],
  artifact_delete: (ids) => [{ id: ids.artifact }],
  artifact_list: () => [{}, { search: "wrote" }],
  artifact_read: (ids) => [
    { id: ids.artifact },
    { id: ids.artifact, version: 1 },
  ],
  artifact_rename: (ids) => [{ id: ids.artifact, title: "Mine" }],
  artifact_revise: (ids) => [
    { id: ids.artifact, blocks: [{ type: "keep", block: "b1" }] },
  ],
  backtest_look: (ids) => [{ ruleId: ids.rule, dataset: DATASET }],
  backtest_result: (ids) => [{ run: ids.trial }],
  backtest_run: () => [{ dataset: DATASET, rule: RULE }],
  backtest_setup: nothing,
  bot_activity: ofBots(),
  bot_assign_strategies: ofBots((ids) => ({
    strategies: [{ strategy: `saved:${ids.rule}`, markets: MARKETS }],
  })),
  bot_assign_strategy: ofBots((ids) => ({ strategy: `saved:${ids.rule}` })),
  bot_capture: ofBots(),
  bot_clear_order: ofBots((ids) => ({ clientId: `${ids.run}-0001` })),
  bot_create: (ids) => [
    {
      ...{ name: "Mine", money: "paper" },
      strategies: [{ strategy: `saved:${ids.rule}`, markets: MARKETS }],
    },
  ],
  bot_delays: ofBots(),
  bot_history: ofBots(({ run, realRun, bot }) => ({
    run: bot === "paper" ? run : realRun,
  })),
  bot_ledger: ofBots((ids) => ({ run: ids.realRun })),
  bot_move: () => [{ commit: "b".repeat(40) }],
  bot_positions: ofBots(),
  bot_put_away: (ids) => [{ bot: ids.bot }],
  bot_rename: ofBots(() => ({ name: "Mine" })),
  bot_report: ofBots(),
  bot_review: ofBots(),
  bot_run_delete: (ids) => [{ runId: ids.run }, { runId: ids.realRun }],
  bot_set_kalshi_account: (ids) => [
    { bot: "real", subaccount: 3 },
    { bot: ids.bot, subaccount: 3 },
  ],
  bot_set_limits: ofBots(() => ({ limits: { maxOpenOrders: 3 } })),
  bot_set_money: ofBots(() => ({
    sizing: { kind: "contracts", contracts: 5 },
  })),
  bot_shares_set: (ids) => [
    { shares: [{ bot: "real", percent: 100 }] },
    { shares: [{ bot: ids.bot, percent: 100 }] },
  ],
  bot_start: ofBots(() => ({ minutes: 30 })),
  bot_start_over: (ids) => [{ strategy: `saved:${ids.rule}` }],
  bot_start_paper_run: nothing,
  bot_status: ofBots(),
  bot_stop: ofBots(),
  bots_list: nothing,
  bots_summary: nothing,
  bots_compare: (ids) => [{}, { of: ids.bot }],
  changes_list: nothing,
  conversation_branch: (ids) => [{ id: ids.chat, turn: ids.turn }],
  conversation_read: (ids) => [{ id: ids.chat }],
  chart_draw: (ids) => [
    {
      ...{ title: "Theirs", minutes: 60 },
      panes: [{ series: [{ data: "coin_price" }] }],
    },
    {
      ...{ title: "Theirs", minutes: 60 },
      panes: [{ series: [{ data: "bot_profit", bot: ids.bot }] }],
    },
  ],
  coin_history: () => [COIN],
  flow_history: nothing,
  journal_read: nothing,
  market_read: () => [{ ticker: TICKER }],
  markets_list: () => [COIN],
  news_read: nothing,
  own_price_save: () => [
    {
      ticker: TICKER,
      contract: "yes",
      cents: 40,
    },
  ],
  record_read: nothing,
  rule_commit: () => [{ name: "Mine", rule: RULE }],
  rule_delete: (ids) => [{ ruleId: ids.rule }],
  session_archive: (ids) => [
    { kind: "chat", id: ids.chat, archived: false },
    { kind: "coding", id: "code1" },
  ],
  // Of a conversation: see "the sessions" below, because a person's own would be gone.
  session_delete: () => [{ kind: "coding", id: "code1" }],
  session_list: () => [{}, { kind: "coding", archived: true }],
  session_topic_set: (ids) => [
    { kind: "chat", id: ids.chat, topic: "markets" },
  ],
  settings_read: nothing,
  shared_strategies_list: nothing,
  shared_strategy_start: () => [{ id: A_START.id }],
  shared_strategy_stop: nothing,
  signals_now: nothing,
  statement_entries_add: () => [{ entries: [ENTRY] }],
  statement_entry_remove: (ids) => [{ id: `entered:${ids.run}` }],
  statement_save: () => [{ money: "paper", balances: true }],
  strategy_delete: (ids) => [{ strategies: [`saved:${ids.rule}`] }],
  strategy_restore: (ids) => [{ strategies: [`saved:${ids.rule}`] }],
  strategy_runs: (ids) => [
    { strategy: `saved:${ids.rule}` },
    { strategy: `run:${ids.run}` },
  ],
  trading_overview: nothing,
  underlying_values_list: nothing,
  web_read: () => [{ url: "https://example.com/", question: "What is it?" }],
  web_search: () => [{ search: "bitcoin price data" }],
}

describe("every capability", () => {
  const open = NAMES.filter((name) => CAPABILITIES[name].needs !== "system")
  const closed = NAMES.filter((name) => CAPABILITIES[name].needs === "system")
  const call = async (name: string, input: object): Promise<Response> => {
    const { POST } = await load("capabilities/[name]")
    if (!POST) throw new Error("The door is gone.")
    return send(POST, { method: "POST", params: { name }, body: input })
  }

  it("has its inputs here when a member may have it", () => {
    expect(Object.keys(INPUTS).sort()).toEqual([...open].sort())
  })

  it.each(CASES(open))("%s keeps to the tenant of %s", async (name, mark) => {
    const person = who(mark)
    const answers = await expectKeptApart(
      person,
      async () => {
        const all: Response[] = []
        for (const ids of everybodysIds(person))
          for (const input of INPUTS[name]?.(ids) ?? [])
            all.push(await call(name, withWhy(name, input)))
        return all
      },
      name === "record_read" ? withoutIds : undefined
    )
    for (const answer of answers) {
      const text = await answer.text()
      // The input was right, so this is the answer of the one who carries it out.
      expect(text).not.toMatch(/"reason":"(?:bad_input|not_allowed|signed_out)/)
    }
  })

  it.each(closed)("%s is refused to a member, and not listed", async (name) => {
    const [answer] = await expectKeptApart(ANNA, async () => [
      await call(name, withWhy(name, {})),
    ])
    expect(answer?.status).toBe(403)
    expect(
      [...watched.touched].filter((one) => !one.startsWith(LIMITS))
    ).toEqual([])
  })
  it("reads a member's own runs and the signals, and does not call the database gone", async () => {
    for (const person of MEMBERS) {
      await signIn(person)
      const ids = idsOf(person)
      const asks = {
        bot_ledger: { bot: ids.bot, run: ids.realRun },
        bot_report: { bot: ids.bot },
        bots_summary: {},
        bots_compare: {},
        trading_overview: {},
        journal_read: {},
        signals_now: {},
        flow_history: {},
        underlying_values_list: {},
        backtest_setup: {},
      }
      for (const [name, input] of Object.entries(asks)) {
        const answer = await call(name, input)
        const text = await answer.text()
        expect(answer.status, `${name}: ${text}`).toBe(200)
        expect(text, name).not.toMatch(/did not answer|could not be read/)
      }
    }
  })

  it("is offered to the agent of a member, over every way in, without the super user's", () => {
    const offered = (one: Person, via: WayIn) =>
      listFor({ viewer: one.viewer, via }).map(({ name }) => name)
    for (const via of ["app", "mcp", "cli", "http"] as const) {
      expect(offered(ANNA, via)).toEqual(
        open.filter((name) => offered(THE_OWNER, via).includes(name))
      )
      expect(offered(THE_OWNER, via)).toEqual(expect.arrayContaining(closed))
    }
  })
})

describe("an id of somebody else's", () => {
  /** What an answer says about an id: whether it went well, and if not, why. */
  const gist = async (answer: Response): Promise<string> => {
    const text = await textOf(answer)
    const reason = /"reason":"(\w+)","error":"([^"]*)"/.exec(text)
    return [answer.status, reason?.[1], reason?.[2]].join(" ")
  }

  it("is answered like one that nobody has, by every route", async () => {
    await signIn(ANNA)
    for (const [path, asks] of Object.entries(ROUTES)) {
      if (!asks) continue
      const handlers = await load(path)
      const gists = async (ids: Ids): Promise<string[]> => {
        const all: string[] = []
        for (const one of asks(ids)) {
          const handler = handlers[one.method ?? "GET"]
          if (handler) all.push(await gist(await send(handler, one)))
        }
        return all
      }
      const unknown = await gists(idsOf(NOBODY))
      for (const person of [BERT, THE_OWNER])
        expect(await gists(idsOf(person)), path).toEqual(unknown)
    }
  })

  it("is answered like one that nobody has, by every capability", async () => {
    await signIn(ANNA)
    const { POST } = await load("capabilities/[name]")
    if (!POST) throw new Error("The door is gone.")
    for (const [name, inputs] of Object.entries(INPUTS)) {
      const gists = async (ids: Ids): Promise<string[]> => {
        const all: string[] = []
        for (const input of inputs(ids))
          all.push(
            await gist(
              await send(POST, {
                ...{ method: "POST", params: { name } },
                body: withWhy(name, input),
              })
            )
          )
        return all
      }
      const unknown = await gists(idsOf(NOBODY))
      for (const person of [BERT, THE_OWNER])
        expect(await gists(idsOf(person)), name).toEqual(unknown)
    }
  })
})

describe("the sessions", () => {
  it("of somebody else can be deleted by nobody", async () => {
    const { POST } = await load("agent/sessions")
    const door = (await load("capabilities/[name]")).POST
    if (!POST || !door) throw new Error("The doors are gone.")
    for (const person of PEOPLE)
      await expectKeptApart(person, async () => {
        const answers: Response[] = []
        for (const other of PEOPLE.filter((one) => one !== person)) {
          const session = { kind: "chat", id: idsOf(other).chat }
          const refused = [
            await send(POST, {
              method: "POST",
              body: { do: "delete", ...session },
            }),
            await send(door, {
              ...{ method: "POST", params: { name: "session_delete" } },
              body: withWhy("session_delete", session),
            }),
          ]
          for (const answer of refused) expect(answer.status).toBe(404)
          answers.push(...refused)
        }
        return answers
      })
  })

  it("that write code are shown to the owner alone, and no member reaches their server", async () => {
    vi.stubEnv("STELLA_URL", "https://stella.test")
    vi.stubEnv("STELLA_TOKEN", "a-made-up-token-for-this-test")
    const session = codingSession({ title: `Coding ${THE_OWNER.mark}` })
    const asked = vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        Response.json({
          ...{ sessions: [session], lacks: [] },
          ...{ session, entries: [], next: 0 },
        })
      )
    )
    const list = await load("agent/sessions")
    const one = await load("agent/sessions/[id]")
    const all = async () => {
      if (!list.GET || !list.POST || !one.GET)
        throw new Error("The doors are gone.")
      const code = { params: { id: session.id }, query: "?kind=coding" }
      return [
        await send(list.GET, {}),
        await send(one.GET, code),
        await send(list.POST, {
          method: "POST",
          body: { do: "send", id: session.id, text: "Go on" },
        }),
      ]
    }
    for (const person of MEMBERS) {
      const answers = await expectKeptApart(person, all)
      expect(answers.map(({ status }) => status)).toEqual([200, 404, 404])
    }
    expect(asked).not.toHaveBeenCalled()
    await signIn(THE_OWNER)
    const [shown] = await all()
    expect(await shown?.text()).toContain(session.title)
    expect(asked).toHaveBeenCalled()
    asked.mockRestore()
  })
})

describe("real money", () => {
  it("is traded for no member: the server of the bots has no key of theirs", async () => {
    const { POST } = await load("bot/commands")
    for (const person of MEMBERS) {
      await signIn(person)
      for (const bot of ["real", person.bot]) {
        const answer =
          POST &&
          (await send(POST, {
            ...{ method: "POST", query: `?bot=${bot}` },
            body: { kind: "arm", forMs: null },
          }))
        expect(answer?.status).toBe(409)
        expect(await answer?.json()).toMatchObject({ reason: "no_server" })
      }
      const tenant = tenantOf(person.viewer)
      const commands = Object.entries(await watched.everything()).filter(
        ([name]) => name.startsWith(`bot/${tenant}/`) && /control/.test(name)
      )
      expect(commands.length).toBeGreaterThan(0)
      for (const [name, text] of commands)
        expect(JSON.parse(text), name).toMatchObject({ enabled: false })
    }
  })

  it("has a key in the environment for the owner alone", async () => {
    const vault = environmentVault()
    expect(await vault.find(THE_OWNER.viewer, "trade")).not.toBeNull()
    for (const { viewer } of MEMBERS)
      for (const purpose of ["read", "demo", "trade"] as const)
        expect(await vault.find(viewer, purpose)).toBeNull()
  })
})
