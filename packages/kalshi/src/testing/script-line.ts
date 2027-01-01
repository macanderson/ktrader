/**
 * A line for tests that goes nowhere. It notes what we send, and the test says
 * what Kalshi answers and when. With a `StepClock` a test is exact: no waiting,
 * and the same every time.
 */
import type { Dial, LineEvents } from "../connection"
import type { Row } from "../wire"

export class ScriptLine {
  /** Every command we sent, oldest first, over all lines. */
  readonly sent: Row[] = []
  /** The text of every ping we sent, oldest first, over all lines. */
  readonly pings: string[] = []
  /** How many lines were dialed so far. */
  dialed = 0
  private events: LineEvents | null = null

  readonly dial: Dial = (events) => {
    this.dialed += 1
    this.events = events
    return {
      send: (text) => {
        this.sent.push(JSON.parse(text) as Row)
      },
      ping: (text) => {
        this.pings.push(text)
      },
      cut: () => {
        if (this.events === events) this.drop()
      },
    }
  }

  /** Kalshi takes the line that was dialed last. */
  open(): void {
    this.events?.onOpen()
  }

  /** A message from Kalshi. */
  hear(message: Row): void {
    this.events?.onMessage(JSON.stringify(message))
  }

  /** A ping from Kalshi, which it sends on a quiet line. */
  ping(): void {
    this.events?.onPing()
  }

  /** Kalshi answers a ping, the last one unless told otherwise. */
  pong(text = this.pings.at(-1) ?? ""): void {
    this.events?.onPong(text)
  }

  /** The line ends. With a status when Kalshi turned it down, and the time that Kalshi says it is. */
  drop(refusal: number | null = null, theirTs: number | null = null): void {
    const { events } = this
    this.events = null
    events?.onClose(refusal, theirTs)
  }

  /** The commands so far, as "add_markets A+B". Pass names to shorten the tickers. */
  asked(names = new Map<string, string>()): string[] {
    return this.sent.map(({ cmd, params }) => {
      const { action, market_tickers } = params as {
        action?: string
        market_tickers?: string[]
      }
      const markets = (market_tickers ?? [])
        .map((ticker) => names.get(ticker) ?? ticker)
        .join("+")
      return `${action ?? String(cmd)} ${markets}`.trim()
    })
  }

  /** The number of the command sent last, to answer it. */
  get lastId(): number {
    return Number(this.sent.at(-1)?.id)
  }
}
