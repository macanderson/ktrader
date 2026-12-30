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
 * @typedef {import("@ktrader/core/bot").BotSide} BotSide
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
 * @property {string | null} halted Why the bot stood still when the owner was told of it.
 * @property {string | null} pausedDay The day in New York whose loss the owner was told of.
 * @property {number | null} ending The end of the permission that the owner was told of beforehand.
 * @property {number | null} inUse The end of the permission that the bot traded under at the last look.
 *
 * @typedef {object} ServerFacts
 * @property {string} boot Another one after every start of the server.
 * @property {string} place
 * @property {number} restarts How often systemd has started the bot again after an end that nobody asked for.
 *
 * @typedef {object} Memory
 * @property {Partial<Record<BotSide, SideMemory>>} bots
 * @property {ServerFacts | null} server
 * @property {number} restartedTs When the bot was last started again by itself.
 * @property {string | null} ready The version that the owner was told of.
 * @property {string | null} failedMove
 *
 * @typedef {object} SideFacts
 * @property {BotStatus} status
 * @property {Ending | null} before How the run that was seen last ended, when another one is on now. Null when nobody can tell.
 * @property {number | null} startedTs When the owner last pressed Start. Null when nobody can tell.
 *
 * @typedef {object} Facts
 * @property {number} now
 * @property {Partial<Record<BotSide, SideFacts>>} bots
 * @property {ServerFacts | null} server
 * @property {BotRelease | null} release
 */
import { DAY_PAUSE } from "@ktrader/core/bot"

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** @type {readonly BotSide[]} */
export const SIDES = ["real", "paper"]
const NAMES = { real: "The bot with real money", paper: "The paper bot" }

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
  halted: null,
  pausedDay: null,
  ending: null,
  inUse: null,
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

const PAGE = "Open the Bot page to see what it holds."
const START = "It trades again once you start it on the Bot page."

/** @param {string} reason */
const nextAfter = (reason) =>
  KNOWLEDGE_STOPS.includes(reason)
    ? "The bot may put this right and go on by itself. Another message says so when it does. If none comes within ten minutes, look at the Bot page."
    : START

/**
 * @param {BotSide} side
 * @param {SideFacts} facts
 * @param {SideMemory} memory
 * @param {number} now
 * @returns {{ memory: SideMemory, messages: Message[] }}
 */
function newsOfBot(side, { status, before, startedTs }, memory, now) {
  const name = NAMES[side]
  /** @type {Message[]} */
  const messages = []
  /** @type {(id: string, title: string, lines: string[]) => void} */
  const say = (id, title, lines) => {
    messages.push({
      id: `${side}-${id}`.replaceAll(/[^\w.-]/g, "-"),
      subject: `ktrader: ${name.replace("The", "the")} ${title}`,
      text: lines.filter(Boolean).join("\n\n"),
    })
  }
  const { runId, stopReason, state, note, problem, armedUntil } = status
  const isOn = runId !== null && stopReason === null
  const endedByItself =
    runId !== null && stopReason !== null && !OWNER_STOPS.includes(stopReason)
  const next = { ...memory, runId }

  if (isOn && memory.runId !== null && memory.runId !== runId) {
    // The end that the owner was told of is over. Whoever pressed Start knows it already.
    const isOwners = startedTs !== null && startedTs > memory.endedTs
    if (memory.endedRun !== null && !isOwners)
      say(`goes-on-${runId}`, "trades again", [
        `${name} started its next run by itself after the last one had ended. You do not have to do anything.`,
      ])
    // It ended and went on within one minute.
    else if (
      memory.endedRun === null &&
      before &&
      !OWNER_STOPS.includes(before.reason)
    )
      say(`ended-${memory.runId}`, "ended a run and trades again", [
        `The last run of ${name.replace("The", "the")} ended by itself. The bot said: ${before.note}`,
        "Its next run is on already. You do not have to do anything.",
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
    say(
      `ended-${runId}`,
      ranOut ? "may no longer trade" : "has ended its run",
      [
        ranOut
          ? `The permission of ${name.replace("The", "the")} to trade ended on ${moment(armedUntil)}, so its run has ended.`
          : `The run of ${name.replace("The", "the")} ended by itself. The bot said: ${note}`,
        nextAfter(stopReason),
        PAGE,
      ]
    )
    next.endedRun = runId
    next.endedTs = now
    // The bot goes on saying the same words, and they are told now.
    next.halted = note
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
  return { memory: next, messages }
}

/**
 * The messages for what is new since `memory`, and what to remember for the next look.
 * Without a memory it tells what stands still now, and nothing about what is over.
 *
 * @param {Memory} memory
 * @param {Facts} facts
 * @returns {{ memory: Memory, messages: Message[] }}
 */
export function newsFor(memory, { now, bots, server, release }) {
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
        text: 'The process that runs both bots ended without being told to, and the server started it again. The bots go on with the same books. You do not have to do anything.\n\nIf it keeps ending, no other message like this comes until it has run for an hour. "sudo ktrader-bot status" on the server shows its last lines.',
      })
    if (isRestart) next.restartedTs = now
    next.server = server
  }

  for (const side of SIDES) {
    const facts = bots[side]
    if (!facts) continue
    const news = newsOfBot(side, facts, memory.bots[side] ?? NEW_SIDE, now)
    next.bots[side] = news.memory
    messages.push(...news.messages)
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
