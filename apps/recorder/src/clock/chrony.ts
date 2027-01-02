/**
 * Asks chronyd how far this machine's clock is off. chronyd keeps the time on the
 * recorder's server, and answers anybody on the machine over UDP on 127.0.0.1:323, which
 * is what `chronyc tracking` uses too. Speaking to it directly needs no program in the
 * container and starts no process, which would hold up the recording for some milliseconds.
 *
 * The protocol is chrony's own (`candm.h` in its source), version 6. All numbers are
 * big-endian. `chrony.test.ts` holds an answer of chronyd 4.3 from the recorder's server and
 * what `chronyc` said of it. Only the question "tracking" is ever asked. It changes nothing.
 */
import { createSocket } from "node:dgram"

/** What a time source said. */
export interface Tracking {
  /**
   * This machine's clock minus the true time, in microseconds: above zero when our clock is
   * ahead. Null while chronyd follows no source, because its 0 then means nothing.
   */
  offsetUs: number | null
  /**
   * The true offset is at most this far from `offsetUs`, as long as the source itself is
   * right: root dispersion plus half the root delay. Null when `offsetUs` is.
   */
  errorUs: number | null
  /** The way to the reference clock and back, and what may have added up since the last look at it. */
  rootDelayUs: number
  rootDispersionUs: number
  /** The address of the server it follows. Null while there is none. */
  source: string | null
  /** Steps from a reference clock to this machine. One more than the source's own. 0 while there is none. */
  stratum: number
  synchronised: boolean
  /** When the source was last compared with, epoch ms. Null while never. */
  refTs: number | null
}

const VERSION = 6
const REQUEST = 1
const REPLY = 2
const ASK_TRACKING = 33
const TRACKING = 5
/** chronyd turns down a question that is shorter than its answer. */
export const SIZE = 104
const NOT_SYNCHRONISED = 3
const IPV4 = 1
const IPV6 = 2
const MICRO = 1_000_000

/** The question, with a number of its own that comes back in the answer. */
export function trackingRequest(sequence: number): Buffer {
  const request = Buffer.alloc(SIZE)
  request.writeUInt8(VERSION, 0)
  request.writeUInt8(REQUEST, 1)
  request.writeUInt16BE(ASK_TRACKING, 4)
  request.writeUInt32BE(sequence, 8)
  return request
}

/** chrony's own floating-point number: 7 bits of exponent and 25 of coefficient, both with a sign. */
function readFloat(from: Buffer, at: number): number {
  const bits = from.readInt32BE(at)
  return ((bits << 7) >> 7) * 2 ** ((bits >> 25) - 25)
}

/** A billionth of a second is finer than anything here is known. */
const micros = (seconds: number): number =>
  Math.round(seconds * MICRO * 1_000) / 1_000

function readSource(reply: Buffer, at: number): string | null {
  const family = reply.readUInt16BE(at + 16)
  if (family === IPV4) return [...reply.subarray(at, at + 4)].join(".")
  if (family !== IPV6) return null
  const parts = Array.from({ length: 8 }, (_, i) =>
    reply.readUInt16BE(at + 2 * i).toString(16)
  )
  return parts.join(":")
}

/** Reads chronyd's answer. Throws when it is not the answer to question number `sequence`. */
export function readTracking(reply: Buffer, sequence: number): Tracking {
  if (
    reply.length < SIZE ||
    reply.readUInt8(0) !== VERSION ||
    reply.readUInt8(1) !== REPLY ||
    reply.readUInt32BE(16) !== sequence
  )
    throw new Error("chronyd sent something that is not an answer")
  const status = reply.readUInt16BE(8)
  if (status !== 0 || reply.readUInt16BE(6) !== TRACKING)
    throw new Error(`chronyd turned the question down with status ${status}`)
  const synchronised = reply.readUInt16BE(54) !== NOT_SYNCHRONISED
  // Seconds in two halves of 32 bits, then nanoseconds.
  const refTs =
    (reply.readUInt32BE(56) * 2 ** 32 + reply.readUInt32BE(60)) * 1_000 +
    reply.readUInt32BE(64) / 1_000_000
  const rootDelay = readFloat(reply, 92)
  const rootDispersion = readFloat(reply, 96)
  return {
    // chronyd gives the correction that is still to be made, so the sign turns.
    offsetUs: synchronised ? micros(0 - readFloat(reply, 68)) : null,
    errorUs: synchronised ? micros(rootDispersion + rootDelay / 2) : null,
    rootDelayUs: micros(rootDelay),
    rootDispersionUs: micros(rootDispersion),
    source: readSource(reply, 32),
    stratum: reply.readUInt16BE(52),
    synchronised,
    refTs: refTs === 0 ? null : Math.round(refTs),
  }
}

/** Asks once. Rejects when no answer comes within `timeoutMs`, and at once when nobody listens. */
export function askChrony({
  port = 323,
  timeoutMs = 1_000,
  sequence = 1,
} = {}): Promise<Tracking> {
  return new Promise((resolve, reject) => {
    const socket = createSocket("udp4")
    let over = false
    const end = (settle: () => void): void => {
      if (over) return
      over = true
      clearTimeout(timer)
      socket.close()
      settle()
    }
    const fail = (why: string): void => {
      end(() => {
        reject(new Error(why))
      })
    }
    const timer = setTimeout(() => {
      fail(`chronyd did not answer within ${timeoutMs} ms`)
    }, timeoutMs)
    socket.on("error", (error) => {
      fail(`chronyd cannot be asked: ${error.message}`)
    })
    socket.on("message", (reply) => {
      end(() => {
        try {
          resolve(readTracking(reply, sequence))
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    })
    // Connected, so that the system says at once when nobody listens there.
    socket.connect(port, "127.0.0.1", () => {
      socket.send(trackingRequest(sequence))
    })
  })
}
