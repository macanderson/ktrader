/**
 * What the owner hears about by e-mail, and when. `heartbeat.mjs` asks this once a
 * minute with what the bots say now and with what it remembered from the minute before.
 * docs/bot-on-aws.md lists every message.
 *
 * One message for one event. Each message has an id that names its event, so the server
 * can write it down twice without sending it twice.
 *
 * Nothing here reads a clock or a store, and nothing here changes what a bot does.
 *
 * @typedef {import("@ktrader/core/bot").BotStatus} BotStatus
 * @typedef {import("@ktrader/core/release").BotRelease} BotRelease
 *
 * @typedef {object} Message
 * @property {string} id Names the event. Letters, digits, dots and hyphens only.
 * @property {string} subject
 * @property {string} text
 *
 * @typedef {object} Ending How a run ended that is over.
 * @property {string} reason
 * @property {string} note
 *
 * @typedef {object} SideMemory
 * @property {string | null} runId The newest run that was seen.
 * @property {string | null} endedRun The run whose end the owner was told of, until a run is on again.
 * @property {number} endedTs When the owner was told of it.
 * @property {string | null} late The run whose end the bot has not put right in ten minutes, once the owner was told.
 * @property {number} errorTs When a run last ended over something the bot could not know.
 * @property {boolean} isUnsteady Whether the owner was told that such ends repeat.
 * @property {string | null} halted Why the bot stood still when the owner was told of it.
 * @property {string | null} pausedDay The day in New York whose loss the owner was told of.
 * @property {number | null} ending The end of the permission that the owner was told of beforehand.
 * @property {number | null} inUse The end of the permission that the bot traded under at the last look.
 * @property {boolean} isStranded Whether the owner was told that all the cash is where the bot cannot use it.
 *
 * @typedef {object} ServerFacts
 * @property {string} boot Another one after every start of the server.
 * @property {string} place
 * @property {number} restarts How often systemd has started the bot again after an end that nobody asked for.
 *
 * @typedef {object} HealthAnswer What one health address said.
 * @property {number} status The HTTP status, and 0 when nobody answered.
 * @property {{ ok?: unknown, late?: unknown, problems?: unknown, news?: unknown, recording?: unknown, server?: { ok?: unknown } | null } | null} body
 *
 * @typedef {object} Health The answers of one round. Null for one that was not asked.
 * @property {number} ts
 * @property {HealthAnswer | null} jobs
 * @property {HealthAnswer | null} recorder From the web app, or from the recorder itself when it runs on this server.
 *
 * @typedef {object} Doubt
 * @property {string[]} last What was wrong in the round before.
 * @property {string[]} told What the owner was told of, until all is well.
 *
 * @typedef {object} Memory
 * @property {number} healthTs The round that was looked at last.
 * @property {Doubt} jobs
 * @property {Doubt} recorder
 * @property {string[]} heard Which news of the web app the owner was told of, by id: the newest `HEARD`.
 * @property {boolean} isLearningOld Whether the owner was told that the learning is old or gone.
 * @property {Record<string, SideMemory>} bots By the ids of the bots (`@ktrader/core/bots/list`).
 * @property {ServerFacts | null} server
 * @property {number} restartedTs When the bot was last started again by itself.
 * @property {string | null} ready The version that the owner was told of.
 * @property {string | null} failedMove
 *
 * @typedef {object} SideFacts
 * @property {BotStatus} status
 * @property {Ending | null} before How the run that was seen last ended, when another one is on now. Null when nobody can tell.
 * @property {number | null} startedTs When the owner last pressed Start. Null when nobody can tell.
 * @property {string} [name] What the messages call the bot. Left out for the two in `NAMES`.
 *
 * @typedef {object} Facts
 * @property {number} now
 * @property {Record<string, SideFacts>} bots By their ids.
 * @property {ServerFacts | null} server
 * @property {BotRelease | null} release
 * @property {Health | null} [health]
 * @property {{ problem: string | null } | null} [learning] What is wrong with the learning that the bots trade by. Null when no bot trades or nobody can tell.
 */
import { DAY_PAUSE } from "@ktrader/core/bot"
import { DOLLAR } from "@ktrader/core/units"

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** The bot tries to put an end right again and again. After this long it needs a look. */
const COMEBACK_LATE_MS = 10 * 60_000

/** The two bots that are always there. A bot of the list is called by its own name. @type {Record<string, string>} */
export const NAMES = {
  real: "The bot with real money",
  paper: "The paper bot",
}

/** The owner's own stop, and an end that belongs to a change the owner made. @type {readonly string[]} */
const OWNER_STOPS = ["stopped_by_owner", "shutdown"]
/** Ends over something the bot could not know. It can go on by itself after these. @type {readonly string[]} */
const KNOWLEDGE_STOPS = [
  "position_mismatch",
  "unknown_order",
  "too_many_errors",
]

/** @type {Memory} */
const NOTHING = {
  healthTs: 0,
  jobs: { last: [], told: [] },
  recorder: { last: [], told: [] },
  heard: [],
  isLearningOld: false,
  bots: {},
  server: null,
  restartedTs: 0,
  ready: null,
  failedMove: null,
}
/** @type {SideMemory} */
const NEW_SIDE = {
  runId: null,
  endedRun: null,
  endedTs: 0,
  late: null,
  errorTs: 0,
  isUnsteady: false,
  halted: null,
  pausedDay: null,
  ending: null,
  inUse: null,
  isStranded: false,
}

/** What was remembered, or nothing when it cannot be read. @param {string} text @returns {Memory} */
export function readMemory(text) {
  try {
    const saved = JSON.parse(text)
    if (typeof saved !== "object" || saved === null) return NOTHING
    return { ...NOTHING, ...saved, bots: { ...saved.bots } }
  } catch {
    return NOTHING
  }
}

/** @param {number} ts */
const newYorkDay = (ts) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(ts)

/** @param {number} ts */
const moment = (ts) =>
  `${new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    dateStyle: "medium",
    timeStyle: "short",
  })
    .format(ts)
    .replaceAll("\u202f", " ")} in New York`

const CENT = DOLLAR / 100
/** Kalshi's page on which a person moves cash from one exchange to another. */
const MOVE_CASH = "https://kalshi.com/account/exchange-indexes"
const PAGE = "Open the Bot page to see what it holds."
const START = "It trades again once you start it on the Bot page."

/** @param {string} reason */
const nextAfter = (reason) =>
  KNOWLEDGE_STOPS.includes(reason)
    ? "The bot tries to put this right and goes on by itself. Another message says so when it does, or when it has not managed it after ten minutes."
    : START

const REPEATS =
  "The bot goes on by itself each time, and the reason comes back. The next message comes once a run has gone on for an hour, or when the bot does not get back at all."

/**
 * @param {string} id
 * @param {SideFacts} facts
 * @param {SideMemory} memory
 * @param {number} now
 * @returns {{ memory: SideMemory, messages: Message[] }}
 */
function newsOfBot(id, { status, before, startedTs, ...facts }, memory, now) {
  const name = facts.name ?? NAMES[id] ?? "The bot"
  /** @type {Message[]} */
  const messages = []
  /** @type {(about: string, title: string, lines: string[]) => void} */
  const say = (about, title, lines) => {
    messages.push({
      id: `${id}-${about}`.replaceAll(/[^\w.-]/g, "-"),
      subject: `ktrader: ${name.replace("The", "the")} ${title}`,
      text: lines.filter(Boolean).join("\n\n"),
    })
  }
  const { runId, stopReason, state, note, problem, armedUntil } = status
  const isOn = runId !== null && stopReason === null
  const endedByItself =
    runId !== null && stopReason !== null && !OWNER_STOPS.includes(stopReason)
  const next = { ...memory, runId }
  /**
   * Notes an end over something the bot could not know. True when it was not the first
   * within an hour: then one message stands for all of them.
   *
   * @param {string} run
   * @param {string} reason
   * @param {string} words
   */
  const repeats = (run, reason, words) => {
    if (!KNOWLEDGE_STOPS.includes(reason)) return false
    const isRepeated = now - memory.errorTs < HOUR
    next.errorTs = now
    if (isRepeated && !memory.isUnsteady)
      say(`repeats-${run}`, "keeps ending its runs", [words, REPEATS, PAGE])
    next.isUnsteady = isRepeated || memory.isUnsteady
    return next.isUnsteady
  }

  if (isOn && memory.runId !== null && memory.runId !== runId) {
    // The end that the owner was told of is over. Whoever pressed Start knows it already.
    const isOwners = startedTs !== null && startedTs > memory.endedTs
    if (memory.endedRun !== null && isOwners) {
      next.isUnsteady = false
      next.errorTs = 0
    } else if (memory.endedRun !== null && !memory.isUnsteady)
      say(`goes-on-${runId}`, "trades again", [
        `${name} started its next run by itself after the last one had ended. You do not have to do anything.`,
      ])
    // It ended and went on within one minute.
    else if (
      memory.endedRun === null &&
      before &&
      !OWNER_STOPS.includes(before.reason)
    ) {
      const words = `The last run of ${name.replace("The", "the")} ended by itself. The bot said: ${before.note}`
      if (!repeats(memory.runId, before.reason, words))
        say(`ended-${memory.runId}`, "ended a run and trades again", [
          words,
          "Its next run is on already. You do not have to do anything.",
        ])
    }
  }
  if (isOn && next.isUnsteady && now - next.errorTs >= HOUR) {
    next.isUnsteady = false
    say(`steady-${runId}`, "trades again", [
      `The run of ${name.replace("The", "the")} has gone on for an hour. You do not have to do anything.`,
    ])
  }
  if (isOn) {
    next.endedRun = null
    next.endedTs = 0
  }
  // Another run starts with a clean slate: what was told about the one before is over.
  const wasHalted = isOn && memory.runId !== runId ? null : memory.halted
  next.halted = wasHalted
  if (endedByItself && memory.endedRun !== runId) {
    const ranOut =
      stopReason === "expired" && armedUntil !== null && armedUntil <= now
    const words = ranOut
      ? `The permission of ${name.replace("The", "the")} to trade ended on ${moment(armedUntil)}, so its run has ended.`
      : `The run of ${name.replace("The", "the")} ended by itself. The bot said: ${note}`
    if (!repeats(runId, stopReason, words))
      say(
        `ended-${runId}`,
        ranOut ? "may no longer trade" : "has ended its run",
        [words, nextAfter(stopReason), PAGE]
      )
    next.endedRun = runId
    next.endedTs = now
    // The bot goes on saying the same words, and they are told now.
    next.halted = note
  }

  if (
    endedByItself &&
    state === "starting" &&
    KNOWLEDGE_STOPS.includes(stopReason) &&
    memory.endedRun === runId &&
    memory.late !== runId &&
    now - memory.endedTs >= COMEBACK_LATE_MS
  ) {
    next.late = runId
    say(`late-${runId}`, "has not come back yet", [
      `${name} tries to put the end of its run right and has not managed it for ten minutes. It says: ${note}`,
      "It goes on trying. Another message comes when it trades again.",
      PAGE,
    ])
  }

  const isPaused = state === "halted" && note === DAY_PAUSE
  // A run that ended by itself is halted too. Its end was told above, so only another problem is news.
  const isHalted =
    state === "halted" && !isPaused && (!endedByItself || problem === note)
  if (isPaused && memory.pausedDay !== newYorkDay(now)) {
    next.pausedDay = newYorkDay(now)
    say(`paused-${next.pausedDay}`, "has paused for the day", [
      note,
      "You do not have to do anything. This message comes once a day at most.",
    ])
  }
  if (isHalted && next.halted !== note) {
    next.halted = note
    say(`halted-${now}`, "opens no new trades", [
      `${name} has halted. It says: ${note}`,
      PAGE,
    ])
  }
  if (state === "running" && wasHalted !== null) {
    next.halted = null
    say(`runs-${now}`, "trades again", [
      `${name} had halted and opens new trades again.`,
    ])
  }
  // The owner's stop ends the matter. The next halt is a new one.
  if (state === "off") next.halted = null

  const mayTrade = isOn || state === "starting" || state === "running"
  next.inUse = mayTrade && armedUntil !== null ? armedUntil : null
  if (
    mayTrade &&
    armedUntil !== null &&
    armedUntil > now &&
    armedUntil - now <= DAY &&
    memory.ending !== armedUntil
  ) {
    next.ending = armedUntil
    say(`ends-${armedUntil}`, "may trade for less than a day", [
      `The permission of ${name.replace("The", "the")} to trade ends on ${moment(armedUntil)}. Then its run ends.`,
      "To let it go on, start it again on the Bot page before that. The run that is on then goes on.",
    ])
  }
  // It ran out while no run was on, so no run ended with it.
  if (
    memory.inUse !== null &&
    memory.inUse <= now &&
    memory.inUse === armedUntil &&
    !mayTrade &&
    stopReason !== "expired" &&
    stopReason !== "stopped_by_owner"
  )
    say(`ran-out-${armedUntil}`, "may no longer trade", [
      `The permission of ${name.replace("The", "the")} to trade ended on ${moment(armedUntil)}.`,
      START,
      PAGE,
    ])

  // Kalshi keeps the cash of an account apart for each of its exchanges.
  const elsewhere = status.cashElsewhere ?? 0
  // A newer bot moves it by itself, and says when it does not. An older one never does.
  const isMoving = status.movesCash === true && status.cashStuck === undefined
  next.isStranded =
    isOn &&
    !isMoving &&
    elsewhere >= CENT &&
    (status.worth ?? status.cash) < CENT
  if (next.isStranded && !memory.isStranded)
    say(`stranded-${now}`, "has no money where it trades", [
      `The contracts of ${name.replace("The", "the")} are in a part of your Kalshi account that has no money in it. $${(elsewhere / DOLLAR).toFixed(2)} lies in another part, where the bot cannot use it.`,
      `${status.cashStuck ?? "This version of the bot moves no money."} It buys nothing until the money is there. You can move it yourself: ${MOVE_CASH}. After that the bot goes on by itself.`,
    ])
  return { memory: next, messages }
}

/** @param {unknown} value @returns {string[]} */
const texts = (value) =>
  Array.isArray(value) ? value.filter((one) => typeof one === "string") : []

/**
 * Kalshi's weekly maintenance, and the minutes in which the job of every minute catches
 * up. It is late then every week, and that is normal.
 *
 * @param {number} ts
 */
function inMaintenance(ts) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "numeric",
    minute: "numeric",
    hourCycle: "h23",
  }).formatToParts(ts)
  /** @param {string} type */
  const of = (type) => parts.find((part) => part.type === type)?.value
  const minutes = Number(of("hour")) * 60 + Number(of("minute"))
  return of("weekday") === "Thu" && minutes >= 180 && minutes < 320
}

/**
 * What is wrong by the answer about the jobs, as names that stay the same while it lasts.
 * Empty when all is well, and null when this answer cannot say.
 *
 * @param {HealthAnswer} answer
 * @param {number} ts
 * @returns {{ wrong: string[], says: string[] } | null}
 */
function jobsWrong({ status, body }, ts) {
  if (status === 401 || status === 403)
    return {
      wrong: ["refused"],
      says: [
        "The web app does not accept the secret of the jobs, so nobody can tell how they are doing. JOBS_SECRET in Parameter Store has to be the same as CRON_SECRET in Vercel's settings.",
      ],
    }
  if (typeof body?.ok !== "boolean")
    return {
      wrong: ["away"],
      says: [
        `The web app does not answer as it should${status === 0 ? "" : ` (status ${status.toString()})`}, so nobody can tell how the jobs are doing. The bots do not need it to trade. If it works in your browser, look at WEB_ADDRESS in Parameter Store.`,
      ],
    }
  if (body.ok) return { wrong: [], says: [] }
  const late = texts(body.late)
  if (late.join() === "minute" && inMaintenance(ts)) return null
  return {
    wrong: late.length > 0 ? late : ["other"],
    says: texts(body.problems),
  }
}

/** The same for the recorder. @param {HealthAnswer} answer @returns {{ wrong: string[], says: string[] } | null} */
function recorderWrong({ status, body }) {
  // Asked on this server, no answer means that it is down.
  if (body === null && status === 0)
    return {
      wrong: ["recorder"],
      says: ["The recorder on the server does not answer."],
    }
  if (typeof body?.recording !== "boolean") return null
  // The web app has the word of a recorder on a server in `server`. The shifts on Vercel
  // also name old and small problems, so for them only the recording itself counts.
  const isOk = body.server ? body.server.ok : body.ok
  return body.recording && isOk !== false
    ? { wrong: [], says: [] }
    : { wrong: ["recorder"], says: texts(body.problems) }
}

const HEALTH_NAMES = {
  jobs: {
    bad: "ktrader: a scheduled job of the web app needs a look",
    good: "ktrader: the scheduled jobs are well again",
    more: "The bots go on with what was learned last.",
  },
  recorder: {
    bad: "ktrader: the recorder needs a look",
    good: "ktrader: the recorder is well again",
    more: "The bots do not need it to trade.",
  },
}

/**
 * Tells what was wrong in two rounds in a row. A deployment or a restart ends one round
 * badly and is no news.
 *
 * @param {"jobs" | "recorder"} what
 * @param {{ wrong: string[], says: string[] }} found
 * @param {Doubt} memory
 * @param {number} ts
 * @returns {{ memory: Doubt, messages: Message[] }}
 */
function newsOfHealth(what, { wrong, says }, { last, told }, ts) {
  const { bad, good, more } = HEALTH_NAMES[what]
  if (wrong.length === 0)
    return {
      memory: { last: [], told: [] },
      messages:
        told.length === 0
          ? []
          : [
              {
                id: `${what}-well-${ts}`,
                subject: good,
                text: "What the last message about this named is over. You do not have to do anything.",
              },
            ],
    }
  const fresh = wrong.filter((one) => last.includes(one) && !told.includes(one))
  return {
    memory: { last: wrong, told: [...told, ...fresh] },
    messages:
      fresh.length === 0
        ? []
        : [
            {
              id: `${what}-${ts}`,
              subject: bad,
              text: [
                says.length > 0 ? says.join("\n") : "It does not say why.",
                `${more} "What to do when an alarm goes off" in docs/operations.md has the steps. Another message comes when all is well again.`,
              ].join("\n\n"),
            },
          ],
  }
}

/**
 * More than the web app names at once: the newest of the watch (`NEWS_KEPT` in
 * packages/live/src/watch-state.ts), and of the books one for each day of a week with real money
 * and on paper, and one for the cash of each bot (packages/live/src/jobs/books-news.ts).
 */
const HEARD = 100

/**
 * What the web app has to tell the owner that is no fault of a job, such as a day whose books
 * differ from Kalshi's, or a sign of the watch that an edge may have faded. The web app says what is news and in which words (`OwnerNews` in
 * packages/live/src/owner-news.ts), and each one is sent once by its id. So a second one is
 * told while the first one stands, and one that the web app no longer names is not called over.
 *
 * @param {HealthAnswer} answer
 * @param {readonly string[]} heard
 * @returns {{ heard: string[], messages: Message[] } | null} Null when this answer names no news, also not that there is none.
 */
function newsOfWebApp({ body }, heard) {
  if (!Array.isArray(body?.news)) return null
  /** @type {Message[]} */
  const all = body.news.flatMap((/** @type {unknown} */ one) => {
    const { id, title, text } = /** @type {Record<string, unknown>} */ (
      one ?? {}
    )
    return typeof id === "string" &&
      typeof title === "string" &&
      typeof text === "string"
      ? [
          {
            id: `web-${id}`.replaceAll(/[^\w.-]/g, "-"),
            subject: `ktrader: ${title}`,
            text,
          },
        ]
      : []
  })
  return {
    // An answer that lacks one for once does not bring it a second time.
    heard: [...new Set([...heard, ...all.map(({ id }) => id)])].slice(-HEARD),
    messages: all.filter(({ id }) => !heard.includes(id)),
  }
}

/**
 * The messages for what is new since `memory`, and what to remember for the next look.
 * Without a memory it tells what stands still now, and nothing about what is over.
 *
 * @param {Memory} memory
 * @param {Facts} facts
 * @returns {{ memory: Memory, messages: Message[] }}
 */
export function newsFor(
  memory,
  { now, bots, server, release, health, learning }
) {
  /** @type {Memory} */
  const next = { ...memory, bots: { ...memory.bots } }
  /** @type {Message[]} */
  const messages = []

  if (server) {
    const last = memory.server
    const isNewBoot = last !== null && last.boot !== server.boot
    const isRestart =
      last !== null &&
      last.boot === server.boot &&
      last.place === server.place &&
      server.restarts > last.restarts
    if (isNewBoot)
      messages.push({
        id: `server-${server.boot}`,
        subject: "ktrader: the bot's server has started again",
        text: "The server of the bots has started again, and the bots started with it. They go on with the same books. You do not have to do anything.",
      })
    // One that ends again and again would send a message a minute.
    if (isRestart && now - memory.restartedTs > HOUR)
      messages.push({
        id: `restart-${now}`,
        subject: "ktrader: the bots were started again",
        text: 'The process that runs the bots ended without being told to, and the server started it again. The bots go on with the same books. You do not have to do anything.\n\nIf it keeps ending, no other message like this comes until it has run for an hour. "sudo ktrader-bot status" on the server shows its last lines.',
      })
    if (isRestart) next.restartedTs = now
    next.server = server
  }

  for (const [id, facts] of Object.entries(bots)) {
    const news = newsOfBot(id, facts, { ...NEW_SIDE, ...memory.bots[id] }, now)
    next.bots[id] = news.memory
    messages.push(...news.messages)
  }

  if (health && health.ts !== memory.healthTs) {
    next.healthTs = health.ts
    const found = {
      jobs: health.jobs && jobsWrong(health.jobs, health.ts),
      recorder: health.recorder && recorderWrong(health.recorder),
    }
    for (const what of /** @type {const} */ (["jobs", "recorder"])) {
      const one = found[what]
      if (!one) continue
      const news = newsOfHealth(what, one, memory[what], health.ts)
      next[what] = news.memory
      messages.push(...news.messages)
    }
    const told = health.jobs && newsOfWebApp(health.jobs, memory.heard)
    if (told) {
      next.heard = told.heard
      messages.push(...told.messages)
    }
  }

  if (learning) {
    next.isLearningOld = learning.problem !== null
    if (learning.problem !== null && !memory.isLearningOld)
      messages.push({
        id: `learning-old-${now}`,
        subject: "ktrader: what the bots have learned is old or gone",
        text: `${learning.problem}\n\nAnother message comes when the learning is up to date again.`,
      })
    if (learning.problem === null && memory.isLearningOld)
      messages.push({
        id: `learning-fresh-${now}`,
        subject: "ktrader: the learning is up to date again",
        text: "The bots trade by what was learned from the newest results. You do not have to do anything.",
      })
  }

  if (release) {
    const { ready, move } = release
    if (ready && memory.ready !== ready.commit) {
      next.ready = ready.commit
      const count =
        ready.count === 1 ? "1 change" : `${ready.count.toString()} changes`
      messages.push({
        id: `ready-${ready.commit}`,
        subject: "ktrader: a new version of the bot is ready",
        text: [
          `Version ${ready.commit.slice(0, 7)} is on the server. It has ${count} since the version that trades:`,
          ready.changes.map((change) => `- ${change}`).join("\n"),
          'Both bots trade on with the old one until you press "Move both bots" on the Bot page.',
        ].join("\n\n"),
      })
    }
    if (
      move?.state === "failed" &&
      memory.failedMove !== move.id &&
      now - move.ts <= DAY
    ) {
      next.failedMove = move.id
      messages.push({
        id: `move-${move.id}`.replaceAll(/[^\w.-]/g, "-"),
        subject: "ktrader: the bots were not moved to the other version",
        text: `${move.problem ?? "The version before goes on."}\n\nThe Bot page has the button to try it again.`,
      })
    }
  }
  return { memory: next, messages }
}
