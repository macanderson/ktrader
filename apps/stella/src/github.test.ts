import { createVerify, generateKeyPairSync } from "node:crypto"
import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { expect, it } from "vitest"

import { openGitHub, proofOf } from "./github"

const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
})
const APP = {
  id: "77",
  key: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
}
const HOUR_MS = 60 * 60_000

function bench() {
  const clock = { ts: Date.UTC(2027, 0, 4) }
  const dir = path.join(mkdtempSync(path.join(tmpdir(), "gh-")), "gh")
  const asked: { url: string; by: string }[] = []
  const commands: string[][] = []
  let tokens = 0
  const github = openGitHub({
    dir,
    now: () => clock.ts,
    run: (file, args) => {
      commands.push([file, ...args])
      return Promise.resolve("")
    },
    fetch: (input, init) => {
      const url = (input as string).replace("https://api.github.com", "")
      asked.push({
        url,
        by: new Headers(init?.headers).get("authorization") ?? "",
      })
      const answers: Record<string, unknown> = {
        "/app": { slug: "stella-ktrader", name: "Stella" },
        "/app/installations": [{ id: 4 }],
        "/users/stella-ktrader%5Bbot%5D": { id: 99 },
        "/repos/a/b": { full_name: "a/b" },
      }
      if (url === "/app/installations/4/access_tokens")
        answers[url] = {
          token: `ghs_${(tokens += 1)}`,
          expires_at: new Date(clock.ts + HOUR_MS).toISOString(),
        }
      return Promise.resolve(
        answers[url]
          ? Response.json(answers[url])
          : new Response("{}", { status: 404 })
      )
    },
  })
  const hosts = path.join(dir, "hosts.yml")
  return { github, clock, asked, commands, hosts }
}

it("proves that it is the app, with a proof that ends within ten minutes", () => {
  const now = Date.UTC(2027, 0, 4)
  const [head = "", body = "", sign = ""] = proofOf(APP, now).split(".")
  expect(
    createVerify("RSA-SHA256")
      .update(`${head}.${body}`)
      .verify(publicKey, Buffer.from(sign, "base64url"))
  ).toBe(true)
  const said = JSON.parse(Buffer.from(body, "base64url").toString()) as {
    iss: string
    iat: number
    exp: number
  }
  expect(said.iss).toBe("77")
  expect(said.exp - now / 1000).toBeLessThanOrEqual(600)
  expect(said.iat).toBeLessThan(now / 1000)
})

it("signs gh and git in, and renews the token before it ends", async () => {
  const { github, clock, hosts, commands } = bench()
  expect(github.isSignedIn()).toBe(false)
  await github.refresh(APP)
  expect(github.isSignedIn()).toBe(true)
  expect(readFileSync(hosts, "utf8")).toContain("oauth_token: ghs_1\n")
  expect(statSync(hosts).mode & 0o007).toBe(0)
  expect(commands).toEqual([
    ["git", "config", "--global", "user.name", "Stella"],
    [
      "git",
      "config",
      "--global",
      "user.email",
      "99+stella-ktrader[bot]@users.noreply.github.com",
    ],
  ])
  clock.ts += HOUR_MS / 2
  await github.refresh(APP)
  expect(readFileSync(hosts, "utf8")).toContain("ghs_1")
  clock.ts += HOUR_MS / 4
  await github.refresh(APP)
  expect(readFileSync(hosts, "utf8")).toContain("ghs_2")
  clock.ts += HOUR_MS
  expect(github.isSignedIn()).toBe(false)
})

it("reads with the token of the installation, and tells what is not there from what failed", async () => {
  const { github, asked } = bench()
  await github.refresh(APP)
  expect(await github.get("/repos/a/b")).toEqual({ full_name: "a/b" })
  expect(asked.at(-1)?.by).toBe("Bearer ghs_1")
  expect(await github.get("/repos/a/none")).toBeNull()
})
