/**
 * Works an answer out to its end, whoever reads it or nobody. It is tied to no request.
 *
 * ONE WRITER. Whoever works on an answer has its name in `Answer.run` and saves by
 * compare-and-swap, at least every `BEAT_MS`. After `LEASE_MS` without that it counts as dead and
 * the next one takes the answer over. The one before then fails its next save and stops.
 *
 * NO CHANGE TWICE. The agent's tools change bots that trade with real money. A change is made only
 * after "started" was saved for it. Whoever takes the answer over finds that, and writes down that
 * its outcome is unknown. It is never made again by itself: the model is told, and every change is
 * refused until it has read something (`Answer.mustLook`) in a call that began after the change.
 */
import { setTimeout as sleep } from "node:timers/promises"

import { openPurse } from "@ktrader/agent/purse"
import type { CapabilityName } from "@ktrader/capabilities/registry"
import type { Viewer } from "@ktrader/db"

import {
  LONGEST_SAID,
  type Said,
  type TurnSent,
} from "../../lib/agent/conversation"
import { historyOf, receive, type Thread } from "../../lib/agent/thread"
import type { Tools } from "../capabilities/tools"
import type { Answer as Reply } from "../http"
import { logError } from "../log"

import {
  type Answer,
  type AnswerKey,
  type Call,
  type Chat,
  type Chats,
  chatsOf,
  type ChatTurn,
} from "./chats"
import { RESUME_WITHIN_MS } from "./queue"
import { answerMessage, type CallBook, type Came, type Parts } from "./turn"
import { listen, wake } from "./wake"

/** How long words wait to be saved together. Readers get only what is saved. */
const FLUSH_MS = 400
const BEAT_MS = 10_000
export const LEASE_MS = 45_000
/** Without a save for this long it stops by itself, before somebody else can begin. */
const GIVE_UP_MS = 30_000
/** How often it looks whether Stop was pressed on another server. */
const STOP_LOOK_MS = 1_000
/** An answer that kills its server would do so for ever. */
export const MOST_RUNS = 5
/** What an answer still gets when its server has to stop. `docker stop` waits 120 seconds. */
const GRACE_MS = 60_000

/** How much of each result is kept, for whoever goes on with the answer. */
const KEPT_LETTERS = 8_000
/** How many messages back the model is told of. `historyOf` cuts it further. */
const TURNS_BACK = 20

export interface Runner {
  tools: Tools
  viewer: Viewer
  /** The model and Stella for one message, or why there are none. */
  connect(
    picked: Pick<ChatTurn, "model" | "effort">
  ): Promise<Reply<Pick<Parts, "stella" | "askers"> & { limitUsd: number }>>
  /** Aborts when this server has to stop. */
  stopping: AbortSignal
  /** Epoch ms at which the platform cuts this work off. Undefined where nothing does. */
  cutOffTs?: number
  /** Shorter in a test. */
  graceMs?: number
}

const endWith = (
  ok: boolean,
  text: string,
  costUsd: number | null,
  isStopped = false
): TurnSent => ({
  type: "end",
  ok,
  text,
  costUsd,
  models: [],
  ...(isStopped && { isStopped }),
})

/** Nobody works on it: it was not begun, was handed on, or its server is gone. */
export const isFree = (answer: Answer | null, now: number): boolean =>
  answer === null ||
  (answer.state === "running" &&
    (answer.run === null || answer.aliveTs < now - LEASE_MS))

const NOT_MADE =
  "ktrader's server stopped before this was done, so it did not happen."

/** What the run before left open is closed. A change among it has an unknown outcome. */
function closeCalls(answer: Answer): Answer {
  const shown = new Map(
    answer.events.flatMap((event) =>
      event.type === "tool" ? [[event.id, event.state] as const] : []
    )
  )
  const calls = answer.calls.map((call): Call =>
    call.state === "started"
      ? { ...call, state: call.isChange ? "unknown" : "failed" }
      : call
  )
  const states = new Map(calls.map(({ id, state }) => [id, state]))
  const events = [...answer.events]
  for (const event of answer.events)
    if (event.type === "tool" && shown.get(event.id) === "started") {
      // One that was shown and never written down was not made.
      const state = states.get(event.id) ?? "failed"
      // What it was asked stands in its first event.
      const { input: _input, ...step } = event
      events.push({
        ...step,
        state,
        ...(event.isChange &&
          state === "failed" && { output: JSON.stringify(NOT_MADE) }),
      })
      shown.set(event.id, state)
      if (state === "unknown")
        events.push({
          type: "notice",
          text: `ktrader's server stopped in the middle of "${event.title}". It is not known whether it happened, and it is not done again by itself.`,
        })
    }
  return {
    ...answer,
    calls,
    events,
    mustLook:
      answer.mustLook ||
      calls.some(
        ({ state }, at) =>
          state === "unknown" && answer.calls[at]?.state === "started"
      ),
  }
}

/** Takes the answer, or ends one that cannot go on (`over`). Null when somebody else works on it. */
async function claim(
  key: AnswerKey,
  chats: Chats,
  { tools }: Runner
): Promise<
  | {
      chat: Chat
      at: number
      answer: Answer
      etag: string
      run: string
    }
  | { over: Answer }
  | null
> {
  const chat = await chats.loadChat(key.chat)
  const at = chat?.turns.findIndex(({ id }) => id === key.turn) ?? -1
  const asked = chat?.turns[at]
  if (!chat || !asked) return null
  const before = chat.turns[at - 1]
  for (;;) {
    const now = tools.now()
    const { value, etag } = await chats.loadAnswer(key)
    if (value && value.state !== "running") return { over: value }
    if (!isFree(value, now)) return null
    const mustLook =
      value === null || value.runs === 0
        ? before !== undefined &&
          ((await chats.loadAnswer({ chat: key.chat, turn: before.id })).value
            ?.mustLook ??
            false)
        : value.mustLook
    const open = closeCalls({
      ...(value ?? chats.emptyAnswer(asked.askedTs)),
      mustLook,
    })
    const lastTs = value && value.runs > 0 ? value.aliveTs : asked.askedTs
    const over: Pick<Answer, "state" | "events"> | null = open.stop
      ? {
          state: "stopped",
          events: [endWith(false, "Stopped.", open.costUsd, true)],
        }
      : open.runs >= MOST_RUNS || lastTs < now - RESUME_WITHIN_MS
        ? {
            state: "failed",
            events: [
              endWith(
                false,
                "ktrader's server stopped in the middle of this answer, and it could not go on. What it did until then is above.",
                open.costUsd
              ),
            ],
          }
        : null
    const run = tools.newId()
    const next: Answer = over
      ? {
          ...open,
          // It ended when its server did, and what waits behind it can be late for that.
          aliveTs: lastTs,
          state: over.state,
          events: [...open.events, ...over.events],
        }
      : { ...open, run, runs: open.runs + 1, aliveTs: now }
    const saved = await chats.replaceAnswer(key, next, etag)
    if (saved === null) continue
    wake(chats.wakeName(key.chat))
    return over ? { over: next } : { chat, at, answer: next, etag: saved, run }
  }
}

/** What was said before this message, as the model reads it. */
async function historyBefore(
  chat: Chat,
  at: number,
  chats: Chats
): Promise<Said[]> {
  const turns = chat.turns.slice(Math.max(0, at - TURNS_BACK), at)
  const answers = await Promise.all(
    turns.map(({ id }) => chats.loadAnswer({ chat: chat.id, turn: id }))
  )
  let thread: Thread = receive(
    { id: chat.id, items: [] },
    { type: "chat", id: chat.id, before: chat.before }
  )
  for (const [index, { id, message }] of turns.entries()) {
    thread = receive(thread, { type: "asked", id, text: message })
    const answer = answers[index]?.value
    for (const event of answer?.events ?? []) thread = receive(thread, event)
    const broken = answer && brokenOff(answer, index === turns.length - 1)
    if (broken)
      thread = {
        ...thread,
        items: [...thread.items, { kind: "event", text: broken }],
      }
  }
  return historyOf(thread)
}

/**
 * These bring words that others wrote. What a run did goes into the owner's message when the next
 * one goes on, and nobody else may speak there. All are reads, so they can be called again.
 * `run.test.ts` finds one that is missing, by what its description says.
 */
export const FROM_OUTSIDE: ReadonlySet<string> = new Set<CapabilityName>([
  "news_read",
  "arxiv_search",
  "web_search",
  "web_read",
  "coding_list",
  "coding_read",
  "session_list",
  "conversation_read",
  "issues_list",
  "issue_read",
])

/** One call and what came of it, for the model. `most` letters of the result, or none, and `mostAsked` of the input. */
const told = (
  { name, input, state, result }: Call,
  most: number,
  mostAsked = Infinity
): string =>
  `- ${name} ${JSON.stringify(input).slice(0, mostAsked)}: ${
    state === "unknown"
      ? "OUTCOME UNKNOWN. It may or may not have happened."
      : `${state}. ${
          FROM_OUTSIDE.has(name)
            ? "Call it again if you still need what it said."
            : (result ?? "").slice(0, most)
        }`
  }`

/** How much of each result the next message is told after an answer that was stopped. */
const TOLD_LETTERS = 1_500
/** For all of its calls together. `historyOf` cuts at `LONGEST_SAID`, and the last call must not be lost there. */
const TOLD_IN_ALL = LONGEST_SAID - 2_000
/** What a line of `told` has beside the input and the result. */
const LINE_LETTERS = 110

/**
 * What an answer had done when it was stopped or broke off, for the messages after it. Its words
 * stand in the conversation anyhow, and its calls do not. Null for one that came to its end.
 */
function brokenOff({ state, calls }: Answer, isLast: boolean): string | null {
  if (state !== "stopped" && state !== "failed") return null
  const why =
    state === "stopped"
      ? "The owner stopped your answer here, before it was finished."
      : "Your answer broke off here."
  if (calls.length === 0) return why
  const room = Math.max(0, TOLD_IN_ALL / calls.length - LINE_LETTERS)
  const asked = Math.floor(isLast ? room / 3 : room)
  const most = isLast ? Math.min(TOLD_LETTERS, room - asked) : 0
  const list = calls.map((call) => told(call, most, asked))
  return `${why} Until then you had called these, and what is done stays done:\n${list.join("\n")}`
}

/** Tells the model what the run before did. Null for the first run. */
function soFarOf({ runs, calls, events }: Answer): string | null {
  if (runs <= 1) return null
  const words = events
    .flatMap((event) =>
      event.type === "answer"
        ? ["\n"]
        : event.type === "text"
          ? [event.text]
          : event.type === "question"
            ? [`\nYou asked the owner: ${event.text}\n`]
            : []
    )
    .join("")
    .trim()
  const list = calls.map((call) => told(call, KEPT_LETTERS))
  return [
    "The server stopped in the middle of your answer to this message, and you go on with it now. Do not repeat what is done. A change whose outcome is unknown may have happened: read how things stand first, and only then decide whether it is still needed.",
    words && `You had written:\n${words}`,
    list.length > 0 && `You had called:\n${list.join("\n")}`,
  ]
    .filter(Boolean)
    .join("\n\n")
}

/** The words of an agent about why, which are never the same twice. `packages/capabilities/src/why.ts` */
const WHY = new Set(["reason", "expected", "expectedPercentADay", "experiment"])
const sameKey = (name: string, input: unknown): string => {
  const sorted = (value: unknown, isTop = false): unknown =>
    typeof value !== "object" || value === null || Array.isArray(value)
      ? value
      : Object.entries(value)
          .filter(([key]) => !isTop || !WHY.has(key))
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, part]) => [key, sorted(part)])
  return JSON.stringify([name, sorted(input, true)])
}

/** Reads that say nothing of how things stand in ktrader, so they are no look after a change. */
const NO_LOOK: ReadonlySet<string> = new Set<CapabilityName>([
  "market_read",
  "coin_history",
  "signals_now",
  "flow_history",
  "news_read",
  "chart_draw",
  "artifact_list",
  "artifact_read",
  "arxiv_search",
  "web_search",
  "web_read",
  "conversation_read",
  "issues_list",
  "issue_read",
])

const NOT_SAVED =
  "The storage did not answer, so this could not be written down and was not done."

class Lost extends Error {}

/**
 * Works on one answer until it is over, stopped or handed on, and then on those of the messages
 * that waited for it. Does nothing while somebody else does.
 */
export async function runAnswer(key: AnswerKey, runner: Runner): Promise<void> {
  const chats = chatsOf(runner.tools.store, runner.viewer)
  let next: AnswerKey | null = key
  while (next && !runner.stopping.aborted) {
    const one: AnswerKey = next
    const over = await workOn(one, runner, chats)
    if (!over) return
    const following = await chats.settle(one.chat, runner.tools.now())
    // Until here the timer finds this one, and begins the next message when this server dies.
    await chats.over(one, over)
    next = following?.turn === one.turn ? null : following
  }
}

/** The answer, when it is over. */
async function workOn(
  key: AnswerKey,
  runner: Runner,
  chats: Chats
): Promise<Answer | null> {
  const { tools, viewer, stopping } = runner
  const claimed = await claim(key, chats, runner)
  if (!claimed) return null
  if ("over" in claimed) return claimed.over
  const { chat, at, run } = claimed
  const asked = chat.turns[at] as ChatTurn
  let { answer, etag } = claimed

  const stop = new AbortController()
  const lost = new AbortController()
  const handOn = new AbortController()
  const signal = AbortSignal.any([stop.signal, lost.signal, handOn.signal])

  // ---- Saving. `answer` is what it has to say, and `write` brings it to the store.
  /** Events below this number may have been read, so they stay as they are. */
  let sealed = answer.events.length
  let isDirty = false
  let savedTs = tools.now()
  let saving: Promise<void> = Promise.resolve()

  async function write(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      if (lost.signal.aborted) throw new Lost()
      const next = { ...answer, aliveTs: tools.now() }
      sealed = next.events.length
      isDirty = false
      try {
        const saved = await chats.replaceAnswer(key, next, etag)
        if (saved !== null) {
          etag = saved
          savedTs = next.aliveTs
          wake(chats.wakeName(key.chat))
          return
        }
        // Stop was written in between, or this very write arrived and its reply did not.
        const found = await chats.loadAnswer(key)
        if (found.value?.run !== run || found.etag === null) {
          lost.abort()
          throw new Lost()
        }
        etag = found.etag
        if (found.value.stop) hearStop()
      } catch (error) {
        isDirty = true
        if (error instanceof Lost || attempt >= 5) throw error
        await sleep(100 * 2 ** attempt)
      }
    }
  }
  const save = (): Promise<void> => (saving = saving.then(write, write))
  const saveLater = (): void =>
    void save().catch((error: unknown) => {
      if (!(error instanceof Lost))
        logError("saving an answer of the agent", error)
    })

  function hearStop(): void {
    answer = { ...answer, stop: true }
    stop.abort()
  }

  const change = (next: Partial<Answer>): void => {
    answer = { ...answer, ...next }
    isDirty = true
  }

  // ---- What comes of the turn.
  const spentBefore = answer.spentUsd
  const costBefore = answer.costUsd
  const costWith = (costUsd: number | null): number | null =>
    costBefore === null || costUsd === null ? null : costBefore + costUsd
  let isResumed = answer.runs > 1

  function send(sent: TurnSent): void {
    let event = sent
    if (event.type === "tool") event = { ...event, id: idOf(event.id) }
    if (event.type === "answer" && isResumed) {
      // Half a sentence of the run before gives way to the new one.
      event = { type: "answer", again: true }
      isResumed = false
    }
    if (event.type === "end") {
      event = { ...event, costUsd: costWith(event.costUsd) }
      change({ state: event.ok ? "done" : "failed", costUsd: event.costUsd })
    }
    const events = answer.events
    const last = events.at(-1)
    change({
      events:
        (event.type === "text" || event.type === "thinking") &&
        last?.type === event.type &&
        events.length > sealed
          ? events.with(-1, { ...event, text: last.text + event.text })
          : [...events, event],
    })
  }

  /** Stella counts anew in each run, and the events of all of them stand in one list. */
  const idOf = (id: string): string => `${answer.runs}-${id}`

  const setCall = (id: string, next: Partial<Call>): void =>
    change({
      calls: answer.calls.map((call) =>
        call.id === id ? { ...call, ...next } : call
      ),
    })

  /** The reads that began after the last change with an unknown outcome. Only these are a look at it. */
  const looks = new Set<string>()

  const book: CallBook = {
    async begin({ id: request, name, input, isChange }) {
      const id = idOf(request)
      if (isChange) {
        const same = answer.calls.find(
          (call) =>
            call.isChange &&
            call.state === "done" &&
            call.run < answer.runs &&
            sameKey(call.name, call.input) === sameKey(name, input)
        )
        if (same)
          return {
            ok: true,
            text: `This was done already, before the server stopped, and it was not done again. What came of it: ${same.result ?? ""}`,
          }
        if (answer.mustLook)
          return {
            ok: false,
            text: "Not done. An earlier change broke off in the middle, and nobody knows whether that happened. Read how things stand first, such as bot_status or bot_activity. Then change only what is still needed.",
          }
      }
      change({
        calls: [
          ...answer.calls,
          {
            ...{ id, name, input, isChange },
            run: answer.runs,
            state: "started",
            result: null,
          },
        ],
      })
      if (!isChange) {
        if (!NO_LOOK.has(name)) looks.add(id)
        return null
      }
      try {
        await save()
        // After a pause this long somebody else may have taken the answer over.
        if (tools.now() - savedTs > GIVE_UP_MS) throw new Lost()
      } catch {
        setCall(id, { state: "failed", result: NOT_SAVED })
        return { ok: false, text: NOT_SAVED }
      }
      return null
    },
    async end(request, { ok, text, isUnknown }: Came) {
      const id = idOf(request)
      const call = answer.calls.find((one) => one.id === id)
      setCall(id, {
        state: ok ? "done" : isUnknown ? "unknown" : "failed",
        result: text.slice(0, KEPT_LETTERS),
      })
      if (isUnknown) {
        looks.clear()
        change({ mustLook: true })
      } else if (ok && looks.has(id)) change({ mustLook: false })
      if (call?.isChange)
        await save().catch((error: unknown) =>
          logError("saving what came of a change", error)
        )
    },
  }

  // ---- What can end it from outside.
  const beat = setInterval(() => {
    const quietMs = tools.now() - savedTs
    if (quietMs > GIVE_UP_MS) lost.abort()
    else if (isDirty || quietMs > BEAT_MS) saveLater()
  }, FLUSH_MS)
  const done = new AbortController()
  const ear = listen(chats.stopName(key))
  const watchStop = async (): Promise<void> => {
    while (!done.signal.aborted && !signal.aborted) {
      await ear.wait(STOP_LOOK_MS, done.signal)
      if (done.signal.aborted) return
      const found = await chats.loadAnswer(key).catch(() => null)
      if (found?.value?.run === run && found.value.stop) hearStop()
    }
  }
  void watchStop()
  const grace = { timer: undefined as NodeJS.Timeout | undefined }
  const leaveSoon = (): void => {
    grace.timer = setTimeout(() => handOn.abort(), runner.graceMs ?? GRACE_MS)
  }
  stopping.addEventListener("abort", leaveSoon, { once: true })
  if (runner.cutOffTs !== undefined)
    grace.timer = setTimeout(
      () => handOn.abort(),
      Math.max(0, runner.cutOffTs - Date.now() - GRACE_MS)
    )

  try {
    const history = await historyBefore(chat, at, chats)
    const connected = await runner.connect(asked)
    if (!connected.ok) send(endWith(false, connected.refusal.error, 0))
    else {
      const { limitUsd, ...brain } = connected.value
      const purse = openPurse(Math.max(0, limitUsd - spentBefore))
      await answerMessage(
        { conversation: chat.id, message: asked.message, history },
        { viewer, tools },
        {
          ...brain,
          purse,
          book,
          soFar: soFarOf(answer),
          send(event) {
            change({ spentUsd: spentBefore + purse.spentUsd })
            send(event)
          },
          signal,
        }
      )
    }
  } catch (error) {
    logError("working on an answer of the agent", error)
    if (answer.state === "running")
      send(
        endWith(
          false,
          "The storage did not answer. What was done until then is above.",
          0
        )
      )
  } finally {
    done.abort()
    ear.close()
    clearInterval(beat)
    clearTimeout(grace.timer)
    stopping.removeEventListener("abort", leaveSoon)
  }

  if (lost.signal.aborted) return null
  if (answer.state === "running") {
    if (answer.stop) {
      // Every call that is saved has what came of it, also when the answer was cut in between.
      answer = closeCalls(answer)
      send(endWith(false, "Stopped.", 0, true))
      change({ state: "stopped" })
    } else change({ run: null })
  }
  try {
    await save()
    const end = { ...answer, aliveTs: savedTs }
    return end.state === "running" ? null : end
  } catch (error) {
    // The next one finds it as it was last saved, and makes no change again.
    if (!(error instanceof Lost))
      logError("saving the end of an answer of the agent", error)
    return null
  }
}
