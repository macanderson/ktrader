/**
 * The threads of the bot's process. The first one runs all paper bots and reads the list
 * of bots for everybody. Every bot with real money has a thread of its own, so that
 * nothing another bot does can hold up its orders: not a slow look, not an error.
 *
 * A bot that is added to the list gets its thread within seconds. A thread that dies is
 * started again and goes on with the books of its bot at once: it is in the same process,
 * so the one before it is known to be gone (`attempt`). The others notice nothing.
 *
 * Only the first thread hears of a stop from outside. It passes it on, and the process
 * ends when every thread has handed over.
 */
import { withRealMoney } from "@ktrader/core/bots/list"

import type { Env } from "./config"
import { Crew } from "./crew"
import type { CrewNews } from "./crew"
import { jsonLog } from "./log"
import { EXIT, newHolder, runBot } from "./start"
import type { BotClients, ThreadPlace } from "./start"

/** Between the end of a thread that died and the next try. */
export const AGAIN_MS = 5_000
/** How long the threads have to hand over when the first one ends with an error. */
const LEAVE_MS = 20_000

/** What a new thread has to know. Plain data, because it goes from one thread to the other. */
export interface ThreadTask {
  botId: string
  /** Names the process. */
  holder: string
  startedTs: number
  attempt: number
}

/** The way from one thread to all others. */
export interface Wire {
  post: (news: CrewNews) => void
  /** Hears what the others post. */
  onNews: (listener: (news: CrewNews) => void) => void
}

export function crewOn(wire: Wire): Crew {
  const crew = new Crew(wire.post)
  wire.onNews((news) => {
    crew.hear(news)
  })
  return crew
}

/** Where a thread for one bot with real money is. For its `runBot`. */
export function placeOf(task: ThreadTask, wire: Wire): ThreadPlace {
  const crew = crewOn(wire)
  wire.post({ kind: "ask" })
  return {
    crew,
    holder: task.holder,
    startedTs: task.startedTs,
    isFirst: false,
    runs: ({ id }) => id === task.botId,
    attempt: task.attempt,
  }
}

/**
 * Runs the first thread and starts the others. Resolves with the exit code of the process.
 *
 * @param startThread Resolves when the thread is gone, with its exit code.
 */
export async function runThreads(
  env: Env,
  clients: BotClients,
  wire: Wire,
  startThread: (task: ThreadTask) => Promise<number>
): Promise<number> {
  const { clock } = clients
  const log = jsonLog(
    () => clock.now(),
    () => null,
    clients.write
  )
  const crew = crewOn(wire)
  const holder = newHolder(clock.now())
  const startedTs = clock.now()
  const running = new Map<string, Promise<void>>()
  const attempts = new Map<string, number>()
  let isOn = false
  let endsTs = Infinity

  const mayStart = (): boolean =>
    isOn && !crew.isToldToLeave && clock.now() < endsTs
  const run = async (botId: string): Promise<void> => {
    const attempt = (attempts.get(botId) ?? 0) + 1
    attempts.set(botId, attempt)
    // First it is noted that the thread runs: whatever it says at once could ask for it again.
    await Promise.resolve()
    const code = await startThread({ botId, holder, startedTs, attempt })
    if (code !== EXIT.done && mayStart()) {
      log(
        "error",
        `The thread of the bot ${botId} ended by itself. It is started again in ${AGAIN_MS / 1_000} seconds.`,
        { event: "thread_ended" }
      )
      await new Promise<void>((done) => clock.after(AGAIN_MS, done))
    }
    running.delete(botId)
    follow()
  }
  const follow = (): void => {
    if (!mayStart()) return
    for (const { id } of withRealMoney(crew.bots))
      if (!running.has(id)) running.set(id, run(id))
  }
  const stopFollowing = crew.onNews(follow)

  const code = await runBot(env, clients, {
    crew,
    holder,
    startedTs,
    isFirst: true,
    runs: ({ side }) => side === "paper",
    onBegin({ shiftEndsTs, hasRealMoney }) {
      isOn = hasRealMoney
      endsTs = shiftEndsTs ?? Infinity
      follow()
    },
  })
  isOn = false
  stopFollowing()
  const all = Promise.all(running.values())
  if (code === EXIT.done) await all
  else {
    crew.leave()
    await Promise.race([
      all,
      new Promise<void>((done) => clock.after(LEAVE_MS, done)),
    ])
  }
  return code
}
