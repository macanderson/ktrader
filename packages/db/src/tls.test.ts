/**
 * The connection to our own Postgres, whose certificate comes from a private authority.
 * The real driver talks to a small stand-in for the server over real TLS. OpenSSL makes the
 * authority and the certificates anew for every run, so no key is in the repository.
 */
import { execFile, execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer, type AddressInfo, type Server } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { TLSSocket } from "node:tls"
import { promisify } from "node:util"

import { Client } from "pg"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { connectionTo } from "./client"

let folder = ""
const file = (name: string): string => join(folder, name)
const openssl = (...args: string[]): void => {
  execFileSync("openssl", args, { cwd: folder, stdio: "pipe" })
}

/** A private authority: `<name>.pem` and its key. */
function makeAuthority(name: string): void {
  openssl(
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
    ...["-subj", `/CN=${name}`, "-keyout", `${name}.key`, "-out", `${name}.pem`]
  )
}

/** A server's certificate from that authority. `names` is what it is good for. */
function makeCertificate(name: string, authority: string, names: string): void {
  writeFileSync(file(`${name}.ext`), `subjectAltName=${names}\n`)
  openssl(
    ...["req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=postgres"],
    ...["-keyout", `${name}.key`, "-out", `${name}.csr`]
  )
  openssl(
    ...["x509", "-req", "-days", "2", "-in", `${name}.csr`],
    ...["-CA", `${authority}.pem`, "-CAkey", `${authority}.key`],
    ...["-set_serial", String(Date.now()), "-extfile", `${name}.ext`],
    ...["-out", `${name}.crt`]
  )
}

const run = promisify(execFile)
/** A program of its own that connects to `URL` and says how that went. */
const REACH = `
  import pg from "pg"
  const client = new pg.Client({ connectionString: process.env.URL })
  client.on("error", () => undefined)
  await client.connect().then(
    () => console.log("connected"),
    (error) => console.log(error.code ?? error.message)
  )
  process.exit()
`

const servers: Server[] = []
/** How many clients got as far as sending their name and password. */
let welcomed = 0

/** One message of Postgres's protocol. */
const message = (type: string, body: Buffer): Buffer => {
  const length = Buffer.alloc(4)
  length.writeInt32BE(body.length + 4)
  return Buffer.concat([Buffer.from(type), length, body])
}
const HELLO = Buffer.concat([
  // Signed in, and ready for a query.
  message("R", Buffer.alloc(4)),
  message("Z", Buffer.from("I")),
])

/** Postgres as far as a client needs it to sign in over TLS. Answers with its port. */
async function serve(certificate: string): Promise<number> {
  const server = createServer((socket) => {
    socket.on("error", () => undefined)
    // The first message asks for TLS. "S" says yes.
    socket.once("data", () => {
      const secure = new TLSSocket(socket, {
        isServer: true,
        key: readFileSync(file(`${certificate}.key`)),
        cert: readFileSync(file(`${certificate}.crt`)),
      })
      secure.on("error", () => undefined)
      secure.once("data", () => {
        welcomed += 1
        secure.write(HELLO)
      })
      socket.write("S")
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  )
  return (server.address() as AddressInfo).port
}

async function connect(url: string, authority?: string): Promise<void> {
  const client = new Client({
    ...connectionTo(url, authority),
    connectionTimeoutMillis: 20_000,
  })
  client.on("error", () => undefined)
  try {
    await client.connect()
  } finally {
    // The stand-in never says goodbye, so nobody waits for it.
    void client.end().catch(() => undefined)
  }
}

let right = 0
let otherName = 0
const at = (port: number, query: string, host = "localhost"): string =>
  `postgres://app:made-up@${host}:${port}/ktrader?${query}`
const trusting = (authority: string): string =>
  `sslmode=verify-full&sslrootcert=${encodeURIComponent(file(`${authority}.pem`))}`

beforeAll(async () => {
  folder = mkdtempSync(join(tmpdir(), "ktrader-tls-"))
  makeAuthority("ours")
  makeAuthority("theirs")
  makeCertificate("right", "ours", "DNS:localhost,IP:127.0.0.1")
  makeCertificate("other-name", "ours", "DNS:db.ktrader.test")
  right = await serve("right")
  otherName = await serve("other-name")
})
afterAll(() => {
  for (const server of servers) server.close()
  rmSync(folder, { recursive: true, force: true })
})

describe("a Postgres with a certificate of a private authority", () => {
  it("is reached with that authority's certificate in sslrootcert", async () => {
    const before = welcomed
    await connect(at(right, trusting("ours")))
    await connect(at(right, trusting("ours"), "127.0.0.1"))
    expect(welcomed).toBe(before + 2)
  })

  it("is checked just as strictly when the address only says require", async () => {
    const query = trusting("ours").replace("verify-full", "require")
    await connect(at(right, query))
    await expect(connect(at(otherName, query))).rejects.toMatchObject({
      code: "ERR_TLS_CERT_ALTNAME_INVALID",
    })
  })

  it("is refused under a name that its certificate does not have", async () => {
    const before = welcomed
    await expect(
      connect(at(otherName, trusting("ours")))
    ).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" })
    // Before the name and the password were sent.
    expect(welcomed).toBe(before)
  })

  it("is refused without the authority, and with another one", async () => {
    const before = welcomed
    for (const query of ["sslmode=verify-full", trusting("theirs")])
      await expect(connect(at(right, query)), query).rejects.toThrow(
        /certificate/
      )
    expect(welcomed).toBe(before)
  })

  it("is reached with the certificate itself in DATABASE_CA, and checked as strictly", async () => {
    const pem = readFileSync(file("ours.pem"), "utf8")
    const inOneLine = Buffer.from(pem).toString("base64")
    const before = welcomed
    for (const authority of [pem, inOneLine])
      for (const query of ["sslmode=verify-full", "sslmode=disable", ""])
        await connect(at(right, query), authority)
    expect(welcomed).toBe(before + 6)

    await expect(
      connect(at(otherName, "sslmode=require"), pem)
    ).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" })
    const theirs = readFileSync(file("theirs.pem"), "utf8")
    await expect(connect(at(right, ""), theirs)).rejects.toThrow(/certificate/)
    await expect(connect(at(right, ""), "not a certificate")).rejects.toThrow(
      "DATABASE_CA"
    )
    expect(welcomed).toBe(before + 6)
  })

  it("is also reached with NODE_EXTRA_CA_CERTS, which Node only reads as it starts", async () => {
    const reach = async (port: number, authority: string): Promise<string> => {
      const { stdout } = await run(
        process.execPath,
        ["--input-type=module", "--eval", REACH],
        {
          cwd: import.meta.dirname,
          env: {
            URL: at(port, "sslmode=verify-full"),
            NODE_EXTRA_CA_CERTS: file(`${authority}.pem`),
          },
        }
      )
      return stdout.trim()
    }
    expect(await reach(right, "ours")).toBe("connected")
    expect(await reach(otherName, "ours")).toBe("ERR_TLS_CERT_ALTNAME_INVALID")
    expect(await reach(right, "theirs")).toMatch(/CERT|SIGNATURE/)
  })
})
