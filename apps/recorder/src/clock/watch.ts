/**
 * Writes down how far this machine's clock is off: once a minute, at the top of every file
 * and after somebody set the clock. README.md, "The clock", explains the line to who reads
 * a tape. Nothing here corrects a time. The lines keep the times of the clock as it was.
 */
import type { LineOf } from "../format"
import { MINUTE, SECOND } from "../format"
import { reasonOf } from "../log"
import { askChrony } from "./chrony"
import type { Tracking } from "./chrony"
import { WallClock } from "./wall"
import type { WallReading } from "./wall"

/** Where the recorder learns about its clock. */
export interface ClockSource {
  /** How far the clock is off. Rejects when nobody knows. */
  ask: () => Promise<Tracking>
  look: () => WallReading
  /** The microseconds after `ts`, a time that the wall clock gave just now. */
  after: (ts: number) => number | undefined
}

/** chronyd on this machine, and the clocks of its system. `wallMs` is `Date.now`. */
export function systemClockSource(wallMs: () => number): ClockSource {
  const wall = new WallClock({
    wallMs,
    monoUs: () => Number(process.hrtime.bigint()) / 1_000,
  })
  return {
    ask: () => askChrony(),
    look: () => wall.look(),
    after: (ts) => wall.after(ts),
  }
}

/**
 * chronyd looks at its source every 16 seconds, and the clock drifts less than a tenth of a
 * microsecond in a second once its speed is known. So a minute misses nothing, and its lines
 * are a few kilobytes an hour in each file.
 */
const EVERY_US = MINUTE * 1_000
/** After somebody set the clock, until chronyd has compared it with its source again. */
const AGAIN_US = 5 * SECOND * 1_000
/** Three measurements in a row are missing. */
const STALE_US = 3 * EVERY_US
/**
 * An error this large can turn around who moved first: Kalshi's messages are here after 0 to
 * 3 ms and those of the exchanges after 20 to 60. Usual is an offset below 0.1 ms with an
 * error below 0.7. The servers on the internet that chronyd falls back to are known to about
 * 5 ms, so it takes more than the loss of Amazon's own time source to get here.
 */
const LARGE_US = 10_000

/** What the health report says of the clock. Times are epoch ms by this clock. */
export interface ClockHealth {
  /** When the offset was last known, and what it was then. Null while it never was. */
  measuredTs: number | null
  offsetUs: number | null
  errorUs: number | null
  source: string | null
  stratum: number | null
  /** By the newest try, known or not. Null when nobody answered. */
  synchronised: boolean | null
  /** Why the newest try gave no offset. Null when it did. */
  unknown: string | null
  /** The last time somebody set the clock while this process ran, and by how much. */
  lastStep: { ts: number; stepUs: number } | null
}

/** A `clock` line without the time at which it was written. */
type Reading = Omit<LineOf<"clock">, "t" | "ts" | "seenTs">

export class ClockWatch {
  private latest: Reading | null = null
  private known: Reading | null = null
  private lastStep: ClockHealth["lastStep"] = null
  /** Steps that no line has told yet, added up. */
  private stepUs = 0
  private readonly startUs: number
  /** When to ask next, by the monotonic clock: the other one may be set. */
  private nextUs = -Infinity
  private asking = false

  constructor(
    private readonly source: ClockSource,
    /** Puts a line into every file. False when it could not, such as while the disk is full. */
    private readonly write: (reading: Reading) => boolean
  ) {
    this.startUs = this.look().monoUs
  }

  /** The first measurement, before there is a file. */
  start(): Promise<void> {
    return this.measure()
  }

  /** Call it a few times a second. */
  tick(): void {
    const { monoUs, stepUs } = this.look()
    // What was known about the clock does not hold after a step.
    if (stepUs !== 0) this.nextUs = monoUs
    if (this.asking || monoUs < this.nextUs) return
    void this.measure().then(() => {
      if (this.latest && this.write(this.latest))
        this.stepUs -= this.latest.stepUs ?? 0
    })
  }

  /** For the top of a file: the newest measurement once more. `wallUs` says when it was made. */
  repeated(): Reading | null {
    const { latest } = this
    return latest && { ...latest, stepUs: latest.stepUs === null ? null : 0 }
  }

  status(): { health: ClockHealth; problems: string[] } {
    const { latest, known, lastStep } = this
    const nowUs = this.source.look().monoUs
    const problems: string[] = []
    if (latest?.synchronised === false)
      problems.push(
        "The server's clock follows no time source, so nobody knows how far the times of the recording are off. Look at: chronyc tracking."
      )
    else if (nowUs - (known?.monoUs ?? this.startUs) > STALE_US)
      problems.push(
        `For more than ${STALE_US / EVERY_US} minutes nobody could say how far the server's clock is off: ${latest?.why ?? "no answer yet"}. Look at: systemctl status chronyd.`
      )
    else if (
      known &&
      Math.abs(known.offsetUs ?? 0) + (known.errorUs ?? 0) > LARGE_US
    )
      problems.push(
        `The server's clock may be off by more than ${LARGE_US / 1_000} ms. Look at: chronyc tracking and chronyc sources.`
      )
    return {
      health: {
        measuredTs: known && Math.floor(known.wallUs / 1_000),
        offsetUs: known?.offsetUs ?? null,
        errorUs: known?.errorUs ?? null,
        source: known?.source ?? null,
        stratum: known?.stratum ?? null,
        synchronised: latest?.synchronised ?? null,
        unknown: latest?.why ?? null,
        lastStep,
      },
      problems,
    }
  }

  /** Every look goes through here, because each step is told once. */
  private look(): WallReading {
    const reading = this.source.look()
    if (reading.stepUs !== 0) {
      this.stepUs += reading.stepUs
      this.lastStep = {
        ts: Math.floor(reading.wallUs / 1_000),
        stepUs: reading.stepUs,
      }
    }
    return reading
  }

  /**
   * Why an answer says nothing of the clock as it is now. chronyd does not notice when
   * somebody else sets the clock, and gives the old offset until it looks at its source again.
   */
  private doubt({ offsetUs, refTs }: Tracking, nowTs: number): string | null {
    if (offsetUs === null) return "chronyd follows no time source"
    if (refTs === null) return null
    const isBeforeStep = this.lastStep !== null && refTs <= this.lastStep.ts
    return isBeforeStep || refTs > nowTs + SECOND
      ? "the clock was set, and chronyd has not looked at its time source since"
      : null
  }

  private async measure(): Promise<void> {
    this.asking = true
    this.nextUs = this.look().monoUs + EVERY_US
    let tracking: Tracking | null = null
    let why: string | null = null
    try {
      tracking = await this.source.ask()
    } catch (error) {
      why = reasonOf(error)
    } finally {
      this.asking = false
    }
    const { wallUs, monoUs } = this.look()
    if (tracking) {
      why = this.doubt(tracking, wallUs / 1_000)
      if (why !== null && tracking.offsetUs !== null) {
        tracking = { ...tracking, offsetUs: null, errorUs: null }
        this.nextUs = monoUs + AGAIN_US
      }
    }
    const isFirst = this.latest === null
    const reading: Reading = {
      wallUs,
      monoUs,
      offsetUs: tracking?.offsetUs ?? null,
      errorUs: tracking?.errorUs ?? null,
      rootDelayUs: tracking?.rootDelayUs ?? null,
      rootDispersionUs: tracking?.rootDispersionUs ?? null,
      source: tracking?.source ?? null,
      stratum: tracking?.stratum ?? null,
      synchronised: tracking?.synchronised ?? null,
      refTs: tracking?.refTs ?? null,
      // Before the first line nobody watched, so nobody knows.
      stepUs: isFirst ? null : this.stepUs,
      ...(why !== null && { why }),
    }
    if (isFirst) this.stepUs = 0
    this.latest = reading
    if (reading.offsetUs !== null) this.known = reading
  }
}
