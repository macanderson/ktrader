/**
 * Proves that an API key works, end to end, from wherever this runs: a signed
 * request, the live socket, and each data channel ktrader needs. Reports facts
 * about the connection only: no key, no balance and no market data. Server only.
 */
import { WebSocket } from "ws"

import { authHeaders, SOCKET_SIGN_PATH } from "./sign"
import type { KalshiCredentials } from "./sign"

const REST_ORIGIN = "https://api.elections.kalshi.com"
const SOCKET_URL = "wss://external-api-ws.kalshi.com/trade-api/ws/v2"

/** The licensed Bitcoin index. Not every account is allowed to read it. */
const INDEX_CHANNEL = "cfbenchmarks_value"

export interface ConnectionReport {
  signedRequest: {
    ok: boolean
    status: number | null
    ms: number
    tier: string | null
    error: string | null
  }
  /** Null when Kalshi did not say. */
  permissions: string[] | null
  socket: {
    connected: boolean
    status: number | null
    handshakeMs: number | null
    error: string | null
    /** Middle and worst delay between Kalshi sending a message and us having it. */
    delayMs: { median: number; worst: number; n: number } | null
  }
  channels: Record<
    string,
    { allowed: boolean | null; messages: number; error: string | null }
  >
}

interface SocketMessage {
  id?: number
  type?: string
  sending_ts_ms?: number
  msg?: {
    channel?: string
    code?: number
    msg?: string
    market_ticker?: string
  }
}

async function signedGet(
  credentials: KalshiCredentials,
  path: string
): Promise<{ status: number; body: unknown }> {
  const response = await fetch(REST_ORIGIN + path, {
    headers: {
      accept: "application/json",
      ...authHeaders(credentials, "GET", path),
    },
    signal: AbortSignal.timeout(8_000),
    cache: "no-store",
  })
  const text = await response.text()
  try {
    return { status: response.status, body: JSON.parse(text) as unknown }
  } catch {
    return { status: response.status, body: null }
  }
}

function field(body: unknown, name: string): unknown {
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)[name]
    : undefined
}

/** Kalshi's own error text, which never repeats what was sent. */
function reason(body: unknown): string | null {
  const error = field(body, "error")
  const text =
    field(error, "message") ??
    field(error, "code") ??
    field(body, "message") ??
    error
  return typeof text === "string" ? text.slice(0, 200) : null
}

const message = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).slice(0, 200)

async function currentMarkets(): Promise<string[]> {
  const response = await fetch(
    `${REST_ORIGIN}/trade-api/v2/markets?series_ticker=KXBTC15M&status=open&limit=3`,
    {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
      cache: "no-store",
    }
  )
  const markets = field(await response.json(), "markets")
  return Array.isArray(markets)
    ? markets
        .map((market) => field(market, "ticker"))
        .filter((ticker) => typeof ticker === "string")
    : []
}

/** Opens the socket, asks for every channel and listens for `listenMs`. */
function checkSocket(
  credentials: KalshiCredentials,
  tickers: string[],
  listenMs: number,
  report: ConnectionReport
): Promise<void> {
  const requests = [
    ...(tickers.length > 0
      ? [
          {
            channel: "ticker",
            params: { market_tickers: tickers, send_initial_snapshot: true },
          },
          { channel: "trade", params: { market_tickers: tickers } },
          {
            channel: "orderbook_delta",
            params: { market_tickers: tickers, use_yes_price: true },
          },
        ]
      : []),
    { channel: "market_lifecycle_v2", params: {} },
    { channel: INDEX_CHANNEL, params: { index_ids: ["BRTI"] } },
  ]
  for (const { channel } of requests)
    report.channels[channel] = { allowed: null, messages: 0, error: null }

  const channelOf = (type: string): string =>
    type === "orderbook_snapshot"
      ? "orderbook_delta"
      : type.startsWith("market_lifecycle")
        ? "market_lifecycle_v2"
        : type
  const delays: number[] = []
  const started = Date.now()

  return new Promise((resolve) => {
    const socket = new WebSocket(SOCKET_URL, {
      headers: authHeaders(credentials, "GET", SOCKET_SIGN_PATH, started),
      handshakeTimeout: 8_000,
    })
    let timer: NodeJS.Timeout | undefined
    const finish = (): void => {
      clearTimeout(timer)
      socket.terminate()
      if (delays.length > 0) {
        delays.sort((a, b) => a - b)
        const median = delays[Math.floor(delays.length / 2)] ?? 0
        report.socket.delayMs = {
          median,
          worst: delays.at(-1) ?? median,
          n: delays.length,
        }
      }
      resolve()
    }

    socket.on("open", () => {
      report.socket.connected = true
      report.socket.handshakeMs = Date.now() - started
      requests.forEach(({ channel, params }, index) => {
        socket.send(
          JSON.stringify({
            id: index + 1,
            cmd: "subscribe",
            params: { channels: [channel], ...params },
          })
        )
      })
      timer = setTimeout(finish, listenMs)
    })
    socket.on("unexpected-response", (_request, response) => {
      report.socket.status = response.statusCode ?? null
      const chunks: Buffer[] = []
      response.on("data", (chunk: Buffer) => chunks.push(chunk))
      response.on("end", () => {
        try {
          report.socket.error = reason(
            JSON.parse(Buffer.concat(chunks).toString("utf8"))
          )
        } catch {
          report.socket.error = "Kalshi refused the connection."
        }
        finish()
      })
    })
    socket.on("error", (error) => {
      report.socket.error ??= message(error)
      finish()
    })
    socket.on("message", (data: Buffer) => {
      const frame = JSON.parse(data.toString("utf8")) as SocketMessage
      if (frame.sending_ts_ms !== undefined)
        delays.push(Date.now() - frame.sending_ts_ms)
      if (frame.type === "subscribed") {
        const channel = report.channels[frame.msg?.channel ?? ""]
        if (channel) channel.allowed = true
      } else if (frame.type === "error") {
        const channel =
          report.channels[requests[(frame.id ?? 0) - 1]?.channel ?? ""]
        if (channel) {
          channel.allowed = false
          channel.error =
            `${frame.msg?.code ?? "?"}: ${frame.msg?.msg ?? "refused"}`.slice(
              0,
              200
            )
        }
      } else if (frame.type !== undefined) {
        const channel = report.channels[channelOf(frame.type)]
        if (channel) channel.messages += 1
      }
    })
  })
}

export async function checkConnection(
  credentials: KalshiCredentials,
  listenMs = 8_000
): Promise<ConnectionReport> {
  const report: ConnectionReport = {
    signedRequest: { ok: false, status: null, ms: 0, tier: null, error: null },
    permissions: null,
    socket: {
      connected: false,
      status: null,
      handshakeMs: null,
      error: null,
      delayMs: null,
    },
    channels: {},
  }
  const started = Date.now()
  try {
    const limits = await signedGet(credentials, "/trade-api/v2/account/limits")
    const tier = field(limits.body, "usage_tier")
    report.signedRequest = {
      ok: limits.status === 200,
      status: limits.status,
      ms: Date.now() - started,
      tier: typeof tier === "string" ? tier : null,
      error: limits.status === 200 ? null : reason(limits.body),
    }
    if (limits.status === 200) {
      const keys = field(
        (await signedGet(credentials, "/trade-api/v2/api_keys")).body,
        "api_keys"
      )
      const mine = (Array.isArray(keys) ? (keys as unknown[]) : []).find(
        (key) => field(key, "api_key_id") === credentials.keyId
      )
      const scopes = field(mine, "scopes")
      report.permissions = Array.isArray(scopes)
        ? scopes.filter((scope) => typeof scope === "string")
        : null
    }
  } catch (error) {
    report.signedRequest.error = message(error)
  }
  const tickers = await currentMarkets().catch(() => [])
  await checkSocket(credentials, tickers, listenMs, report)
  return report
}
