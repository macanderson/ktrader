import { createSocket } from "node:dgram"
import type { Socket } from "node:dgram"

import { afterEach, describe, expect, it } from "vitest"

import { askChrony, readTracking, SIZE, trackingRequest } from "./chrony"

/**
 * What chronyd 4.3 on the recorder's server answered on 2 January 2027. `chronyc -c tracking`
 * said at the same moment: 169.254.169.123, stratum 2, 1798855277.256849354, 0.000001310
 * (slow), root delay 0.000129766, root dispersion 0.000026914.
 */
const ANSWER = Buffer.from(
  "06020000002100050000000000000000123456780000000000000000a9fea97ba9fea97b0000000000000000000000000001000000020000000000006b385a6d0f4f35cadcafeca9dd23ffbadeb156720cbefb12f57ab499fc9ba090ea8811afe4e1b2990c80272a",
  "hex"
)
const NUMBER = 0x12345678

/** What chronyd says before it has found a source. */
function lost(): Buffer {
  const answer = Buffer.from(ANSWER)
  answer.fill(0, 28, 52) // No source
  answer.writeUInt16BE(0, 52)
  answer.writeUInt16BE(3, 54)
  answer.fill(0, 56, 72)
  return answer
}

const sockets: Socket[] = []
afterEach(() => {
  for (const socket of sockets.splice(0)) socket.close()
})

/** Stands in for chronyd on a port of its own. */
async function chronyd(reply: (request: Buffer) => Buffer | null) {
  const socket = createSocket("udp4")
  sockets.push(socket)
  socket.on("message", (request, from) => {
    const answer = reply(request)
    if (answer) socket.send(answer, from.port, from.address)
  })
  await new Promise<void>((resolve) => {
    socket.bind(0, "127.0.0.1", resolve)
  })
  return socket.address().port
}

describe("chronyd's answer", () => {
  it("reads what chronyc reads, with our clock's error the other way round", () => {
    const tracking = readTracking(ANSWER, NUMBER)
    expect(tracking).toEqual({
      // chronyc: 1.31 microseconds slow. So our clock is behind, which is below zero.
      offsetUs: -1.311,
      errorUs: 91.788,
      rootDelayUs: 129.766,
      rootDispersionUs: 26.905,
      source: "169.254.169.123",
      stratum: 2,
      synchronised: true,
      refTs: 1_798_855_277_257,
    })
  })

  it("gives no offset while chronyd follows nothing, though its answer says 0", () => {
    expect(readTracking(lost(), NUMBER)).toMatchObject({
      offsetUs: null,
      errorUs: null,
      source: null,
      stratum: 0,
      synchronised: false,
      refTs: null,
    })
  })

  it("does not take anything else for an answer", () => {
    expect(() => readTracking(ANSWER, 7)).toThrow("not an answer")
    expect(() => readTracking(ANSWER.subarray(0, 60), NUMBER)).toThrow()
    const refused = Buffer.from(ANSWER)
    refused.writeUInt16BE(2, 8)
    expect(() => readTracking(refused, NUMBER)).toThrow("status 2")
  })

  it("asks a question that is as long as the answer, because chronyd ignores a shorter one", () => {
    expect(trackingRequest(NUMBER)).toHaveLength(SIZE)
  })
})

describe("asking chronyd", () => {
  it("gets the answer to its own question", async () => {
    const port = await chronyd((request) => {
      const answer = Buffer.from(ANSWER)
      request.copy(answer, 16, 8, 12)
      return answer
    })
    const tracking = await askChrony({ port, sequence: 99 })
    expect(tracking.offsetUs).toBe(-1.311)
  })

  it("says so when it gets no answer, and when nobody is there", async () => {
    const port = await chronyd(() => null)
    await expect(askChrony({ port, timeoutMs: 30 })).rejects.toThrow(
      "did not answer within 30 ms"
    )
    await new Promise<void>((resolve) => {
      sockets.pop()?.close(resolve)
    })
    await expect(askChrony({ port })).rejects.toThrow("cannot be asked")
  })
})
