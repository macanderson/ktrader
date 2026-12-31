import { createServer, type RequestListener } from "node:http"
import type { AddressInfo } from "node:net"

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest"

import { EXIT, run } from "./run"
import { BrokeOff, send } from "./send"

const POST = { method: "POST", headers: {}, body: '{"a":1}' } as const

/** A web app of a test. Its address, and what it was asked for. */
async function site(answer: RequestListener) {
  const asked: string[] = []
  const server = createServer((request, response) => {
    asked.push(`${request.method} ${request.url}`)
    answer(request, response)
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  onTestFinished(() => {
    server.closeAllConnections()
    server.close()
  })
  const { port } = server.address() as AddressInfo
  return { url: new URL(`http://127.0.0.1:${port}/api`), asked, server }
}

afterEach(() => vi.useRealTimers())

describe("a request of the command line", () => {
  it("is waited for as long as a function of the web app runs", async () => {
    let arrived = (): void => undefined
    let answer = (): void => undefined
    const isThere = new Promise<void>((resolve) => (arrived = resolve))
    const { url } = await site((_, response) => {
      answer = () => response.end('{"value":1}')
      arrived()
    })
    // The clock that `fetch` gives up by. It would, after 300 seconds of these.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    const said = send(url, POST)
    await isThere
    await vi.advanceTimersByTimeAsync(800_000)
    answer()
    expect(await (await said).json()).toEqual({ value: 1 })
  })

  it("carries what it was given, and gives back the status and the body", async () => {
    let body = ""
    const { url, asked } = await site((request, response) => {
      request.on("data", (part) => (body += String(part)))
      request.on("end", () =>
        response
          .writeHead(422)
          .end(JSON.stringify({ token: request.headers.authorization }))
      )
    })
    const headers = { Authorization: "Bearer token" }
    const said = await send(url, { ...POST, headers })
    expect([said.ok, said.status]).toEqual([false, 422])
    expect(await said.json()).toEqual({ token: "Bearer token" })
    expect([asked, body]).toEqual([["POST /api"], POST.body])
  })

  it("does not follow a redirect, which could carry the token to somewhere else", async () => {
    const { url, asked } = await site((_, response) =>
      response.writeHead(307, { Location: "/elsewhere" }).end()
    )
    expect((await send(url, POST)).status).toBe(307)
    expect(asked).toEqual(["POST /api"])
  })

  it("tells one that went out and got no whole answer from one that never went out", async () => {
    const { url: dropped } = await site((request) => request.socket.destroy())
    await expect(send(dropped, POST)).rejects.toThrow(BrokeOff)
    const { url: half } = await site((_, response) => {
      response.writeHead(200, { "Content-Length": 100 })
      response.write("{", () => response.destroy())
    })
    await expect(send(half, POST)).rejects.toThrow(BrokeOff)
    const { url: silent } = await site(() => undefined)
    await expect(send(silent, POST, 50)).rejects.toThrow(BrokeOff)

    const { url: gone, server } = await site(() => undefined)
    await new Promise((resolve) => server.close(resolve))
    const refused = await send(gone, POST).catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: "ECONNREFUSED" })
    expect(refused).not.toBeInstanceOf(BrokeOff)
  })
})

describe("ktrader without an answer", () => {
  const LIST = {
    capabilities: [
      { name: "bot_start", title: "Start", description: "It.", input: {} },
    ],
  }
  const errorsAt = async (url: URL): Promise<string> => {
    const err: string[] = []
    const code = await run(["bot_start"], {
      home: "/nowhere",
      isTerminal: false,
      env: { KTRADER_URL: url.href },
      send,
      out: () => undefined,
      err: (text) => err.push(text),
    })
    expect(code).toBe(EXIT.failed)
    return err.join("\n")
  }

  it("does not call a command that broke off a matter of the network, and says to look first", async () => {
    const { url } = await site((request, response) =>
      request.method === "GET"
        ? response.end(JSON.stringify(LIST))
        : request.socket.destroy()
    )
    const said = await errorsAt(url)
    expect(said).toMatch(/can still be at work there, or done/)
    expect(said).toMatch(/Look before you give it again/)
    expect(said).not.toMatch(/has to allow/)
  })

  it("says that the network has to allow a host that it cannot reach", async () => {
    const { url, server } = await site(() => undefined)
    await new Promise((resolve) => server.close(resolve))
    expect(await errorsAt(url)).toMatch(/has to allow this host/)
  })
})
