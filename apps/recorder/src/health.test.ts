import { readdirSync, readFileSync } from "node:fs"
import { request } from "node:http"
import { networkInterfaces } from "node:os"
import { join } from "node:path"

import { afterEach, describe, expect, it } from "vitest"

import { serveHealth, writeHealth } from "./health"
import type { Health, HealthServer } from "./health"
import { cleanFolders, tempFolder } from "./testing/files"

const T = Date.parse("2027-01-05T17:00:00Z")

const health = (change: Partial<Health> = {}): Health => ({
  ok: true,
  ts: T,
  startedTs: T - 60_000,
  recording: true,
  problems: [],
  warnings: [],
  notes: [],
  kalshi: { connected: true, markets: 12, lastTs: T - 40, delayMs: 35 },
  index: { BTC: T - 500 },
  spot: { "kraken:BTC": T - 100 },
  disk: { freeMb: 9_000 },
  copies: { waiting: { primary: 0, second: 2 }, unpacked: 0, problems: [] },
  nightly: null,
  ...change,
})

const servers: HealthServer[] = []
afterEach(async () => {
  cleanFolders()
  for (const server of servers.splice(0)) await server.close()
})

const ask = (
  port: number,
  path: string,
  method = "GET",
  host = "127.0.0.1"
): Promise<{ status: number; body: unknown; headers: object }> =>
  new Promise((resolve, reject) => {
    const call = request(
      { host, port, path, method, timeout: 500 },
      (answer) => {
        let text = ""
        answer.on("data", (part: Buffer) => (text += part.toString()))
        answer.on("end", () => {
          resolve({
            status: answer.statusCode ?? 0,
            body: JSON.parse(text) as unknown,
            headers: answer.headers,
          })
        })
      }
    )
    call.on("timeout", () => call.destroy(new Error("no answer")))
    call.on("error", reject)
    call.end()
  })

describe("the health file", () => {
  it("holds the whole state, and is replaced in one step", () => {
    const dir = tempFolder()
    const path = join(dir, "health.json")
    writeHealth(path, health())
    writeHealth(path, health({ ok: false, problems: ["The disk is full."] }))
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(
      health({ ok: false, problems: ["The disk is full."] })
    )
    expect(readdirSync(dir)).toEqual(["health.json"])
  })
})

describe("the health endpoint", () => {
  it("answers 200 with the state when all is well", async () => {
    const server = await serveHealth(0, health)
    servers.push(server)
    const answer = await ask(server.port, "/health")
    expect(answer.status).toBe(200)
    expect(answer.body).toEqual(health())
    expect(answer.headers).toMatchObject({
      "content-type": "application/json",
      "cache-control": "no-store",
    })
  })

  it("answers 503 when something is wrong, so a watchdog needs no parsing", async () => {
    let state = health()
    const server = await serveHealth(0, () => state)
    servers.push(server)
    expect((await ask(server.port, "/health?now")).status).toBe(200)
    state = health({ ok: false, problems: ["Kalshi is not connected."] })
    const answer = await ask(server.port, "/health")
    expect(answer.status).toBe(503)
    expect(answer.body).toMatchObject({
      problems: ["Kalshi is not connected."],
    })
  })

  it("offers nothing else", async () => {
    const server = await serveHealth(0, health)
    servers.push(server)
    expect(await ask(server.port, "/recordings")).toMatchObject({
      status: 404,
      body: { error: "Ask for /health." },
    })
    expect((await ask(server.port, "/health", "POST")).status).toBe(404)
  })

  it("listens on this machine only", async () => {
    const server = await serveHealth(0, health)
    servers.push(server)
    const outside = Object.values(networkInterfaces())
      .flat()
      .find((address) => address?.family === "IPv4" && !address.internal)
    // A machine without a network has no other address to try.
    if (!outside) return
    await expect(
      ask(server.port, "/health", "GET", outside.address)
    ).rejects.toThrow()
  })

  it("says so when its port is taken", async () => {
    const server = await serveHealth(0, health)
    servers.push(server)
    await expect(serveHealth(server.port, health)).rejects.toThrow("EADDRINUSE")
  })
})
