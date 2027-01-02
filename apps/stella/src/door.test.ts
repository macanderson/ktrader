import { execFile } from "node:child_process"
import {
  createServer,
  request,
  type RequestListener,
  type Server,
} from "node:http"
import type { AddressInfo } from "node:net"
import path from "node:path"

import { connectIssues, type IssueAsked } from "@ktrader/agent/issues"
import { connectCoding } from "@ktrader/agent/sessions"
import { afterEach, expect, it } from "vitest"

import { openDoor } from "./door"
import type { Issues } from "./issues"
import { Refusal } from "./sessions"
import { ASKED, openBench, settled } from "./testing/tools"

const open: Server[] = []
afterEach(() => {
  for (const server of open.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

async function listen(server: Server): Promise<number> {
  open.push(server)
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => {
      resolve()
    })
  )
  return (server.address() as AddressInfo).port
}

async function doors({
  engine = (_, response) => response.end("{}"),
  token = "right",
  silenceMs,
  issues = null,
}: {
  engine?: RequestListener
  token?: string | null
  silenceMs?: number
  issues?: Issues | null
} = {}) {
  const bench = openBench()
  const { sessions } = bench
  const report = (what: string) => bench.problems.push(what)
  const enginePort = await listen(createServer(engine))
  const outer = await listen(
    openDoor({
      sessions,
      token: () => token,
      engine: { host: "127.0.0.1", port: enginePort },
      issues,
      report,
      silenceMs,
    })
  )
  const inner = await listen(
    openDoor({ sessions, token: null, engine: null, issues: null, report })
  )
  return { ...bench, url: `http://127.0.0.1:${outer}`, inner }
}
const RIGHT = { authorization: "Bearer right" }

it("lets nobody in without the token", async () => {
  const { url } = await doors()
  for (const authorization of ["", "Bearer wrong", "right"])
    for (const at of ["/sessions", "/v1/turns"])
      expect(
        (await fetch(url + at, { headers: { authorization } })).status
      ).toBe(401)
  expect((await fetch(`${url}/healthz`)).status).toBe(200)
  const { url: early } = await doors({ token: null })
  expect((await fetch(`${early}/sessions`, { headers: RIGHT })).status).toBe(
    503
  )
})

it("keeps web pages out of the door that asks for no token", async () => {
  const { inner, sessions } = await doors()
  const ask = (headers: Record<string, string>, method = "GET") =>
    new Promise<number | undefined>((resolve, reject) => {
      const asked = request(
        { host: "127.0.0.1", port: inner, path: "/sessions", method, headers },
        (answer) => {
          answer.resume()
          resolve(answer.statusCode)
        }
      )
      asked.on("error", reject)
      asked.end(method === "POST" ? JSON.stringify(ASKED) : undefined)
    })
  const page = { origin: "https://a.page", "content-type": "text/plain" }
  expect(await ask(page, "POST")).toBe(403)
  // A page can give its own name the address 127.0.0.1.
  expect(await ask({ host: `a.page:${inner}` })).toBe(403)
  expect(sessions.list().sessions).toEqual([])
  expect(await ask({})).toBe(200)
})

it("serves the client that the web app uses", async () => {
  const { url, turns } = await doors()
  const coding = connectCoding({ url: `${url}/`, token: "right" })
  const { id } = await coding.start(ASKED)
  await settled()
  expect((await coding.list()).sessions).toMatchObject([
    { id, state: "working", repository: "macanderson/ktrader" },
  ])
  turns[0]?.heard.onEntry({ kind: "said", text: "Hello." })
  const { entries, next } = await coding.read(id, 1)
  expect(entries).toEqual([{ kind: "said", text: "Hello." }])
  expect(next).toBe(2)
  expect((await coding.stop(id)).state).toBe("stopped")
  expect((await coding.send(id, "Go on.")).state).toBe("working")
  await expect(coding.read("nosuch", 0)).rejects.toThrow(
    "There is no session with the id nosuch."
  )
  expect(await coding.read(id, 0, { last: 1, before: 2 })).toMatchObject({
    from: 1,
    entries: [{ kind: "said", text: "Hello." }],
  })
  await coding.remove(id)
  expect((await coding.list()).sessions).toEqual([])
})

it("lets a session ask its owner, for itself only, and delete nothing", async () => {
  const { url, inner, sessions } = await doors()
  const { id } = sessions.start(ASKED, null)
  const post = (at: string, path: string, headers: Record<string, string>) =>
    fetch(`${at}/sessions/${id}/${path}`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "Mint or blue?" }),
    }).then(({ status }) => status)
  const door = `http://127.0.0.1:${inner}`
  expect(await post(door, "question", {})).toBe(404)
  expect(await post(door, "question", { "x-coding-session": "other" })).toBe(
    404
  )
  expect(await post(door, "remove", { "x-coding-session": id })).toBe(404)
  expect(sessions.read(id, 0).session.question).toBeNull()
  expect(await post(door, "question", { "x-coding-session": id })).toBe(200)
  expect(sessions.read(id, 0).session.question).toBe("Mint or blue?")
  expect(await post(url, "remove", {})).toBe(401)
  expect(await post(url, "remove", RIGHT)).toBe(200)
})

it("serves issues to the client of the web app, and to nobody without the token", async () => {
  const asked: unknown[] = []
  const issues: Issues = {
    answer: (one) => {
      asked.push(one)
      return one.do === "list"
        ? Promise.resolve({ total: 0, issues: [] })
        : Promise.reject(new Refusal(404, "There is none.", "no_issue"))
    },
  }
  const { url, inner } = await doors({ issues })
  const LIST = {
    do: "list",
    repository: "macanderson/ktrader",
    state: "open",
    labels: [],
    text: null,
    page: 1,
  } satisfies IssueAsked
  const client = (to: string, token = "right") =>
    connectIssues({ url: to, token })
  expect(await client(url).ask(LIST)).toEqual({
    ok: true,
    value: { total: 0, issues: [] },
  })
  expect(
    await client(url).ask({
      do: "look",
      repository: "macanderson/ktrader",
      number: 1,
    })
  ).toEqual({
    ...{ ok: false, status: 404, reason: "no_issue" },
    error: "There is none.",
  })
  expect(asked).toHaveLength(2)
  for (const [to, token] of [
    [url, "wrong"],
    [`http://127.0.0.1:${inner}`, "right"],
  ] as const)
    expect(await client(to, token).ask(LIST)).toMatchObject({ ok: false })
  const other = { ...LIST, repository: "macanderson/stella" } as never
  expect(await client(url).ask(other)).toMatchObject({
    ok: false,
    error: expect.stringContaining("Only the issues of") as string,
  })
  expect(asked).toHaveLength(2)

  // A server from before, and one that is gone.
  const { url: old } = await doors()
  expect(await client(old).ask(LIST)).toMatchObject({
    reason: "no_issues",
    error: expect.stringContaining("Bring it up to date") as string,
  })
  expect(
    await client("http://127.0.0.1:1").ask({
      do: "create",
      repository: "macanderson/ktrader",
      title: "A",
      body: "",
      labels: [],
    })
  ).toMatchObject({
    reason: "no_answer",
    error: expect.stringContaining("Send the same call again") as string,
  })
})

it("takes no request that git or a path could misread", async () => {
  const { url, sessions } = await doors()
  const wrong = [
    { repository: "--upload-pack=x/y" },
    { repository: "a/b/c" },
    { repository: "../x" },
    { base: "-x" },
    { base: "a..b" },
    { model: "--api-key" },
    { effort: "huge" },
    { prompt: " " },
  ]
  for (const one of wrong) {
    const answer = await fetch(`${url}/sessions`, {
      method: "POST",
      headers: RIGHT,
      body: JSON.stringify({ ...ASKED, ...one }),
    })
    expect(answer.status, JSON.stringify(one)).toBe(400)
  }
  expect(
    (await fetch(`${url}/sessions/..%2Fx`, { headers: RIGHT })).status
  ).toBe(400)
  expect(sessions.list().sessions).toEqual([])
})

it("hands the turns of the in-app agent on, and keeps a silent answer alive between two events", async () => {
  const seen: { url?: string; host?: string; body: string }[] = []
  const { url } = await doors({
    silenceMs: 30,
    engine: (request, response) => {
      let body = ""
      request.on("data", (part: Buffer) => (body += part.toString()))
      request.on("end", () => {
        seen.push({ url: request.url, host: request.headers.host, body })
        response.writeHead(200, { "content-type": "text/event-stream" })
        response.write("data: 1\n\n")
        // The second event comes in two halves, with a long silence in it and after it.
        setTimeout(() => response.write("data: "), 80)
        setTimeout(() => response.write("2\n\n"), 180)
        setTimeout(() => response.end("data: 3\n\n"), 260)
      })
    },
  })
  const answer = await fetch(`${url}/v1/turns/7/events?after=0`, {
    method: "POST",
    headers: RIGHT,
    body: "hello",
  })
  const text = await answer.text()
  expect(seen).toMatchObject([
    { url: "/v1/turns/7/events?after=0", body: "hello" },
  ])
  expect(seen[0]?.host).toMatch(/^127\.0\.0\.1/)
  expect(text).toContain(": still here\n\n")
  expect(text.replaceAll(": still here\n\n", "")).toBe(
    "data: 1\n\ndata: 2\n\ndata: 3\n\n"
  )
})

it("is not well when the engine of the agent is gone", async () => {
  const { url } = await doors({
    engine: (_, response) => {
      response.statusCode = 500
      response.end()
    },
  })
  expect((await fetch(`${url}/healthz`)).status).toBe(503)
})

it("lets a session start another one from its shell, with its own repository and model", async () => {
  const { inner, sessions, turns } = await doors()
  const { id } = sessions.start(
    { ...ASKED, repository: "macanderson/stella", effort: "high" },
    null
  )
  await settled()
  const run = (args: string[], input = "") =>
    new Promise<{ out: string; err: string }>((resolve) => {
      const child = execFile(
        process.execPath,
        [
          path.join(import.meta.dirname, "..", "bin", "coding-session.mjs"),
          ...args,
        ],
        {
          env: {
            CODING_SESSION: id,
            CODING_LOCAL_PORT: inner.toString(),
          },
        },
        (_, out, err) => {
          resolve({ out, err })
        }
      )
      child.stdin?.end(input)
    })
  const { out } = await run(["start", "--title", "A part"], "Build the part.")
  expect(JSON.parse(out)).toMatchObject({
    parent: id,
    title: "A part",
    repository: "macanderson/stella",
    model: ASKED.model,
    effort: "high",
  })
  await settled()
  expect(turns[1]?.asked.prompt).toMatch(/Build the part\.$/)
  expect((await run(["start"])).err).toMatch(/Give it a title/)
  expect((await run(["read", "nosuch"])).err).toMatch(/There is no session/)
  expect((await run(["--help"])).out).toMatch(/^coding-session:/)
})
