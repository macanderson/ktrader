/**
 * How the recorder is doing, for a person or a watchdog: a file that is
 * rewritten every few seconds, and the same answer over HTTP on this machine
 * only. Times and counts, never a price and never a key.
 */
import { renameSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"

import type { ArchiveStatus } from "./archive"
import type { ClockHealth } from "./clock/watch"
import type { StoredHours } from "./stored-hours"

/** The report as it lies in the store for health reports, under `SERVER_HEALTH`. */
export interface PublishedHealth extends Health {
  /** Whether a second store is set. */
  secondCopy: boolean
  /** Which of the last 24 full hours are stored. Null until the manifests were read. */
  hours: StoredHours[] | null
}

/** What the process of the fast feeds says about itself every five seconds. */
export interface FastStatus {
  ts: number
  /** When each source last gave something to write, by "exchange:coin". */
  feeds: Record<string, number | null>
  /** Why it has hung up for a while. Null while it records. */
  paused: string | null
  /** What came in and what was written, uncompressed, in the last full minute. */
  lastMinute: { messages: number; lines: number; bytes: number } | null
  /** Its files on this machine. */
  folderMb: number
  copies: ArchiveStatus
}

/** What the fast feeds add to the recorder's health. */
export interface FastReport {
  spot: Record<string, number | null>
  notes: string[]
  /** `starts` counts how often their process was started. */
  fast: { running: boolean; starts: number; status: FastStatus | null }
}

export interface Health {
  /** True when everything is recorded and copied as it should be. */
  ok: boolean
  /** When this was written, and when the recorder started. */
  ts: number
  startedTs: number
  /** False while the recorder has stopped writing, or is shutting down. */
  recording: boolean
  /**
   * What is not recorded or copied as it should be, one sentence each. Empty when `ok`. Each one
   * makes the server take an update back, so what another version cannot mend is a warning.
   */
  problems: string[]
  /**
   * What somebody has to look at while the recording is whole, such as a disk that fills
   * up or a clock that is off. `ok` stays true, so an update at the server is not taken back.
   */
  warnings: string[]
  /** What is unusual but no fault here: Kalshi's weekly maintenance, or an index that it does not send. */
  notes: string[]
  /** How far this machine's clock is off. Left out where nobody asks. */
  clock?: ClockHealth
  kalshi: {
    connected: boolean
    /** Markets being recorded. */
    markets: number
    lastTs: number | null
    delayMs: number | null
  }
  /** When each coin's official index last arrived. */
  index: Record<string, number | null>
  /** When each exchange's prices last arrived, by "exchange:coin". Those of the fast feeds too. */
  spot: Record<string, number | null>
  /** The process of the fast feeds. Left out where it does not run. */
  fast?: FastReport["fast"]
  disk: { freeMb: number | null }
  copies: ArchiveStatus
  /** The last nightly line. */
  nightly: { day: string; line: string } | null
}

/** Replaces the health file in one step, so a reader never sees half of it. */
export function writeHealth(path: string, health: Health): void {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(health, null, 2)}\n`)
  renameSync(`${path}.tmp`, path)
}

export interface HealthServer {
  port: number
  close(): Promise<void>
}

/**
 * Answers `GET /health` with 200 when all is well and 503 when not. It listens
 * on 127.0.0.1 only: nothing about the recorder is offered to the network.
 */
export async function serveHealth(
  port: number,
  read: () => Health
): Promise<HealthServer> {
  const server: Server = createServer((request, response) => {
    const path = (request.url ?? "/").split("?", 1)[0]
    if (request.method !== "GET" || (path !== "/health" && path !== "/")) {
      response.writeHead(404, { "content-type": "application/json" })
      response.end(JSON.stringify({ error: "Ask for /health." }))
      return
    }
    const health = read()
    response.writeHead(health.ok ? 200 : 503, {
      "content-type": "application/json",
      "cache-control": "no-store",
    })
    response.end(JSON.stringify(health))
  })
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(port, "127.0.0.1", resolve)
  })
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => {
          resolve()
        })
      }),
  }
}
