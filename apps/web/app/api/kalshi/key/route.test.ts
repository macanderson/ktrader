/** The door of `/api/kalshi/key`: who may knock, and that no refusal or log line holds what was sent. */
import { generateKeyPairSync } from "node:crypto"

import type * as Db from "@ktrader/db"
import { type DocumentStore, memoryStore, type Viewer } from "@ktrader/db"
import { afterEach, beforeEach, expect, it, vi } from "vitest"

import { GET, POST } from "./route"

const { getViewer, getDocuments } = vi.hoisted(() => ({
  getViewer: vi.fn<typeof Db.getViewer>(),
  getDocuments: vi.fn<typeof Db.getDocuments>(),
}))
vi.mock("next/server", () => ({ connection: () => Promise.resolve() }))
vi.mock("next/headers", () => ({
  cookies: () => Promise.reject(new Error("No test reads a cookie.")),
}))
vi.mock("@ktrader/db", async (original) => ({
  ...(await original<typeof Db>()),
  getViewer,
  getDocuments,
  getDb: () => Promise.resolve(null),
}))

const owner: Viewer = { userId: "owner", role: "owner" }
// Made for this run alone. It opens nothing.
const pem = generateKeyPairSync("ed25519")
  .privateKey.export({ format: "pem", type: "pkcs8" })
  .toString()
const SECRET = pem.split("\n")[1] ?? ""
const GIVEN = {
  ...{ keyId: "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d" },
  ...{ privateKey: pem, publicKey: "" },
}

let store: DocumentStore
const logged: string[] = []
const kalshi = vi.fn<typeof fetch>()
beforeEach(() => {
  store = { ...memoryStore(), kind: "blob" }
  logged.length = 0
  for (const name of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, name).mockImplementation((...lines) => {
      logged.push(lines.map(String).join(" "))
    })
  vi.stubEnv("OWNER_LOCK", "off")
  vi.stubEnv("OWNER_ACCESS_KEY", "")
  vi.stubEnv("VAULT_PUBLIC_KEY", "")
  vi.stubGlobal("fetch", kalshi)
  kalshi.mockReset()
  getViewer.mockResolvedValue(owner)
  getDocuments.mockImplementation(() => store)
})
afterEach(() => {
  expect(logged.join("\n")).not.toContain(SECRET)
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const send = (
  body: unknown,
  {
    from = "same-origin",
    address = "https://ktrader.test",
  }: { from?: string | null; address?: string } = {}
): Promise<Response> =>
  Promise.resolve(
    POST(
      new Request(`${address}/api/kalshi/key`, {
        method: "POST",
        headers: from === null ? {} : { "sec-fetch-site": from },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    )
  )
async function refused(
  answer: Promise<Response>,
  status: number,
  reason?: string
): Promise<void> {
  const got = await answer
  const text = await got.text()
  expect(got.status, text).toBe(status)
  if (reason) expect(text).toContain(`"reason":"${reason}"`)
  expect(text).not.toContain(SECRET)
}

it("takes a key from ktrader's own page alone, and not from an agent or another site", async () => {
  // No browser sent the first: a script, a terminal or an agent did.
  for (const from of [null, "cross-site", "same-site"])
    for (const kind of ["check", "save", "remove"])
      await refused(send({ kind, ...GIVEN }, { from }), 403)
  expect(kalshi).not.toHaveBeenCalled()
})

it("takes no key that came in the open", async () => {
  await refused(
    send({ kind: "save", ...GIVEN }, { address: "http://ktrader.test" }),
    ...([403, "not_encrypted"] as const)
  )
  expect(kalshi).not.toHaveBeenCalled()
})

it("repeats nothing of a request that it cannot read", async () => {
  for (const body of [
    `{"kind":"save","privateKey":"${SECRET}`,
    `${SECRET}`,
    { kind: "save", privateKey: pem },
    { kind: "save", ...GIVEN, privateKey: SECRET.repeat(200) },
    { kind: "sell", ...GIVEN },
  ])
    await refused(send(body), 400)
})

it("logs nothing of a key when the work fails in a way nobody foresaw", async () => {
  kalshi.mockRejectedValue(new Error(`socket closed while sending ${SECRET}`))
  await refused(send({ kind: "check", ...GIVEN }), 503, "not_checked")
})

it("keeps nothing of a key in the documents, and sends none back", async () => {
  kalshi.mockResolvedValue(
    Response.json({ api_keys: [{ api_key_id: GIVEN.keyId, scopes: ["read"] }] })
  )
  const answer = await send({ kind: "check", ...GIVEN })
  const text = await answer.text()
  expect(answer.status, text).toBe(200)
  expect(JSON.parse(text)).toMatchObject({
    ...{ checked: { type: "ed25519", hint: "1a2b…5c6d", trades: false } },
  })
  expect(text).not.toContain(SECRET)
  expect(text).not.toContain(GIVEN.keyId)
  const { documents } = await store.list("", null)
  for (const { name } of documents)
    expect(
      new TextDecoder().decode((await store.read(name))?.body)
    ).not.toContain(SECRET)
})

it("asks Kalshi only so often", async () => {
  kalshi.mockRejectedValue(new TypeError("fetch failed"))
  for (let n = 0; n < 10; n++)
    await refused(send({ kind: "check", ...GIVEN }), 503)
  await refused(send({ kind: "check", ...GIVEN }), 429)
  expect(kalshi).toHaveBeenCalledTimes(10)
})

it("says what a server without a database and without a lock cannot do", async () => {
  const answer = await GET(new Request("https://ktrader.test/api/kalshi/key"))
  expect(await answer.json()).toEqual({
    ...{ key: null, lacks: "database" },
    ...{ lockSetting: "VAULT_PUBLIC_KEY", usesServerKey: false },
  })
})
