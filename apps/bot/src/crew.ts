/**
 * The bots of one process, and what its threads tell each other about them.
 *
 * Every bot with real money has a thread of its own, and up to `PAPER_BOTS_A_THREAD` paper
 * bots share one (`threads.ts`). The first thread reads the list of bots, gives each paper
 * bot its thread and passes both on. A paper bot keeps its thread for as long as the process
 * lives, so that one which is added or put away moves no other. Every bot with
 * real money says whether it is on, which series it trades and in which account at Kalshi,
 * because the others need that to know their part of the capital (`@ktrader/core/bots/capital`).
 * It also says what it trades by, because the first thread has that learned for all
 * (`self-learning.ts`), and for that reason the paper bots of the other threads speak too.
 *
 * WHAT IS NOT KNOWN YET COUNTS AS TAKEN. A bot of the list that has said nothing so far
 * counts as on, with its share. So right after a start a bot may use less than its part,
 * and never more.
 */
import type { CapitalClaim } from "@ktrader/core/bots/capital"
import type { ListedBot } from "@ktrader/core/bots/list"
import { inUse, withRealMoney } from "@ktrader/core/bots/list"
import type { SavedBotList } from "@ktrader/db"

import type { LearnedNames } from "./self-learning"

/**
 * How many paper bots share a thread. On live prices 15 of them with four series each took
 * about half of a core of a `c8g.xlarge`, and the price stream and the engines of the thread,
 * which every thread has of its own, up to a third.
 */
export const PAPER_BOTS_A_THREAD = 10
const paperThread = (number: number): string => `paper-${number}`
/** The name of the thread that reads the list of bots. It also runs the first paper bots. */
export const FIRST_THREAD = paperThread(1)
/** Whether a thread other than the first runs paper bots. That of a bot with real money has the bot's id, which never looks like this. */
export const isPaperThread = (thread: string): boolean =>
  /^paper-\d+$/.test(thread) && thread !== FIRST_THREAD

/** What one bot says of itself: `wordOf` in `shared-capital.ts`. */
export interface Word {
  isOn: boolean
  series: readonly string[]
  /** The number of its account at Kalshi. */
  account: number
  /** Where it trades and whether it may bring cash there, for `cashPeers`. */
  shard?: number
  bringsCash?: boolean
  /** What was learned that it trades by. Left out, nobody learns it in place of the web app. */
  learned?: LearnedNames
}

/** A message between two threads. It holds plain data only. */
export type CrewNews =
  /** `threads` has the name of the thread of each paper bot, by the bot's id. */
  | { kind: "list"; list: SavedBotList; threads: Record<string, string> }
  | ({ kind: "word"; id: string } & Word)
  /** How the learning of the first thread is (`self-learning.ts`), for the status of every bot. */
  | { kind: "learner"; outOfMemoryTs: number | null }
  /** A thread that has just begun wants to hear everything that is known. */
  | { kind: "ask" }
  | { kind: "leave" }

export class Crew {
  private saved: SavedBotList | null = null
  /** Whether this thread is the one that reads the list. Only it passes the list on, so nobody hears an older one again. */
  private isReader = false
  private readonly words = new Map<string, Word>()
  /** The thread of each paper bot. Only the one that reads the list gives them out. */
  private threads: Record<string, string> = {}
  /** The bots of this thread. Each thread speaks for its own only, for the same reason. */
  private readonly own = new Set<string>()
  private readonly listeners = new Set<() => void>()
  private isLeaving = false
  private outOfMemoryTs: number | null = null

  /** @param post Sends to the other threads. Left out where there are none. */
  constructor(
    private readonly post: (news: CrewNews) => void = () => undefined
  ) {}

  /** Null until the list has been read once. */
  get list(): SavedBotList | null {
    return this.saved
  }

  get isToldToLeave(): boolean {
    return this.isLeaving
  }

  /** The bots that are not put away, in the order of the list. */
  get bots(): readonly ListedBot[] {
    return this.saved ? inUse(this.saved.bots) : []
  }

  /** The name of the thread that runs a bot. Null for a paper bot that has none yet. */
  threadOf({ id, side }: Pick<ListedBot, "id" | "side">): string | null {
    return side === "real" ? id : (this.threads[id] ?? null)
  }

  /** The names of all threads that the bots of the list need beside the first one. */
  get otherThreads(): string[] {
    const names = new Set(this.bots.map((bot) => this.threadOf(bot)))
    return [...names].filter(
      (name): name is string => name !== null && name !== FIRST_THREAD
    )
  }

  /** Calls back when the list changed or everybody has to leave. */
  onNews(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The thread that reads the list has read it. */
  read(list: SavedBotList): void {
    this.isReader = true
    if (JSON.stringify(list) === JSON.stringify(this.saved)) return
    this.saved = list
    this.giveThreads()
    this.post({ kind: "list", list, threads: this.threads })
    this.tell()
  }

  /** Each paper bot without a thread gets the first one that has room, so a start needs as few threads as can be. */
  private giveThreads(): void {
    const paper = this.bots.filter(({ side }) => side === "paper")
    const sizes = new Map<string, number>()
    const count = (name: string): void =>
      void sizes.set(name, (sizes.get(name) ?? 0) + 1)
    for (const { id } of paper) {
      const name = this.threads[id]
      if (name !== undefined) count(name)
    }
    for (const { id } of paper) {
      if (this.threads[id] !== undefined) continue
      let number = 1
      while ((sizes.get(paperThread(number)) ?? 0) >= PAPER_BOTS_A_THREAD)
        number += 1
      const name = paperThread(number)
      this.threads = { ...this.threads, [id]: name }
      count(name)
    }
  }

  /** A bot of this thread says how it is. Passed on when it is news. */
  say(id: string, { series, ...rest }: Word): void {
    this.own.add(id)
    const word = { ...rest, series: [...series].sort() }
    const before = this.words.get(id)
    if (JSON.stringify(before) === JSON.stringify(word)) return
    this.words.set(id, word)
    this.post({ kind: "word", id, ...word })
  }

  /** When the process that learns for all bots last ran out of memory. Null while that is over or never was. */
  get learnerOutOfMemoryTs(): number | null {
    return this.outOfMemoryTs
  }

  /** The thread that starts that process says how it ended. It is the one that reads the list. */
  sayLearner(outOfMemoryTs: number | null): void {
    this.outOfMemoryTs = outOfMemoryTs
    this.post({ kind: "learner", outOfMemoryTs })
  }

  /** Every thread ends its bots and goes. */
  leave(): void {
    if (this.isLeaving) return
    this.isLeaving = true
    this.post({ kind: "leave" })
    this.tell()
  }

  /** Something another thread said. */
  hear(news: CrewNews): void {
    switch (news.kind) {
      case "list":
        this.saved = news.list
        this.threads = news.threads
        this.tell()
        return
      case "word": {
        const { kind: _, id, ...word } = news
        this.words.set(id, word)
        return
      }
      case "learner":
        this.outOfMemoryTs = news.outOfMemoryTs
        return
      case "leave":
        this.isLeaving = true
        this.tell()
        return
      case "ask":
        if (this.isReader && this.saved)
          this.post({
            kind: "list",
            list: this.saved,
            threads: this.threads,
          })
        if (this.isReader && this.outOfMemoryTs !== null)
          this.post({ kind: "learner", outOfMemoryTs: this.outOfMemoryTs })
        for (const [id, word] of this.words)
          if (this.own.has(id)) this.post({ kind: "word", id, ...word })
        if (this.isLeaving) this.post({ kind: "leave" })
    }
  }

  /** What each bot with real money has of the capital, and what it trades there. */
  claims(): CapitalClaim[] {
    return withRealMoney(this.saved?.bots ?? []).map((bot) => {
      const {
        isOn = true,
        series: said = [],
        // Not a matter of capital: `learned()` has it.
        learned: _,
        ...place
      } = this.words.get(bot.id) ?? {}
      const series = new Set(said)
      if (bot.series !== null) series.add(bot.series)
      return {
        id: bot.id,
        share: bot.share ?? 0,
        isOn,
        series: [...series],
        ...place,
      }
    })
  }

  /** What the bots that speak trade by: those with real money and the paper bots of the other threads. One that has said nothing yet is missing. */
  learned(): LearnedNames[] {
    return this.bots.flatMap(({ id }) => this.words.get(id)?.learned ?? [])
  }

  /**
   * Why a bot with real money may open nothing on a series: another one trades it. Kalshi
   * adds up what one account holds on a market, so neither could tell what is its own. The
   * web app does not assign such a strategy, so this is for a list that changed meanwhile.
   */
  seriesTaken(bot: ListedBot, series: string): string | null {
    if (bot.side !== "real") return null
    if (bot.series !== null)
      return bot.series === series
        ? null
        : `This bot trades ${bot.series} only. Assign ${series} to another bot.`
    const other = this.bots.find(
      (one) => one.side === "real" && one.id !== bot.id && one.series === series
    )
    return other
      ? `${other.name} trades ${series} with real money. Take ${series} out of the strategy of this bot.`
      : null
  }

  /** Whether the commands of a bot changed since it read them. True as well for one that the list says nothing about. */
  hasNewCommands(id: string, revision: number): boolean {
    const changed = this.saved?.changed[id]
    return changed === undefined || changed > revision
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }
}
