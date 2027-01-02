/**
 * The page's side of the bot: reads its status again every few seconds, looks
 * up the history when there is something new in it, and passes commands on.
 *
 * It only ever asks this app's own server. It has no clock of its own for what
 * the bot said: every reading carries the server's time, and the page counts
 * on from the moment the reading arrived.
 */
import { accountName, knowsOpenEnds } from "@ktrader/core"
import { botsPositions } from "@ktrader/core/bot"
import {
  choiceKey,
  type ContractChoice,
  EVERY_CONTRACT,
  isEveryContract,
} from "@ktrader/kalshi/contract-choice"

import type {
  BotCommand,
  SentCommand,
  BotHistory,
  BotReading,
  CommandAnswer,
  LogCheck,
  OrderHistory,
  OwnPrice,
  OwnTradeList,
  Refusal,
} from "./api"
import { expectsTurn, waitsForResult } from "./reading"
import {
  NEW_ACCOUNT_OPENS,
  positionWords,
  startStrategyName,
  untilWords,
} from "./words"

/** The server's answer, or its no. `offline` when it did not answer at all. */
export type Reply<T> =
  { ok: true; value: T } | { ok: false; refusal: Refusal | "offline" }

export interface HistoryAsk {
  /** Prove the chain of the signal log: from the newest checkpoint on, or `all` of it. */
  check: boolean | "all"
  run: string | null
  before: string | null
  /** The contracts that the history is about. Left out, every contract. */
  choice?: ContractChoice
}

/** The server, as the page reaches it. None of these rejects. */
export interface DeskApi {
  reading(): Promise<Reply<BotReading>>
  history(ask: HistoryAsk): Promise<Reply<BotHistory>>
  command(command: SentCommand): Promise<Reply<CommandAnswer>>
  ownPrice(price: OwnPrice): Promise<Reply<OwnTradeList>>
  deleteRun(runId: string): Promise<Reply<{ runId: string }>>
}

export interface DeskState {
  reading: BotReading
  /** This device's clock when `reading` arrived. Null on the server and until the browser has taken over. */
  heardAt: number | null
  /** Why the newest status could not be read. What is shown may be out of date then. */
  readingProblem: string | null
  /** Null until it has been read for the first time. */
  history: BotHistory | null
  /** Why the history could not be read. */
  historyProblem: string | null
  /** The last chain check. It stays while the history is read again without one. */
  check: LogCheck | null
  busy: {
    /** The signal log is being read and its chain proven. */
    check: boolean
    older: boolean
    run: boolean
  }
}

/** How an action went, in a sentence for the person. */
export interface Sent {
  ok: boolean
  text: string
  /** `Refusal.botNow`: the bot as it stands, when its plan is why nothing was done. */
  botNow?: BotReading
}

export interface Desk {
  get(): DeskState
  subscribe(listener: () => void): () => void
  /** Begins to ask, and asks at once when the page comes back. Returns what ends it. */
  start(): () => void
  /** Narrows the history to some contracts, and reads it again. */
  choose(choice: ContractChoice): void
  /** Shows what the server read for this page when it is newer than what is shown. */
  take(reading: BotReading): void
  send(command: SentCommand): Promise<Sent>
  /** Asks at once when the bot is deciding right now, also while nobody looks at the page. */
  watch(): void
  /** Writes down what the owner paid for one contract. */
  ownPrice(price: OwnPrice): Promise<Sent>
  /** Deletes a whole run on paper, and reads the history again without it. */
  deleteRun(runId: string): Promise<Sent>
  /** Reads the signal log again and proves its chain, from the newest checkpoint on or from the first line. */
  checkLog(from?: "checkpoint" | "start"): Promise<void>
  /** Lists the orders of another run. */
  showRun(runId: string): Promise<void>
  /** Adds the next page of the run's orders. */
  showOlder(): Promise<void>
}

/** The status is written at least every 30 seconds, and a command is read within five. */
export const ASK_EVERY_MS = 10_000
/** While the bot is about to decide, so that its decision is on the page within seconds. */
export const ASK_AT_TURN_MS = 2_000
/** The history is not read again more often than this, however fast the log grows. */
export const HISTORY_EVERY_MS = 15_000
/** While a trade of a closed market waits for its result, which nothing in the status announces. */
export const RESULT_EVERY_MS = 60_000

const OFFLINE = "The server did not answer. Check your connection."

/** Why the server said no, for the page that asked. */
export const refusalWords = (refusal: Refusal | "offline"): string =>
  refusal === "offline" ? OFFLINE : refusal.error

/** The bot as it stands, when the server refused a change because its page knew of another plan. */
export const botNowOf = (refusal: Refusal | "offline"): Pick<Sent, "botNow"> =>
  refusal === "offline" || refusal.botNow === undefined
    ? {}
    : { botNow: refusal.botNow }

/** What a command did, for the page that gave it. */
export const doneWords = (
  command: BotCommand,
  { reading, logged }: CommandAnswer
): string => {
  const what = ((): string => {
    switch (command.kind) {
      case "arm":
        return `The bot is started. It may trade ${untilWords(reading.control)}.`
      case "paper_run":
        return "The bot is started on the paper run."
      case "assign":
        return !reading.permission.ok
          ? `${startStrategyName(reading)} is assigned. The next start trades it.`
          : knowsOpenEnds(reading.status)
            ? `${startStrategyName(reading)} is assigned. The bot changes over within seconds.`
            : `${startStrategyName(reading)} is assigned. The bot ends its run, and trades it once you start it again.`
      case "start_over":
        return `The bot is started on ${startStrategyName(reading)}. ${NEW_ACCOUNT_OPENS}`
      case "assign_set": {
        // What the bot's commands hold now: several strategies, or one as `assign` leaves it.
        const { plan } = reading.control
        const several = plan?.kind === "set" && plan.legs.length > 1
        const assigned = `${startStrategyName(reading)} ${several ? "are" : "is"} assigned.`
        const them = several ? "them" : "it"
        return !reading.permission.ok
          ? `${assigned} The next start trades ${them}.`
          : knowsOpenEnds(reading.status)
            ? `${assigned} The bot changes over within seconds.`
            : `${assigned} The bot ends its run, and trades ${them} once you start it again.`
      }
      case "stop":
        // What the bot's commands say now, which is not always what was asked for.
        return command.sells === undefined
          ? "The bot is told to stop."
          : `The bot is told to stop. ${positionWords(reading.control.flattenOnStop)}`
      case "limits":
        return "The new limits are saved."
      case "money":
        return reading.permission.ok
          ? "The trading settings are saved. The bot uses them within seconds."
          : "The trading settings are saved. Start the bot to trade with them."
      case "kalshi_account": {
        const account = accountName(command.subaccount)
        return reading.permission.ok
          ? `The bot is told to trade in ${account}. It goes on there within seconds.`
          : `The bot is told to trade in ${account}. Start it to trade there.`
      }
      case "clear":
        return "The bot is told to count the order as over."
      case "move":
        return "The server is asked to move both bots."
    }
  })()
  return logged
    ? what
    : `${what} This could not be written to the list of commands.`
}

/**
 * A page of orders on top of what is already listed: the newest word on each order, and no
 * order twice. Where the two do not meet, orders are missing between them, so the list
 * starts again from the page, whose own cursor leads on to those.
 */
function mergeOrders(shown: OrderHistory, fresh: OrderHistory): OrderHistory {
  if (shown.state !== "ready" || fresh.state !== "ready") return fresh
  if (shown.runId !== fresh.runId) return fresh
  const ids = new Set(fresh.orders.map(({ clientId }) => clientId))
  const older = shown.orders.filter(({ clientId }) => !ids.has(clientId))
  if (fresh.older !== null && older.length === shown.orders.length) return fresh
  // Pages that were added by hand stay, and so does the place where they end.
  const hadMore = shown.orders.length > fresh.orders.length
  return {
    ...fresh,
    orders: [...fresh.orders, ...older],
    older: hadMore ? shown.older : fresh.older,
  }
}

/**
 * What the history follows from. New lines in the log mean new orders and fills. A
 * result is no line of the log: it only shows in what is held and in the profit.
 */
const booksOf = ({ status }: BotReading): string =>
  status === null
    ? ""
    : JSON.stringify([
        status.runId,
        status.signals.seq,
        status.pnlTotal,
        botsPositions(status).map(({ ticker, qty }) => [ticker, qty]),
      ])

export interface DeskOptions {
  initial: BotReading
  api: DeskApi
  /** This device's clock. */
  now?: () => number
  /** Whether somebody is looking at the page. */
  isSeen?: () => boolean
  /** Calls back whenever the page is shown again. Returns what ends it. */
  onSeen?: (listener: () => void) => () => void
  setInterval?: (work: () => void, ms: number) => unknown
  clearInterval?: (timer: unknown) => void
}

export function createDesk({
  initial,
  api,
  now = () => Date.now(),
  isSeen = () => true,
  onSeen = () => () => undefined,
  setInterval: every = (work, ms) => setInterval(work, ms),
  clearInterval: end = (timer) => {
    clearInterval(timer as ReturnType<typeof setInterval>)
  },
}: DeskOptions): Desk {
  let state: DeskState = {
    reading: initial,
    heardAt: null,
    readingProblem: null,
    history: null,
    historyProblem: null,
    check: null,
    busy: { check: false, older: false, run: false },
  }
  const listeners = new Set<() => void>()
  const set = (changes: Partial<DeskState>): void => {
    state = { ...state, ...changes }
    for (const listener of listeners) listener()
  }
  const busy = (changes: Partial<DeskState["busy"]>): void => {
    set({ busy: { ...state.busy, ...changes } })
  }

  let isAsking = false
  /** Ends with the read of the history that is under way. Null while there is none. */
  let historyRead: Promise<void> | null = null
  /** When the history was last asked for, and how the bot stood then. */
  let historyAt = -Infinity
  /** Null when it has to be read again, however the bot stands. */
  let historyBooks: string | null = null
  /** How often this page has changed something. An answer that was asked for before the last time may not know of it. */
  let changes = 0
  /** Runs that were deleted here. They never come back. */
  const deleted = new Set<string>()
  /** The contracts that `state.history` is about, or is being read for. */
  let chosen = EVERY_CONTRACT
  let isStopped = true

  /** Without file storage there is nothing to read, and nothing changes until the next deployment. */
  const hasStorage = (): boolean => state.reading.storage !== "memory"

  /** The server's clock, as far as this page can tell. */
  const serverNow = (): number => {
    const { reading, heardAt } = state
    return heardAt === null
      ? reading.now
      : reading.now + Math.max(0, now() - heardAt)
  }

  /** A check of the signal log that is still owed to whoever asked for it. */
  let unproven: HistoryAsk["check"] = false
  /** The run that a person opened and that is not on the page yet. */
  let opening: string | null = null
  /** The run of a history that was dropped for another choice of contracts. */
  let kept: string | null = null

  /** The run whose orders the history lists. */
  const listedRun = (): string | null =>
    state.history?.orders.state === "ready" ? state.history.orders.runId : null

  /** The run that the next read is about, also while there is no history. */
  const shownRun = (): string | null =>
    opening ?? (state.history ? listedRun() : kept)

  const withoutDeleted = (
    record: BotHistory["record"]
  ): BotHistory["record"] =>
    record?.state === "ready"
      ? { ...record, runs: record.runs.filter(({ id }) => !deleted.has(id)) }
      : record

  /**
   * Reads the history once the read that is under way has ended. What a person asked for
   * comes here, so that it is never dropped. `asks` is called when it is its turn.
   */
  async function readHistory(asks: () => HistoryAsk): Promise<void> {
    while (historyRead) await historyRead
    historyRead = loadHistory(asks())
    await historyRead
  }

  /** The same for what the page asks by itself: it has another chance soon. */
  const readHistoryIfFree = async (ask: HistoryAsk): Promise<void> => {
    if (historyRead === null) await readHistory(() => ask)
  }

  /** The question with the chosen contracts in it. */
  const askedOf = (ask: HistoryAsk): HistoryAsk =>
    isEveryContract(chosen) ? ask : { ...ask, choice: chosen }

  /** Keeps what the answer does not replace. */
  async function loadHistory(ask: HistoryAsk): Promise<void> {
    historyAt = now()
    historyBooks = booksOf(state.reading)
    const before = changes
    const about = choiceKey(chosen)
    if (ask.check) busy({ check: true })
    const reply = await api.history(askedOf(ask))
    historyRead = null
    if (ask.check) busy({ check: false })
    // Other contracts were chosen meanwhile, and the read for those is waiting.
    if (about !== choiceKey(chosen)) {
      // A check is about the whole log, whatever was chosen. One that failed is made again,
      // after the read for the new choice, which must not wait for it.
      if (reply.ok) set({ check: reply.value.check ?? state.check })
      else if (ask.check) unproven = ask.check
      return
    }
    if (!reply.ok) {
      set({ historyProblem: refusalWords(reply.refusal) })
      return
    }
    const { value } = reply
    const shown = state.history
    const isOutdated = changes !== before
    if (isOutdated) historyBooks = null
    set({
      history: {
        ...value,
        ...(isOutdated &&
          shown && { commands: shown.commands, own: shown.own }),
        record: withoutDeleted(value.record),
        orders:
          shown && ask.run === listedRun()
            ? mergeOrders(shown.orders, value.orders)
            : value.orders,
      },
      historyProblem: null,
      check: value.check ?? state.check,
    })
    if (unproven) {
      const check = unproven
      unproven = false
      void readHistory(() => ({ check, run: shownRun(), before: null }))
    }
  }

  async function ask(): Promise<void> {
    if (isAsking || isStopped || !hasStorage()) return
    isAsking = true
    const before = changes
    const reply = await api.reading()
    isAsking = false
    // A command that was answered in the meantime brought a newer reading.
    if (isStopped || changes !== before) return
    if (!reply.ok) {
      set({
        readingProblem: `The bot's status could not be read again just now, so what is shown may be out of date. ${refusalWords(reply.refusal)}`,
      })
      return
    }
    set({ reading: reply.value, heardAt: now(), readingProblem: null })
    const isNew = booksOf(reply.value) !== historyBooks
    const isFailed = state.history === null || state.historyProblem !== null
    const age = now() - historyAt
    const isLate =
      age >= RESULT_EVERY_MS && waitsForResult(state.history, reply.value.now)
    if (((isNew || isFailed) && age >= HISTORY_EVERY_MS) || isLate)
      await readHistoryIfFree({
        // The first reading of the history comes with the check.
        check: state.check === null,
        run: shownRun(),
        before: null,
      })
  }

  return {
    get: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    start() {
      isStopped = false
      const isBack = state.heardAt !== null
      // What the server rendered has been on the way for a moment already. From here on the page counts.
      if (!isBack) set({ heardAt: now() })
      const askIfSeen = (): void => {
        if (isSeen()) void ask()
      }
      const timer = every(askIfSeen, ASK_EVERY_MS)
      const turnTimer = every(() => {
        if (expectsTurn(state.reading, serverNow())) askIfSeen()
      }, ASK_AT_TURN_MS)
      const forget = onSeen(askIfSeen)
      if (hasStorage() && state.history === null)
        void readHistoryIfFree({ check: true, run: null, before: null })
      // Next.js keeps a page that was left and shows it again as it was.
      if (isBack) askIfSeen()
      return () => {
        isStopped = true
        end(timer)
        end(turnTimer)
        forget()
      }
    },
    choose(choice) {
      if (choiceKey(choice) === choiceKey(chosen)) return
      kept = shownRun()
      chosen = choice
      historyBooks = null
      // What is shown is about other contracts.
      set({ history: null, historyProblem: null })
      if (!isStopped && hasStorage())
        void readHistory(() => ({
          check: state.check === null,
          run: shownRun(),
          before: null,
        }))
    },
    take(reading) {
      if (reading.now <= state.reading.now) return
      set({ reading, heardAt: now(), readingProblem: null })
    },
    async send(command) {
      const reply = await api.command(command)
      if (!reply.ok) {
        const told = botNowOf(reply.refusal)
        // The next press is made for this plan, so what the page says about it follows at once.
        if (told.botNow !== undefined) {
          changes += 1
          set({ reading: told.botNow, heardAt: now(), readingProblem: null })
        }
        return { ok: false, text: refusalWords(reply.refusal), ...told }
      }
      const { value } = reply
      changes += 1
      set({
        reading: value.reading,
        heardAt: now(),
        readingProblem: null,
        history: state.history && {
          ...state.history,
          commands: value.commands,
        },
      })
      return { ok: true, text: doneWords(command, value) }
    },
    watch() {
      if (expectsTurn(state.reading, serverNow())) void ask()
    },
    async ownPrice(price) {
      const reply = await api.ownPrice(price)
      if (!reply.ok) return { ok: false, text: refusalWords(reply.refusal) }
      changes += 1
      const { history } = state
      if (history) set({ history: { ...history, own: reply.value } })
      return {
        ok: true,
        text:
          price.price === null
            ? "Your price is removed."
            : "Your price is saved.",
      }
    },
    async deleteRun(runId) {
      const reply = await api.deleteRun(runId)
      if (!reply.ok) return { ok: false, text: refusalWords(reply.refusal) }
      // It leaves the list at once, also when the history is being read just now.
      deleted.add(runId)
      if (kept === runId) kept = null
      changes += 1
      const { history } = state
      if (history)
        set({ history: { ...history, record: withoutDeleted(history.record) } })
      // Not waited for: a check from the first line that is under way can take long.
      void readHistory(() => {
        const shown = shownRun()
        return {
          check: false,
          run: shown === runId ? null : shown,
          before: null,
        }
      })
      return { ok: true, text: "The run is deleted." }
    },
    async checkLog(from = "checkpoint") {
      if (state.busy.check) return
      const check = from === "start" ? "all" : true
      busy({ check: true })
      await readHistory(() => ({ check, run: shownRun(), before: null }))
    },
    async showRun(runId) {
      if (state.busy.run) return
      busy({ run: true })
      opening = runId
      await readHistory(() => ({ check: false, run: runId, before: null }))
      // A read that a new choice dropped leaves the run for the one that follows.
      if (state.history === null) kept = runId
      opening = null
      busy({ run: false })
    },
    async showOlder() {
      const shown = state.history?.orders
      if (shown?.state !== "ready" || shown.older === null || state.busy.older)
        return
      busy({ older: true })
      const about = choiceKey(chosen)
      const reply = await api.history(
        askedOf({ check: false, run: shown.runId, before: shown.older })
      )
      const current = state.history
      if (
        reply.ok &&
        current &&
        about === choiceKey(chosen) &&
        reply.value.orders.state === "ready"
      ) {
        const page = reply.value.orders
        const listed = current.orders
        // The list may have started again from its newest page in the meantime.
        const ends =
          listed.state === "ready" &&
          listed.orders.at(-1)?.clientId === shown.orders.at(-1)?.clientId
        if (ends && listed.runId === page.runId) {
          const ids = new Set(listed.orders.map(({ clientId }) => clientId))
          set({
            history: {
              ...current,
              orders: {
                ...listed,
                orders: [
                  ...listed.orders,
                  ...page.orders.filter(({ clientId }) => !ids.has(clientId)),
                ],
                older: page.older,
              },
            },
            historyProblem: null,
          })
        }
      } else if (!reply.ok) set({ historyProblem: refusalWords(reply.refusal) })
      busy({ older: false })
    },
  }
}
