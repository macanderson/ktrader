/**
 * Watches the books of every contract on the lines it was given and says when a group of them can
 * be bought for less than it pays at least. It gets each message as it arrives and looks only at
 * the groups with the contract that changed. Time is an argument: the same messages give the same
 * gaps, live and from a record.
 *
 * Order of the calls: `setLines`, then for each message `proven` and one of `snapshot`, `change`,
 * `lost` or `pause`, and `tick` several times a second.
 */
import { type Levels, LiveBook } from "../flow/orderbook"
import type { BookSide } from "../orders"
import { opposite, type Price, type Qty } from "../units"
import { bestSize, bidsOf, offersOf, type Priced, topCost } from "./cost"
import type { Group, Line, Pick, ScanContract } from "./line"
import { Paper, type PaperState, type SeenGap } from "./paper"
import type { Side } from "./payout"
import type { Ending, Gap, Ignored, Try } from "./record"

/** Books count only while Kalshi was heard this lately on their connection. */
export const FRESH_MS = 1_000
/** A change can arrive this long after it happened. A book counts as known up to then once this has passed. */
export const LATE_MS = 500
/** What is ignored on a line is counted this often at most. */
const TELL_MS = 60_000

export interface ScannerEvents {
  onOpen: (gap: Gap) => void
  onClose: (gap: Gap) => void
  onTry: (one: Try) => void
  onPaid: (one: Try) => void
  /** Something looked like a gap and was not taken for one, or a book was found to be wrong. */
  onIgnored: (what: Ignored) => void
  /** Asks Kalshi for fresh copies of these books, to check a gap against. */
  onDoubt: (tickers: string[]) => void
}

interface Place {
  line: Line
  at: number
}

interface OpenGap {
  gap: Gap
  group: Group
  line: Line
  /** The legs of which no fresh copy has come yet. */
  unchecked: Set<string>
}

export class GapScanner {
  private lines: readonly Line[] = []
  /** A contract can be on more than one line: who wins a game is a number of points too. */
  private places = new Map<string, Place[]>()
  private readonly books = new Map<string, LiveBook>()
  private readonly paused = new Set<string>()
  private readonly open = new Map<Line, OpenGap[]>()
  /** When something was last ignored on a line, by what it was: one cause is not counted with every message. */
  private readonly told = new Map<Line, Map<Ignored, number>>()
  private readonly paper: Paper
  private provenTs = 0
  private isStopped = false
  private isHalted = false
  private opened = 0

  constructor(
    /** Goes into every id, so that two runs never use one twice. */
    private readonly run: string,
    private readonly events: ScannerEvents,
    saved?: PaperState
  ) {
    this.paper = new Paper(events, saved)
  }

  paperState(): PaperState {
    return this.paper.state()
  }

  awaited(): { ticker: string; payTs: number }[] {
    return this.paper.awaited()
  }

  get bookCount(): number {
    return this.books.size
  }

  get openGaps(): Gap[] {
    return [...this.open.values()].flat().map(({ gap }) => gap)
  }

  /**
   * The lines from now on. Books of contracts that stay are kept. Pass the same object while
   * nothing about a line changed. One that changed, such as a ladder with a new level, keeps those
   * of its gaps whose contracts are still on it, so that a list that is read again ends no gap.
   */
  setLines(lines: readonly Line[], now: number): void {
    const before = new Set(this.lines)
    const staying = new Set(lines)
    const byId = new Map(lines.map((line) => [line.rules.id, line]))
    this.lines = lines
    this.places = new Map()
    for (const line of lines)
      for (const [at, { ticker }] of line.contracts.entries())
        this.places.set(ticker, [
          ...(this.places.get(ticker) ?? []),
          { line, at },
        ])
    for (const line of before)
      if (!staying.has(line)) {
        this.moveGaps(line, byId.get(line.rules.id))
        this.closeAll(line, "closed", now)
        this.told.delete(line)
      }
    for (const ticker of this.books.keys())
      if (!this.places.has(ticker)) this.books.delete(ticker)
    // Books that are known already say nothing new, so what stands on a new line is looked for here.
    for (const line of lines)
      if (!before.has(line))
        for (const [at, { ticker }] of line.contracts.entries())
          if (this.books.has(ticker))
            this.look({ line, at }, now, "price_moved")
  }

  /** Hands the gaps that are still the same to the line that took the place of theirs. */
  private moveGaps(from: Line, to: Line | undefined): void {
    if (to === undefined) return
    const places = new Map(to.contracts.map(({ ticker }, at) => [ticker, at]))
    for (const open of [...(this.open.get(from) ?? [])]) {
      const picks = open.group.picks.flatMap((pick): Pick[] => {
        const at = places.get(from.contracts[pick.at]?.ticker ?? "")
        return at === undefined ? [] : [{ ...pick, at }]
      })
      const group =
        picks.length === open.group.picks.length ? to.judge(picks) : null
      const isSame =
        group !== null &&
        group.relation === open.group.relation &&
        group.certainty === open.group.certainty &&
        group.floor === open.group.floor &&
        to.rules.version === from.rules.version
      if (!isSame) continue
      this.forget(from, open.gap)
      this.open.set(to, [
        ...(this.open.get(to) ?? []),
        { ...open, group, line: to },
      ])
    }
  }

  tickers(): string[] {
    return [...this.places.keys()]
  }

  /** Up to this moment Kalshi has told us everything that happened to these books. */
  proven(ts: number): void {
    this.provenTs = Math.max(this.provenTs, ts)
  }

  /** A whole book. One that differs from what we had says that ours was wrong. */
  snapshot(ticker: string, bids: Levels, asks: Levels, ts: number): void {
    const places = this.places.get(ticker)
    if (!places) return
    const before = this.books.get(ticker)
    const book = new LiveBook(ticker, bids, asks, before?.ts ?? ts)
    const isSame = before === undefined || isSameBook(before, book)
    if (!isSame) {
      this.events.onIgnored("book_wrong")
      book.ts = ts
    }
    this.settle(ticker, ts)
    this.books.set(ticker, book)
    for (const taken of ["yes", "no"] as const)
      this.paper.shrank(ticker, taken, () => offersOf(book, taken))
    for (const open of places.flatMap(({ line }) => this.open.get(line) ?? []))
      if (open.unchecked.delete(ticker)) {
        if (!isSame) open.gap.isConfirmed = false
        else if (open.unchecked.size === 0) open.gap.isConfirmed ??= true
      }
    for (const place of places)
      this.look(place, ts, isSame ? "price_moved" : "book_wrong")
  }

  /** False when the book did not hold that much: only a whole new one helps. */
  change(
    ticker: string,
    side: BookSide,
    price: Price,
    delta: Qty,
    ts: number,
    now: number
  ): boolean {
    const places = this.places.get(ticker)
    const book = this.books.get(ticker)
    if (!places || !book) return true
    // What arrived before this change met the book as it was until now.
    this.settle(ticker, ts - 1)
    const before = book.top(side)
    if (!book.change(side, price, delta, ts)) {
      this.events.onIgnored("book_wrong")
      this.lost([ticker], now)
      return false
    }
    if (delta < 0) {
      const taken = side === "ask" ? "yes" : "no"
      this.paper.shrank(
        ticker,
        taken,
        () => offersOf(book, taken),
        side === "ask" ? price : opposite(price)
      )
    }
    const after = book.top(side)
    const isSameTop =
      before?.price === after?.price && before?.qty === after?.qty
    const why =
      after === null || (before !== null && after.price !== before.price)
        ? "offer_gone"
        : "price_moved"
    for (const place of places)
      if (!isSameTop || this.open.has(place.line)) this.look(place, now, why)
    return true
  }

  /** These books can no longer be trusted. */
  lost(tickers: Iterable<string>, now: number): void {
    for (const ticker of tickers) {
      this.books.delete(ticker)
      this.closeWith(ticker, "book_wrong", now)
    }
  }

  /** Kalshi stopped or resumed trading in these contracts. */
  pause(tickers: Iterable<string>, isPaused: boolean, now: number): void {
    for (const ticker of tickers)
      if (isPaused) {
        this.paused.add(ticker)
        this.closeWith(ticker, "paused", now)
      } else this.paused.delete(ticker)
  }

  /** The whole exchange stopped or resumed trading. */
  halt(isHalted: boolean, now: number): void {
    this.isHalted = isHalted
    if (isHalted)
      for (const line of [...this.open.keys()])
        this.closeAll(line, "paused", now)
  }

  /** What YES of a contract paid. */
  paid(ticker: string, yes: Price): void {
    this.paper.paid(ticker, yes)
  }

  tick(now: number): void {
    if (!this.isFresh(now))
      for (const line of [...this.open.keys()])
        this.closeAll(line, "stale", now)
    for (const [line, gaps] of this.open)
      for (const { gap } of [...gaps]) {
        const over = gap.legs.find(
          ({ ticker }) => (this.contract(ticker)?.closeTs ?? 0) <= now
        )
        if (over) this.close(line, gap, "closed", over.ticker, now)
      }
    for (const { ticker, ts } of this.paper.arrivals()) {
      const isKnown = this.provenTs - LATE_MS >= ts
      // Nothing was heard for long after the order arrived, so nobody knows what it found.
      const isGone = now - ts > 30 * FRESH_MS
      if (isKnown) this.settle(ticker, ts)
      else if (isGone) this.paper.stood(ticker, ts, () => null)
    }
  }

  /** Ends every gap. The tries that are under way are lost. */
  stop(now: number): void {
    this.isStopped = true
    for (const line of [...this.open.keys()])
      this.closeAll(line, "stopped", now)
  }

  private settle(ticker: string, ts: number): void {
    const book = this.books.get(ticker)
    this.paper.stood(ticker, ts, (side) =>
      book === undefined ||
      book.isCrossed ||
      this.isHalted ||
      this.paused.has(ticker)
        ? null
        : { offers: offersOf(book, side), bids: bidsOf(book, side) }
    )
  }

  private isFresh(now: number): boolean {
    return now - this.provenTs <= FRESH_MS
  }

  private contract(ticker: string): ScanContract | undefined {
    const place = this.places.get(ticker)?.[0]
    return place?.line.contracts[place.at]
  }

  /** Looks at every group with this contract, after its book changed. */
  private look({ line, at }: Place, now: number, why: Ending): void {
    if (this.isStopped) return
    for (const open of [...(this.open.get(line) ?? [])])
      if (open.group.picks.some((pick) => pick.at === at))
        this.again(open, line.contracts[at]?.ticker ?? null, now, why)
    const groups = line.cheapWith(at, (place, side) =>
      this.costOf(line, place, side)
    )
    const found = groups
      .filter((group) => !this.overlaps(line, group))
      .map((group) => ({ group, priced: this.price(line, group.picks) }))
      .filter(
        (one): one is { group: Group; priced: Priced } => one.priced !== null
      )
      .sort((a, b) => b.priced.profit - a.priced.profit)
    for (const { group, priced } of found) {
      // A better one that was just opened may have taken its legs.
      if (this.overlaps(line, group)) continue
      const doubt = this.doubt(line, group.picks, now)
      if (doubt === null) this.start(line, group, priced, now)
      else this.ignore(line, doubt, now)
    }
  }

  /** What one of a contract costs now with its fee. Null while it cannot be bought. */
  private costOf(line: Line, at: number, side: Side): number | null {
    const contract = line.contracts[at]
    const book = contract && this.books.get(contract.ticker)
    return book ? topCost(book, side, contract.fees) : null
  }

  private price(line: Line, picks: readonly Pick[]): Priced | null {
    const group = line.judge(picks)
    const legs = picks.map(({ at, side }) => {
      const contract = line.contracts[at]
      const book = contract && this.books.get(contract.ticker)
      return book && { offers: offersOf(book, side), fees: contract.fees }
    })
    if (group === null || !legs.every((leg) => leg !== undefined)) return null
    return bestSize(legs, group.floor)
  }

  /** Why what looks like a gap is none. Null when it is one. */
  private doubt(
    line: Line,
    picks: readonly Pick[],
    now: number
  ): Ignored | null {
    if (!this.isFresh(now)) return "stale"
    if (this.isHalted) return "paused"
    for (const { at } of picks) {
      const contract = line.contracts[at]
      const ticker = contract?.ticker ?? ""
      if (this.paused.has(ticker) || (contract?.closeTs ?? 0) <= now)
        return "paused"
      if (this.books.get(ticker)?.isCrossed !== false) return "crossed"
    }
    return null
  }

  private ignore(line: Line, what: Ignored, now: number): void {
    const told = this.told.get(line) ?? new Map<Ignored, number>()
    if (now - (told.get(what) ?? -Infinity) < TELL_MS) return
    told.set(what, now)
    this.told.set(line, told)
    this.events.onIgnored(what)
  }

  /** One contract is in one open gap of a relation at most, so that no offer is counted twice. */
  private overlaps(line: Line, { relation, picks }: Group): boolean {
    return (this.open.get(line) ?? []).some(
      ({ group }) =>
        group.relation === relation &&
        group.picks.some((one) => picks.some(({ at }) => at === one.at))
    )
  }

  private start(line: Line, group: Group, priced: Priced, now: number): void {
    const { rules, contracts } = line
    const members = group.picks.flatMap(({ at, side }) => {
      const contract = contracts[at]
      const book = contract && this.books.get(contract.ticker)
      return book ? [{ contract, book, side }] : []
    })
    const seen: SeenGap = {
      id: `${this.run}-${String(++this.opened)}`,
      relation: group.relation,
      certainty: group.certainty,
      floor: group.floor,
      payTs: Math.max(...members.map(({ contract }) => contract.payTs)),
      legs: members.map(({ contract, book, side }) => ({
        ticker: contract.ticker,
        side,
        offers: offersOf(book, side),
        fees: contract.fees,
      })),
    }
    const gap: Gap = {
      id: seen.id,
      line: rules.id,
      family: rules.family,
      version: rules.version,
      relation: group.relation,
      certainty: group.certainty,
      why: group.why,
      floor: group.floor,
      legs: members.map(({ contract, book, side }, i) => ({
        ticker: contract.ticker,
        side,
        price: priced.limits[i] ?? 0,
        offered: (seen.legs[i]?.offers ?? []).reduce(
          (sum, { price, qty }) =>
            price <= (priced.limits[i] ?? 0) ? sum + qty : sum,
          0
        ),
        ageMs: Math.max(0, now - book.ts),
      })),
      qty: priced.qty,
      cost: priced.cost,
      fees: priced.fees,
      profit: priced.profit,
      bestProfit: priced.profit,
      openedTs: now,
      closedTs: null,
      ending: null,
      payTs: seen.payTs,
      isConfirmed: null,
    }
    const tickers = seen.legs.map(({ ticker }) => ticker)
    const open = { gap, group, line, unchecked: new Set(tickers) }
    this.open.set(line, [...(this.open.get(line) ?? []), open])
    this.events.onOpen(gap)
    this.paper.attempt(seen, now)
    this.events.onDoubt(tickers)
  }

  /** A book of an open gap changed: is it still one? */
  private again(
    { gap, group, line }: OpenGap,
    ticker: string | null,
    now: number,
    why: Ending
  ): void {
    const doubt = this.doubt(line, group.picks, now)
    const priced = doubt === null ? this.price(line, group.picks) : null
    if (priced !== null)
      gap.bestProfit = Math.max(gap.bestProfit, priced.profit)
    else
      this.close(
        line,
        gap,
        doubt === null ? why : doubt === "crossed" ? "book_wrong" : doubt,
        ticker,
        now
      )
  }

  private closeWith(ticker: string, why: Ending, now: number): void {
    for (const { line } of this.places.get(ticker) ?? [])
      for (const { gap } of [...(this.open.get(line) ?? [])])
        if (gap.legs.some((leg) => leg.ticker === ticker))
          this.close(line, gap, why, ticker, now)
  }

  private closeAll(line: Line, why: Ending, now: number): void {
    for (const { gap } of [...(this.open.get(line) ?? [])])
      this.close(line, gap, why, null, now)
  }

  private close(
    line: Line,
    gap: Gap,
    why: Ending,
    ticker: string | null,
    now: number
  ): void {
    this.forget(line, gap)
    gap.closedTs = now
    gap.ending = { why, ticker }
    this.events.onClose(gap)
  }

  private forget(line: Line, gap: Gap): void {
    const left = (this.open.get(line) ?? []).filter((one) => one.gap !== gap)
    if (left.length > 0) this.open.set(line, left)
    else this.open.delete(line)
  }
}

function isSameBook(a: LiveBook, b: LiveBook): boolean {
  const [one, other] = [a.read(0), b.read(0)]
  return (["bids", "asks"] as const).every(
    (side) =>
      one[side].length === other[side].length &&
      one[side].every(
        (level, i) =>
          level.price === other[side][i]?.price &&
          level.qty === other[side][i].qty
      )
  )
}
