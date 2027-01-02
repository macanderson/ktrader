/** Messages wait, go out by themselves or interrupt, and none is sent or carried out twice. */
import { readBotControl, readOwnTrades } from "@ktrader/db"
import { beforeEach, expect, it, vi } from "vitest"

import { AgentProblem } from "../../lib/agent/client"
import type { Link } from "../../lib/agent/link"
import type { QueueStep } from "../../lib/agent/queue"
import { isAnswering } from "../../lib/agent/thread"
import {
  agentWorld,
  gate,
  KEY,
  LOOK,
  NOTE,
  REAL,
  START,
  words,
} from "../testing/agent"
import { OWNER, type TestTools } from "../testing/tools"

import { chatsOf } from "./chats"
import { MOST_QUEUED, RESUME_WITHIN_MS } from "./queue"
import { LEASE_MS, runAnswer } from "./run"
import { sessionBookOf } from "./session-book"

vi.setConfig({ testTimeout: 30_000 })
const world = agentWorld()
const { server, chats, begin, saved, api, page } = world
let tools: TestTools
beforeEach(async () => {
  tools = await world.fresh()
})

/** It waits for the event. The limit is long, because a busy machine takes its time. */
const soon = (check: () => unknown): Promise<unknown> =>
  vi.waitFor(check, { timeout: 15_000 })
const wait = (id: string, message: string = id) =>
  begin(id, message, "talk", "queued")
const arrange = (step: QueueStep) => chats().arrange("talk", step, tools.now())
const turns = async (): Promise<string[]> =>
  (await chats().loadChat("talk"))?.turns.map(({ message }) => message) ?? []
const queue = async (): Promise<string[]> =>
  (await chats().loadChat("talk"))?.queue?.items.map(({ text }) => text) ?? []
const held = async () => (await chats().loadChat("talk"))?.queue?.held
const notes = async (): Promise<number> =>
  (await readOwnTrades(tools.store, REAL))?.length ?? 0
const shown = (link: Link): string[] =>
  link.get().thread.queue?.items.map(({ text }) => text) ?? []
/** Ends an answer as its server saves it, and that server dies right after. */
async function endedAlone(state: "done" | "failed" = "done"): Promise<void> {
  const { etag } = await chats().loadAnswer(KEY)
  await chats().replaceAnswer(
    KEY,
    { ...chats().emptyAnswer(tools.now()), runs: 1, state },
    etag
  )
}
/** Every call that a provider is told of has its result right behind it, or it refuses the request. */
function expectWhole(messages: Record<string, unknown>[]): void {
  for (const [at, { tool_calls: calls }] of messages.entries())
    for (const [index, { id }] of ((calls ?? []) as { id: string }[]).entries())
      expect(messages[at + 1 + index]).toMatchObject({
        ...{ role: "tool", tool_call_id: id },
      })
}

it("sends what waits by itself and in order, with every page closed", async () => {
  await begin("one", "One")
  await wait("two", "Two")
  await wait("three", "Three")
  expect(await turns()).toEqual(["One"])
  const { runner, asked } = server([
    { say: { text: "1." } },
    { say: { text: "2." } },
    { say: { text: "3." } },
  ])
  await runAnswer(KEY, runner)
  expect(await turns()).toEqual(["One", "Two", "Three"])
  expect(await queue()).toEqual([])
  expect(asked).toHaveLength(3)
  expect(JSON.stringify(asked[2]?.messages)).toContain("2.")
  expect(await chats().listRunning()).toEqual([])
})

it("begins the next message once, with many tabs and servers at the same time", async () => {
  await begin()
  await wait("two")
  await wait("three")
  await endedAlone()
  const late = gate()
  const servers = [1, 2, 3].map(() =>
    server([
      { say: { text: "Two." }, after: late.opened },
      { say: NOTE },
      { say: { text: "Noted." } },
    ])
  )
  const all = servers.flatMap(({ runner }) => [
    runAnswer(KEY, runner),
    runAnswer(KEY, runner),
  ])
  await Promise.all([1, 2, 3].map(() => chats().settle("talk", tools.now())))
  await soon(async () =>
    expect((await chats().loadAnswer({ chat: "talk", turn: "two" })).value)
      // Somebody works on it.
      .toMatchObject({ runs: 1, run: expect.any(String) as string })
  )
  expect(await turns()).toEqual(["Hello", "two"])
  expect(await queue()).toEqual(["three"])
  late.open()
  await Promise.all(all)
  expect(await turns()).toEqual(["Hello", "two", "three"])
  for (const turn of ["two", "three"])
    expect(await saved({ chat: "talk", turn })).toMatchObject({
      ...{ state: "done", runs: 1 },
    })
  // The change of the third one was made once.
  expect(await notes()).toBe(1)
})

it("takes a message once, however often it arrives, also after it went out or was removed", async () => {
  await begin()
  const sent = await Promise.all([wait("two"), wait("two"), wait("two")])
  expect(sent.map((one) => one.ok && one.isNew).sort()).toEqual([
    ...[false, false, true],
  ])
  await wait("three")
  await arrange({ kind: "remove", id: "three" })
  expect(await wait("three")).toMatchObject({ state: "removed", isNew: false })
  // The page gave up on this one before it arrived.
  await arrange({ kind: "remove", id: "four" })
  expect(await wait("four")).toMatchObject({ state: "removed" })
  expect(await queue()).toEqual(["two"])
  const { runner } = server([{ say: { text: "1" } }, { say: { text: "2" } }])
  await runAnswer(KEY, runner)
  expect(await wait("two")).toMatchObject({ state: "begun", isNew: false })
  expect(await turns()).toEqual(["Hello", "two"])
})

it("sends a message again by itself when the reply was lost, and it waits once", async () => {
  const late = gate()
  const { runner } = server([
    { say: { text: "One." }, after: late.opened },
    { say: NOTE },
    { say: { text: "Noted." } },
  ])
  const web = api(runner)
  let lost = 0
  const { link } = page(async (path, init) => {
    const answer = await web.ask(path, init)
    if (path.endsWith("/message") && lost++ % 2 === 0)
      throw new AgentProblem("No network.")
    return answer
  })
  await link.send("First")
  await soon(() => expect(link.get().thread.running).toBeDefined())
  await link.send("Note it")
  expect(shown(link)).toEqual(["Note it"])
  expect(link.get().thread.outbox).toBeUndefined()
  late.open()
  await soon(() => expect(words(link)).toBe("First|One.|Note it|Noted."))
  expect(await notes()).toBe(1)
})

it("edits, removes and moves what waits, and every tab and a later visit show it", async () => {
  const late = gate()
  const { runner } = server([
    { say: { text: "Done." }, after: late.opened },
    { say: { text: "B." } },
    { say: { text: "A." } },
  ])
  const web = api(runner)
  const one = page(web.ask)
  await one.link.send("Go")
  for (const text of ["A", "B", "C"]) await one.link.send(text)
  const two = page(web.ask)
  for (const { link } of [one, two])
    await soon(() => expect(shown(link)).toEqual(["A", "B", "C"]))
  const [a, b, c] = (one.link.get().thread.queue?.items ?? []).map(
    ({ id }) => id
  )
  if (!a || !b || !c) throw new Error("Something is missing.")
  await two.link.arrange({ kind: "move", id: b, before: a })
  await two.link.arrange({ kind: "move", id: b, before: a })
  await two.link.arrange({ kind: "remove", id: c })
  expect(await two.link.arrange({ kind: "edit", id: a })).toBe(true)
  await two.link.arrange({ kind: "save", id: a, message: "A, better " })
  await soon(() => expect(shown(one.link)).toEqual(["B", "A, better"]))

  // The browser is closed, and another one opens the conversation.
  one.link.close()
  two.link.close()
  web.cut()
  web.back()
  const three = page(web.ask)
  await soon(() => expect(shown(three.link)).toEqual(["B", "A, better"]))
  late.open()
  await soon(() => expect(words(three.link)).toBe("Go|Done.|B|B.|A, better|A."))
  expect(shown(three.link)).toEqual([])
})

it("does not send a message in the middle of its edit, and then sends the new text", async () => {
  await begin()
  await wait("two", "Buy")
  await wait("three", "And then")
  expect(await arrange({ kind: "edit", id: "two" })).toMatchObject({ ok: true })
  const { runner } = server([
    { say: { text: "1." } },
    { say: { text: "2." } },
    { say: { text: "3." } },
  ])
  await runAnswer(KEY, runner)
  expect(await turns()).toEqual(["Hello"])
  const done = await arrange({ kind: "save", id: "two", message: "Do not buy" })
  expect(done).toMatchObject({ ok: true, work: { turn: "two" } })
  if (done.ok && done.work) await runAnswer(done.work, runner)
  expect(await turns()).toEqual(["Hello", "Do not buy", "And then"])
  // Too late for both.
  for (const step of [
    { kind: "edit", id: "two" },
    { kind: "save", id: "two", message: "Changed" },
    { kind: "remove", id: "two" },
  ] as const)
    expect(await arrange(step)).toEqual({ ok: false, why: "sent" })
  expect(await turns()).toEqual(["Hello", "Do not buy", "And then"])
})

it("interrupts with one that waits: what was written and done stays, and the agent knows it", async () => {
  const { runner, asked, calls } = server([
    { say: { ...NOTE, text: "I note it." } },
    { say: { text: "Never." }, after: gate().opened },
    { say: { text: "I stopped there." } },
    { say: { text: "Later." } },
  ])
  const web = api(runner)
  const { link, items } = page(web.ask)
  await link.send("Note it")
  await soon(() => expect(JSON.stringify(items())).toContain('"state":"done"'))
  await soon(() => expect(calls()).toBe(2))
  await link.send("Later on")
  await link.send("Leave it")
  const id = link.get().thread.queue?.items[1]?.id ?? ""
  // Two clicks.
  await Promise.all([
    link.arrange({ kind: "now", id }),
    link.arrange({ kind: "now", id }),
  ])
  await soon(() =>
    expect(words(link)).toBe(
      "Note it|I note it.|Leave it|I stopped there.|Later on|Later."
    )
  )
  expect(await notes()).toBe(1)
  // The one that was stopped is not among them.
  expect(asked).toHaveLength(3)
  for (const { messages } of asked) expectWhole(messages)
  const told = JSON.stringify(asked[1]?.messages)
  expect(told).toContain("I note it.")
  expect(told).toContain("The owner stopped your answer here")
  expect(told).toContain("own_price_save")
  const [first] = (await chats().loadChat(link.get().thread.id))?.turns ?? []
  const answer = await saved({
    chat: link.get().thread.id,
    turn: first?.id ?? "",
  })
  expect(answer.state).toBe("stopped")
  expect(answer.calls.map(({ state }) => state)).toEqual(["done"])
})

it("interrupts straight from the input, and a second time sends nothing", async () => {
  const { runner, calls } = server([
    { say: { text: "Never." }, after: gate().opened },
    { say: { text: "Yes?" } },
  ])
  await begin()
  const work = runAnswer(KEY, runner)
  await soon(() => expect(calls()).toBe(1))
  await wait("two")
  await arrange({ kind: "edit", id: "two" })
  const now = () => begin("now", "Stop that", "talk", "now")
  await Promise.all([now(), now()])
  await work
  expect(await turns()).toEqual(["Hello", "Stop that"])
  // Once it is out, the same click stops nothing more.
  await now()
  await arrange({ kind: "now", id: "now" })
  expect(await saved({ chat: "talk", turn: "now" })).toMatchObject({
    ...{ state: "done", stop: false },
  })
})

it("lets a change that began come to its end and saves it before the next message begins", async () => {
  await begin()
  const { store } = tools
  const swap = store.compareAndSwap.bind(store)
  const middle = gate()
  const reached = gate()
  let writes = 0
  // The change is asked for, taken, made, and then this third write says what came of it.
  const slow = vi
    .spyOn(store, "compareAndSwap")
    .mockImplementation(async (name, body, expected) => {
      if (name.includes("approvals") && ++writes === 3) {
        reached.open()
        await middle.opened
      }
      return swap(name, body, expected)
    })
  const { runner, asked } = server([
    { say: NOTE },
    { say: { text: "I know of it." } },
  ])
  const work = runAnswer(KEY, runner)
  await reached.opened
  await begin("two", "Something else", "talk", "now")
  await soon(async () => expect((await saved()).stop).toBe(true))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(await turns()).toEqual(["Hello"])
  expect((await saved()).state).toBe("running")
  middle.open()
  await work
  slow.mockRestore()
  const answer = await saved()
  expect(answer).toMatchObject({
    state: "stopped",
    mustLook: false,
    calls: [{ name: "own_price_save", state: "done" }],
  })
  const states = answer.events.flatMap((event) =>
    event.type === "tool" ? [event.state] : []
  )
  expect(states).toEqual(["started", "done"])
  expect(await notes()).toBe(1)
  expect(await turns()).toEqual(["Hello", "Something else"])
  expect(asked).toHaveLength(2)
  for (const { messages } of asked) expectWhole(messages)
  expect(JSON.stringify(asked[1]?.messages)).toContain(
    "what is done stays done"
  )
})

it("stops without sending anything, and what waits goes out only when the owner wants it", async () => {
  const { runner, calls } = server([
    { say: { text: "Never." }, after: gate().opened },
    { say: { text: "New." } },
    { say: { text: "A." } },
    { say: { text: "B." } },
  ])
  const web = api(runner)
  const { link } = page(web.ask)
  await link.send("Go")
  await soon(() => expect(link.get().thread.running).toBeDefined())
  await soon(() => expect(calls()).toBe(1))
  await link.send("A")
  await link.send("B")
  await link.stop()
  await soon(() => expect(isAnswering(link.get().thread)).toBe(false))
  await soon(() =>
    expect(link.get().thread.queue).toMatchObject({ held: "stop" })
  )
  expect(words(link)).toBe("Go")
  expect(shown(link)).toEqual(["A", "B"])
  // A new message is not one of them.
  await link.send("New one")
  await soon(() => expect(words(link)).toBe("Go|New one|New."))
  await soon(() => expect(isAnswering(link.get().thread)).toBe(false))
  expect(shown(link)).toEqual(["A", "B"])
  await link.arrange({ kind: "resume" })
  await soon(() => expect(words(link)).toBe("Go|New one|New.|A|A.|B|B."))
})

it("holds also one that was about to interrupt, and one that arrives after Stop", async () => {
  await begin()
  await begin("two", "Two", "talk", "now")
  expect(await chats().askToStop(KEY, tools.now())).toBe(true)
  await wait("three", "Three")
  // Written after Stop was pressed, which the page says by leaving `when` out.
  await begin("four", "Four")
  const { runner } = server([{ say: { text: "Yes." } }])
  await runAnswer(KEY, runner)
  expect(await saved()).toMatchObject({ state: "stopped" })
  expect(await turns()).toEqual(["Hello", "Four"])
  expect(await queue()).toEqual(["Two", "Three"])
  expect(await held()).toBe("stop")
  // "Send now" sends that one, and the other one goes on waiting.
  const done = await arrange({ kind: "now", id: "three" })
  if (done.ok && done.work) await runAnswer(done.work, runner)
  expect(await turns()).toEqual(["Hello", "Four", "Three"])
  expect(await queue()).toEqual(["Two"])
})

it("holds what waits when the answer before failed", async () => {
  await begin()
  await wait("two")
  await endedAlone("failed")
  const { runner, asked } = server([{ say: { text: "2." } }])
  await runAnswer(KEY, runner)
  expect(await held()).toBe("failed")
  expect(asked).toHaveLength(0)
  const done = await arrange({ kind: "resume" })
  if (done.ok && done.work) await runAnswer(done.work, runner)
  expect(await turns()).toEqual(["Hello", "two"])
})

it("holds what waits while the agent asks something, and goes on with it after the reply", async () => {
  await begin()
  await wait("two")
  const { runner, asked } = server([
    {
      say: {
        calls: [{ name: "ask_owner", input: { question: "Which bot?" } }],
      },
    },
    { say: { text: "Which bot?" } },
    { say: { text: "That one." } },
    { say: { text: "2." } },
  ])
  await runAnswer(KEY, runner)
  expect(await held()).toBe("asked")
  expect(await turns()).toEqual(["Hello"])
  const count = asked.length
  const reply = await begin("reply", "The paper bot")
  expect(reply).toMatchObject({ state: "begun", queue: { held: null } })
  if (reply.ok && reply.work) await runAnswer(reply.work, runner)
  expect(await turns()).toEqual(["Hello", "The paper bot", "two"])
  expect(asked).toHaveLength(count + 2)
})

it("holds also what arrives just after a question or a failure, as it was written before that", async () => {
  await begin()
  const { runner, asked } = server([
    {
      say: {
        calls: [{ name: "ask_owner", input: { question: "Stop it?" } }],
      },
    },
    { say: { text: "Stop it?" } },
  ])
  await runAnswer(KEY, runner)
  const count = asked.length
  expect(await wait("two", "Yes")).toMatchObject({
    ...{ state: "queued", work: null, queue: { held: "asked" } },
  })
  expect(await turns()).toEqual(["Hello"])
  expect(asked).toHaveLength(count)
  // Sent all the same, it is the reply, and nothing is asked any more.
  await wait("three", "Later")
  expect(await arrange({ kind: "now", id: "two" })).toMatchObject({
    ...{ work: { turn: "two" }, queue: { held: null } },
  })

  tools = await world.fresh()
  await begin()
  await endedAlone("failed")
  expect(await wait("two")).toMatchObject({
    ...{ state: "queued", queue: { held: "failed" } },
  })
})

it("does not hold a new queue for what held the one before", async () => {
  await begin()
  await wait("two")
  await chats().askToStop(KEY, tools.now())
  const late = gate()
  const { runner } = server([
    { say: { text: "2." }, after: late.opened },
    { say: { text: "3." } },
  ])
  await runAnswer(KEY, runner)
  expect(await held()).toBe("stop")
  const done = await arrange({ kind: "now", id: "two" })
  if (!done.ok || !done.work) throw new Error("It did not begin.")
  const work = runAnswer(done.work, runner)
  expect(await wait("three")).toMatchObject({ queue: { held: null } })
  late.open()
  await work
  expect(await turns()).toEqual(["Hello", "two", "three"])
})

it("interrupts the answer that ran at that time and no later one, also when the click arrives again", async () => {
  await begin()
  await wait("three")
  const two = () => begin("two", "two", "talk", "now")
  const four = () => begin("four", "four", "talk", "now")
  await two()
  await four()
  await arrange({ kind: "now", id: "three" })
  await endedAlone()
  // One more that interrupts comes behind those that came before it.
  await begin("five", "five", "talk", "now")
  expect(await turns()).toEqual(["Hello", "two"])
  expect(await queue()).toEqual(["four", "three", "five"])
  // The replies were lost, or somebody clicked twice.
  await four()
  await arrange({ kind: "now", id: "three" })
  const stop = async () =>
    (await chats().loadAnswer({ chat: "talk", turn: "two" })).value?.stop
  expect((await stop()) ?? false).toBe(false)
  await begin("six", "six", "talk", "now")
  expect(await stop()).toBe(true)
})

it("tells the next message of every call of an answer that was stopped, however many there were", async () => {
  await begin()
  await wait("two")
  const { etag } = await chats().loadAnswer(KEY)
  const call = (at: number, isChange = false) => ({
    ...{ id: `1-${at}`, name: isChange ? "own_price_save" : "bot_status" },
    ...{ input: { bot: "real", note: "n".repeat(900) }, isChange, run: 1 },
    ...{ state: "done" as const, result: "r".repeat(8_000) },
  })
  await chats().replaceAnswer(
    KEY,
    {
      ...chats().emptyAnswer(tools.now()),
      ...{ runs: 1, state: "stopped" },
      calls: [
        ...Array.from({ length: 40 }, (_, at) => call(at)),
        call(40, true),
      ],
    },
    etag
  )
  const { runner, asked } = server([{ say: { text: "2." } }])
  await runAnswer(KEY, runner)
  const told = JSON.stringify(asked[0]?.messages)
  expect(told.match(/- bot_status .*?: done\./g)?.[0]).toBeDefined()
  expect(told.split("- bot_status ")).toHaveLength(41)
  expect(told).toMatch(/- own_price_save [^-]*: done\./)
})

it("shows a conversation as working until its queue is empty, and then as done", async () => {
  const late = gate()
  const entry = async () =>
    (await sessionBookOf(tools.store, OWNER).load()).chats.talk
  await begin()
  await wait("two")
  expect(await entry()).toMatchObject({ status: "working", turn: "one" })
  const { runner } = server([
    { say: { text: "1." } },
    { say: { text: "2." }, after: late.opened },
  ])
  const work = runAnswer(KEY, runner)
  await soon(async () =>
    expect(await entry()).toMatchObject({ status: "working", turn: "two" })
  )
  late.open()
  await work
  expect(await entry()).toMatchObject({ status: "done", turn: "two" })
  expect(await chats().listRunning()).toEqual([])
})

it("begins nothing in a conversation that was deleted", async () => {
  await begin()
  await wait("two")
  const late = gate()
  const { runner, asked } = server([
    { say: { text: "1." }, after: late.opened },
    { say: { text: "2." } },
  ])
  const work = runAnswer(KEY, runner)
  await soon(async () => expect((await saved()).runs).toBe(1))
  await chats().remove("talk")
  late.open()
  await work
  expect(await arrange({ kind: "resume" })).toEqual({ ok: false, why: "gone" })
  expect(await chats().loadChat("talk")).toBeNull()
  expect(await chats().listRunning()).toEqual([])
  expect(asked.length).toBeLessThanOrEqual(1)
})

it("keeps the queue with its conversation when the page shows another one", async () => {
  await begin()
  await wait("two")
  await begin("other", "Another one", "elsewhere")
  const { runner } = server([])
  // Nobody answers here, so both wait as they are.
  const { link } = page(
    (path, init) =>
      api({ ...runner, connect: () => new Promise(() => undefined) }).ask(
        path,
        init
      ),
    { id: "talk", items: [] }
  )
  link.wakeUp()
  const first = { id: "talk", items: [], place: { turn: 0, parts: 1 } }
  link.enter(first)
  await soon(() => expect(shown(link)).toEqual(["two"]))
  // More of the same conversation, which the list loads, takes nothing away.
  link.enter(first)
  expect(shown(link)).toEqual(["two"])
  await link.arrange({ kind: "edit", id: "two" })
  link.enter({ id: "elsewhere", items: [], place: { turn: 0, parts: 1 } })
  expect(shown(link)).toEqual([])
  // The editor closes after that, and still means the message that it had.
  expect(await link.arrange({ kind: "keep", id: "two" }, "talk")).toBe(true)
  const { queue: kept } = (await chats().loadChat("talk")) ?? {}
  expect(kept?.items).toMatchObject([{ id: "two", isOpen: false }])
  expect(link.get()).toMatchObject({
    thread: { id: "elsewhere" },
    queueProblem: null,
  })
  link.close()
})

it("begins the next message when the server died right after the answer", async () => {
  await begin()
  await wait("two")
  await endedAlone()
  // The timer of the next server finds the answer before.
  expect(await chats().listRunning()).toEqual([KEY])
  await runAnswer(KEY, server([{ say: { text: "2." } }]).runner)
  expect(await turns()).toEqual(["Hello", "two"])
  expect(await chats().listRunning()).toEqual([])
})

it("leaves a message for the timer also when a server died right after it left the queue", async () => {
  await begin()
  await wait("two")
  await endedAlone()
  const broken = vi
    .spyOn(tools.store, "write")
    .mockRejectedValueOnce(new Error("This server is gone."))
  await expect(chats().settle("talk", tools.now())).rejects.toThrow("gone")
  broken.mockRestore()
  expect(await turns()).toEqual(["Hello", "two"])
  // The next server finds the answer before, and has to stop as well before it is done with this one.
  await chats().settle("talk", tools.now())
  await chats().over(KEY, await saved())
  expect(await chats().listRunning()).toEqual([{ chat: "talk", turn: "two" }])
})

it("does not send what waited while ktrader was away for long, nor what was to interrupt", async () => {
  for (const when of ["queued", "now"] as const) {
    tools = await world.fresh()
    await begin()
    await begin("two", "Buy", "talk", when)
    const { value, etag } = await chats().loadAnswer(KEY)
    await chats().replaceAnswer(
      KEY,
      {
        ...(value ?? chats().emptyAnswer(tools.now())),
        ...{ run: "dead", runs: 1, aliveTs: tools.now() },
        state: when === "now" ? "running" : "done",
      },
      etag
    )
    tools.clock.now += RESUME_WITHIN_MS + LEASE_MS
    const { runner, asked } = server([{ say: { text: "No." } }])
    await runAnswer(KEY, runner)
    expect(asked).toHaveLength(0)
    expect(await held()).toBe("late")
    expect(await queue()).toEqual(["Buy"])
  }
})

it("refuses a change after an interruption until the agent has looked, when one broke off before", async () => {
  await begin()
  await begin("two", "Start it", "talk", "queued")
  const { etag } = await chats().loadAnswer(KEY)
  await chats().replaceAnswer(
    KEY,
    {
      ...chats().emptyAnswer(tools.now()),
      ...{ runs: 1, state: "stopped", mustLook: true },
    },
    etag
  )
  const { runner, asked } = server([
    { say: START },
    { say: LOOK },
    { say: { text: "It is off." } },
  ])
  await runAnswer(KEY, runner)
  expect(JSON.stringify(asked[1]?.messages)).toContain("Not done.")
  expect((await readBotControl(tools.store, REAL)).control.enabled).toBe(false)
})

it("takes no more than it can keep", async () => {
  await begin()
  for (let at = 0; at < MOST_QUEUED; at++) await wait(`m${at}`)
  expect(await wait("more")).toEqual({ ok: false, why: "full" })
  expect(await wait("m0")).toMatchObject({ ok: true, isNew: false })
})

it("gives nobody else the queue: not to read, to add, to move, to interrupt or to stop", async () => {
  await begin()
  await wait("two")
  const stranger = chatsOf(tools.store, {
    ...{ accountId: "other", userId: "user-of-other", role: "member" },
  })
  expect(await stranger.loadChat("talk")).toBeNull()
  for (const step of [
    { kind: "resume" },
    { kind: "now", id: "two" },
    { kind: "edit", id: "two" },
    { kind: "move", id: "two", before: null },
    { kind: "remove", id: "two" },
  ] as const)
    expect(await stranger.arrange("talk", step, 0)).toMatchObject({ ok: false })
  expect(await stranger.askToStop(KEY, 0)).toBe(false)
  // The same id is then a conversation of their own.
  await stranger.begin(
    {
      ...{ id: "x", conversation: "talk", message: "Hi", history: [] },
      when: "now",
    },
    0
  )
  expect(await turns()).toEqual(["Hello"])
  expect(await queue()).toEqual(["two"])
  expect((await chats().loadAnswer(KEY)).value?.stop ?? false).toBe(false)
})
