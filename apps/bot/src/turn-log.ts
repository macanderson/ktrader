/**
 * Keeps what became of every turn, for the capture ledger: `packages/db/src/bot-turns.ts`.
 * The samples of the bot's reaction time (`frame-times.ts`) go along with the next turn, and so
 * does what a rule with a pace of its own saw at each of its orders and cancels.
 * Never in the way of a trade: nobody waits for it, `flush` never rejects, and a store that
 * does not answer costs turns in the ledger and nothing else.
 */
import type { SavedDecision } from "@ktrader/core/records/decision-log"
import type { HeardFrame } from "@ktrader/core/records/reaction"
import type { BotOwner, DocumentStore } from "@ktrader/db"
import { hourOfTurn, mergeTurns, turnHourOf } from "@ktrader/db"
import type { RunTurn, SavedTurns } from "@ktrader/db"

/** Between two saves. Every save is an operation that costs money. */
export const TURNS_EVERY_MS = 60_000
/** Tries at one hour while somebody else writes too. */
const TRIES = 3
/** Turns that wait while the store does not answer. The oldest go first. */
export const MOST_WAITING = 20_000
/** The same for decisions, which are far larger. */
const MOST_DECISIONS = 1_000
/** How long a sample waits for a turn to go along with. Rules without turns have none. */
const ALONE_MS = 3_600_000

interface Hour {
  saved: SavedTurns
  etag: string | null
}

export class TurnLog {
  private fresh: RunTurn[] = []
  private frames: HeardFrame[] = []
  private decisions: SavedDecision[] = []
  /** The hour that was written last. Another one is read before it is written. */
  private known: (Hour & { hour: number }) | null = null
  private triedAt = -Infinity
  private saving: Promise<void> | null = null

  constructor(
    private readonly options: { store: DocumentStore; viewer: BotOwner }
  ) {}

  add(turn: RunTurn): void {
    this.fresh.push(turn)
    if (this.fresh.length > MOST_WAITING) this.fresh.shift()
  }

  addFrame(frame: HeardFrame): void {
    this.frames.push(frame)
    if (this.frames.length > MOST_WAITING) this.frames.shift()
  }

  addDecision(decision: SavedDecision): void {
    this.decisions.push(decision)
    if (this.decisions.length > MOST_DECISIONS) this.decisions.shift()
  }

  /** Saves new turns when it is time to. */
  flush(now: number): Promise<void> {
    if (this.saving) return this.saving
    const sinceMs = now - this.triedAt
    // Below zero once the clock was set back. The old time is nothing to wait for.
    const isEarly = sinceMs >= 0 && sinceMs < TURNS_EVERY_MS
    const [oldest] = this.frames
    const hasOwn = this.fresh.length + this.decisions.length > 0
    const isAlone = oldest !== undefined && now - oldest.ts >= ALONE_MS
    if ((!hasOwn && !isAlone) || isEarly) return Promise.resolve()
    this.triedAt = now
    return this.start()
  }

  /** Saves what is left, whatever the time. For the end of the process. */
  async close(): Promise<void> {
    await this.saving
    if (this.fresh.length + this.frames.length + this.decisions.length > 0)
      await this.start()
  }

  private start(): Promise<void> {
    this.saving = this.save()
      .catch(() => {
        // The save may have arrived all the same. Read again before the next one.
        this.known = null
      })
      .finally(() => {
        this.saving = null
      })
    return this.saving
  }

  private async save(): Promise<void> {
    const [turns, frames] = [[...this.fresh], [...this.frames]]
    const decisions = [...this.decisions]
    const hours = new Set(
      [
        ...turns.map(({ turn }) => turn),
        ...[...frames, ...decisions].map(({ ts }) => ts),
      ].map(hourOfTurn)
    )
    for (const hour of [...hours].sort((a, b) => a - b))
      await this.saveHour(
        hour,
        turns.filter(({ turn }) => hourOfTurn(turn) === hour),
        frames.filter(({ ts }) => hourOfTurn(ts) === hour),
        decisions.filter(({ ts }) => hourOfTurn(ts) === hour)
      )
  }

  private async saveHour(
    hour: number,
    turns: RunTurn[],
    frames: HeardFrame[],
    decisions: SavedDecision[]
  ): Promise<void> {
    const { store, viewer } = this.options
    const document = turnHourOf(viewer, hour)
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      const { saved, etag }: Hour =
        this.known?.hour === hour
          ? this.known
          : await document.load(store).then(({ value, etag }) => ({
              saved: value ?? { runs: {} },
              etag,
            }))
      const merged = mergeTurns(saved, turns, frames, decisions)
      const written = await document.replace(store, merged, etag)
      if (written !== null) {
        this.known = { hour, saved: merged, etag: written }
        const done = new Set<RunTurn | HeardFrame>([...turns, ...frames])
        this.fresh = this.fresh.filter((turn) => !done.has(turn))
        this.frames = this.frames.filter((frame) => !done.has(frame))
        this.decisions = this.decisions.filter(
          (one) => !decisions.includes(one)
        )
        return
      }
      this.known = null
    }
  }
}
