/** Coding sessions, through the one way in, against a stand-in for Stella's server. */
import type {
  CodingAsked,
  CodingServer,
  CodingSession,
} from "@ktrader/agent/sessions"
import { StellaError } from "@ktrader/agent/stella"
import { beforeEach, expect, it, vi } from "vitest"

import { NOW, OWNER, type TestTools, testTools } from "../testing/tools"

import { codingServer } from "./coding-server"
import { type Asker, invoke } from "./invoke"
import { readApprovals } from "./store"

const SESSION: CodingSession = {
  id: "abcd1234",
  title: "Fix the footer",
  repository: "macanderson/ktrader",
  branch: "stella/fix-the-footer-abcd",
  state: "working",
  problem: null,
  model: "anthropic/claude-opus-5-6",
  effort: "medium",
  parent: null,
  createdTs: NOW,
  updatedTs: NOW,
  turns: 1,
  costUsd: 0.25,
  isCostReported: true,
  pull: null,
}

let tools: TestTools
let asker: Asker
let server: { [Name in keyof CodingServer]: ReturnType<typeof vi.fn> }
beforeEach(() => {
  server = {
    list: vi.fn(() => Promise.resolve({ sessions: [SESSION], lacks: [] })),
    // It works on while a change is written down, so its state is never the same twice.
    read: vi.fn(() =>
      Promise.resolve({
        session: { ...SESSION, turns: Math.random(), updatedTs: Math.random() },
        entries: [{ kind: "said", text: "Reading the footer." }],
        next: 7,
      })
    ),
    start: vi.fn((asked: CodingAsked) =>
      Promise.resolve({ ...SESSION, title: asked.title })
    ),
    send: vi.fn(() => Promise.resolve(SESSION)),
    stop: vi.fn(() => Promise.resolve({ ...SESSION, state: "stopped" })),
    remove: vi.fn(() => Promise.resolve({})),
  }
  tools = testTools()
  tools.coding = server as unknown as CodingServer
  asker = { viewer: OWNER, tools, via: "app", conversation: "talk" }
})

const START = { title: "Fix the footer", task: "It overlaps on a phone." }

it("starts one with the model and effort of the agent, and writes it down", async () => {
  expect(await invoke("coding_start", START, asker)).toMatchObject({
    ok: true,
    value: {
      value: {
        done: "Started the session abcd1234 on the branch stella/fix-the-footer-abcd.",
      },
      approval: { state: "done" },
    },
  })
  expect(server.start).toHaveBeenCalledExactlyOnceWith({
    title: "Fix the footer",
    repository: "macanderson/ktrader",
    base: null,
    prompt: "It overlaps on a phone.",
    model: expect.stringMatching(/^anthropic\/claude-opus-/) as string,
    effort: "medium",
  })
  expect(await readApprovals(tools.store, OWNER)).toHaveLength(1)
})

it("starts one with the model it is given", async () => {
  const model = "openrouter/z-ai/glm-5"
  await invoke("coding_start", { ...START, model }, asker)
  expect(server.start).toHaveBeenCalledWith(
    expect.objectContaining({ model, effort: null })
  )
})

it("writes to one and stops one while it works", async () => {
  const id = SESSION.id
  expect(
    await invoke("coding_send", { id, text: "Also the header." }, asker)
  ).toMatchObject({ value: { value: { done: "Sent the message." } } })
  expect(server.send).toHaveBeenCalledExactlyOnceWith(id, "Also the header.")
  expect(await invoke("coding_stop", { id }, asker)).toMatchObject({
    value: { value: { summary: "Stop a coding session." } },
  })
  expect(server.stop).toHaveBeenCalledExactlyOnceWith(id)
})

it("reads them", async () => {
  expect(await invoke("coding_list", {}, asker)).toMatchObject({
    value: {
      value: { sessions: [{ id: "abcd1234", costUsd: 0.25 }], lacks: [] },
    },
  })
  expect(
    await invoke("coding_read", { id: SESSION.id, after: 3 }, asker)
  ).toMatchObject({
    value: { value: { entries: [{ kind: "said" }], next: 7 } },
  })
  expect(server.read).toHaveBeenCalledWith(SESSION.id, 3)
})

it("passes on why the server refused, and never asks the caller to sign in", async () => {
  server.start.mockRejectedValue(new StellaError("There is no key yet.", 409))
  expect(await invoke("coding_start", START, asker)).toMatchObject({
    refusal: { error: "There is no key yet." },
  })
  server.list.mockRejectedValue(new StellaError("The token is wrong.", 401))
  expect(await invoke("coding_list", {}, asker)).toMatchObject({
    status: 502,
    refusal: { error: "The token is wrong." },
  })
})

it("says what is missing without a server, and starts nothing", async () => {
  tools.coding = codingServer({})
  expect(tools.coding).toBeNull()
  for (const [name, input] of [
    ["coding_list", {}],
    ["coding_start", START],
    ["coding_stop", { id: SESSION.id }],
  ] as const)
    expect(await invoke(name, input, asker)).toMatchObject({
      status: 503,
      refusal: { error: expect.stringContaining("STELLA_URL") as string },
    })
  expect(await readApprovals(tools.store, OWNER)).toHaveLength(0)
})
