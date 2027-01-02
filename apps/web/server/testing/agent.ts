/**
 * The agent's own server and its pages, for tests: a real `runAnswer`, a stand-in for Stella and the
 * model, and pages that follow with the real `openLink`. Call `agentWorld()` once at the top of a
 * test file, and `fresh()` before each test.
 */
import { askModel } from "@ktrader/agent/ask"
import { connectStella } from "@ktrader/agent/stella"
import { type FakeEngine, fakeEngine } from "@ktrader/agent/testing/engine"
import { fakeOpenAi, type Said } from "@ktrader/agent/testing/openai"
import { AT_OPENROUTER } from "@ktrader/agent/testing/provider"
import { writeBotStatus } from "@ktrader/db"
import { afterAll, beforeAll, vi } from "vitest"

import { AgentProblem } from "../../lib/agent/client"
import { type MessageAsked, parsePlace } from "../../lib/agent/conversation"
import { type Link, openLink } from "../../lib/agent/link"
import type { QueueAsked } from "../../lib/agent/queue"
import type { Thread } from "../../lib/agent/thread"
import { type Answer, type AnswerKey, chatsOf } from "../agent/chats"
import { followChat } from "../agent/follow"
import { runAnswer, type Runner } from "../agent/run"
import { eventLine } from "../agent/turn"
import { yes } from "../capabilities/handler"

import { withWhy } from "./invoke"
import { botStatus, OWNER, type TestTools, testTools } from "./tools"

export const REAL = { ...OWNER, side: "real" } as const
export const KEY: AnswerKey = { chat: "talk", turn: "one" }

/** Something that a test opens. */
export function gate() {
  let open = (): void => undefined
  const opened = new Promise<void>((resolve) => (open = resolve))
  return { open, opened }
}

/** What the page shows as text, with a line between two entries. */
export const words = (link: Link): string =>
  link
    .get()
    .thread.items.flatMap((item) => ("text" in item ? [item.text] : []))
    .join("|")

/** It changes something. */
export const NOTE = {
  calls: [
    {
      name: "own_price_save",
      input: { ticker: "KXBTC15M-26DEC281430-30", contract: "yes", cents: 40 },
    },
  ],
} satisfies Said
export const LOOK = {
  calls: [{ name: "bot_status", input: { bot: "real" } }],
} satisfies Said
/** It starts the bot with real money. */
export const START = {
  calls: [
    {
      name: "bot_start",
      input: withWhy("bot_start", { bot: "real", minutes: null }),
    },
  ],
} satisfies Said

export function agentWorld() {
  let engine: FakeEngine
  let tools: TestTools
  let stopping = new AbortController()
  beforeAll(async () => {
    engine = await fakeEngine()
    vi.spyOn(console, "log").mockImplementation(() => undefined)
  })
  afterAll(() => engine.close())

  /**
   * A server whose model answers as told, each answer once its gate is open. They are counted: wait
   * for `calls()` before you stop an answer, or the next one gets what that one was to say.
   */
  function server(
    answers: { say: Said; after?: Promise<void> }[],
    over: Partial<Runner> = {}
  ) {
    let say: Said = { text: "" }
    const router = fakeOpenAi(() => say)
    let count = 0
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const one = answers[count++]
      const wait = one?.after
      if (wait)
        await Promise.race([
          wait,
          new Promise((_, reject) =>
            init?.signal?.addEventListener("abort", () =>
              reject(init.signal?.reason as Error)
            )
          ),
        ])
      // One that was stopped while it waited has used its place up.
      say = one?.say ?? { text: "" }
      return router.fetch(input, init)
    }
    const runner: Runner = {
      tools,
      viewer: OWNER,
      stopping: stopping.signal,
      connect: () =>
        Promise.resolve(
          yes({
            stella: connectStella(engine),
            askers: [
              {
                provider: AT_OPENROUTER,
                ask: askModel({ provider: AT_OPENROUTER, key: "key", fetch }),
              },
            ] as const,
            limitUsd: 1,
          })
        ),
      ...over,
    }
    return { runner, asked: router.asked, calls: () => count }
  }

  const chats = () => chatsOf(tools.store, OWNER)
  const begin = (
    id = "one",
    message = "Hello",
    conversation = "talk",
    when?: MessageAsked["when"]
  ) =>
    chats().begin(
      { id, conversation, message, history: [], ...(when && { when }) },
      tools.now()
    )
  const saved = async (key = KEY): Promise<Answer> => {
    const { value } = await chats().loadAnswer(key)
    if (!value) throw new Error("There is no answer.")
    return value
  }

  /** The API of ktrader for a page, with the handlers that the routes use. */
  function api(runner: Runner) {
    const open = new Set<AbortController>()
    const lists: (string | null)[] = []
    let isDown = false
    const ask = async (path: string, init: RequestInit): Promise<Response> => {
      if (isDown) throw new AgentProblem("No network.")
      const url = new URL(path, "https://ktrader.test")
      const body = JSON.parse(
        (init.body as string | undefined) ?? "null"
      ) as never
      if (url.pathname === "/api/agent/message") {
        const begun = await chats().begin(body, tools.now())
        if (!begun.ok) throw new AgentProblem("Full.", 409, "full")
        if (begun.work) void runAnswer(begun.work, runner)
        return Response.json(begun)
      }
      if (url.pathname === "/api/agent/queue") {
        const { conversation, ...step } = body as QueueAsked
        const done = await chats().arrange(conversation, step, tools.now())
        if (!done.ok) throw new AgentProblem("No.", 409, done.why)
        if (done.work) void runAnswer(done.work, runner)
        return Response.json(done)
      }
      if (url.pathname === "/api/agent/stop") {
        const { conversation: chat, turn } = body as {
          conversation: string
          turn: string
        }
        await chats().askToStop({ chat, turn }, tools.now())
        return Response.json({})
      }
      const id =
        url.searchParams.get("conversation") ?? (await chats().latestChat())
      lists.push(url.searchParams.get("after"))
      const chat = id === null ? null : await chats().loadChat(id)
      if (!chat) return new Response(eventLine({ type: "none" }))
      const cut = new AbortController()
      open.add(cut)
      init.signal?.addEventListener("abort", () => cut.abort())
      return new Response(
        followChat({
          chats: chats(),
          chat,
          from: parsePlace(url.searchParams.get("after")),
          signal: cut.signal,
          lifetimeMs: 60_000,
          now: tools.now,
          revive: (key) => void runAnswer(key, runner),
        })
      )
    }
    return {
      ask,
      lists,
      /** The network goes away in the middle. */
      cut(): void {
        isDown = true
        for (const one of open) one.abort()
        open.clear()
      },
      back: (): void => void (isDown = false),
    }
  }

  const links: Link[] = []
  function page(
    ask: ReturnType<typeof api>["ask"],
    thread: Thread = { id: "fresh", items: [], isFresh: true }
  ) {
    const kept = { thread }
    let ids = 0
    const link = openLink({
      ask,
      thread,
      keep: (next) => void (kept.thread = next),
      newId: () => `page-${links.length}-${++ids}`,
      pauseMs: 5,
    })
    link.open()
    links.push(link)
    return { link, kept, items: () => link.get().thread.items }
  }
  return {
    ...{ server, chats, begin, saved, api, page },
    async fresh(): Promise<TestTools> {
      tools = testTools()
      stopping = new AbortController()
      await writeBotStatus(tools.store, REAL, botStatus("live"))
      return tools
    },
    /** The server has to stop, and then another one is there. */
    stopServer: (): void => stopping.abort(),
    startServer: (): void => void (stopping = new AbortController()),
  }
}
