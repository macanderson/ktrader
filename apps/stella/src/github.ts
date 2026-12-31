/**
 * Stella's sign-in to GitHub: an app of its own, which reaches only the repositories that it
 * was installed on. A token of a person would not do: GitHub's fine-grained ones cannot read
 * CI, and the others reach everything that the person can.
 *
 * GitHub gives such an app tokens that end after an hour. `gh` and git read the newest from
 * a file, so that a turn which runs longer than its token goes on.
 */
import { createSign } from "node:crypto"
import { mkdir, rename, writeFile } from "node:fs/promises"
import path from "node:path"

import type { Command } from "./command"
import type { Secrets } from "./secrets"

const API = "https://api.github.com"
/** A token is replaced when it has less than this left. */
const FRESH_MS = 20 * 60_000
const ANSWER_MS = 20_000

export type App = NonNullable<Secrets["app"]>

export interface GitHub {
  /** Signs in, or renews the sign-in when it soon ends. */
  refresh(app: App): Promise<void>
  isSignedIn(): boolean
  /** One answer of GitHub's API. Null when there is no such thing. */
  get<T>(address: string): Promise<T | null>
}

const part = (value: object | Buffer): string =>
  (Buffer.isBuffer(value)
    ? value
    : Buffer.from(JSON.stringify(value))
  ).toString("base64url")

/** What an app proves itself with. GitHub takes one that lives for 10 minutes at the most. */
export function proofOf({ id, key }: App, now: number): string {
  const seconds = Math.floor(now / 1000)
  // A minute back, for a clock that is a little ahead of GitHub's.
  const said = `${part({ alg: "RS256", typ: "JWT" })}.${part({ iat: seconds - 60, exp: seconds + 540, iss: id })}`
  return `${said}.${part(createSign("RSA-SHA256").update(said).sign(key))}`
}

export function openGitHub({
  dir,
  run,
  now,
  fetch: send = fetch,
}: {
  /** `GH_CONFIG_DIR` of every session. In memory, not on the disk. */
  dir: string
  run: Command
  now: () => number
  fetch?: typeof fetch
}): GitHub {
  let signedIn: { token: string; until: number; app: string } | null = null
  let named: string | null = null

  async function ask<T>(
    address: string,
    token: string,
    method: "GET" | "POST" = "GET"
  ): Promise<T | null> {
    const answer = await send(`${API}${address}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization: `Bearer ${token}`,
        "user-agent": "stella-server",
        "x-github-api-version": "2022-11-28",
      },
      signal: AbortSignal.timeout(ANSWER_MS),
    })
    if (answer.ok) return (await answer.json()) as T
    await answer.body?.cancel()
    if (answer.status === 404) return null
    throw new Error(`GitHub answered ${answer.status} to ${address}.`)
  }

  /** So that commits carry the app's own name and picture. */
  async function name(proof: string, token: string): Promise<void> {
    const app = await ask<{ slug: string; name: string }>("/app", proof)
    if (app === null) throw new Error("GitHub does not know this app.")
    if (named === app.slug) return
    const bot = `${app.slug}[bot]`
    const user = await ask<{ id: number }>(
      `/users/${encodeURIComponent(bot)}`,
      token
    )
    const git = (key: string, value: string) =>
      run("git", ["config", "--global", key, value])
    await git("user.name", app.name)
    await git(
      "user.email",
      `${user ? `${user.id}+` : ""}${bot}@users.noreply.github.com`
    )
    named = app.slug
  }

  /** The group is that of the sessions' user, who may read it and not write it. */
  async function write(token: string): Promise<void> {
    await mkdir(dir, { recursive: true, mode: 0o750 })
    // Without a version, gh asks who the user is, and an app's token may not ask that.
    await writeFile(path.join(dir, "config.yml"), 'version: "1"\n', {
      mode: 0o640,
    })
    // Moved into place, so that nobody reads half a file.
    const next = path.join(dir, "hosts.yml.next")
    await writeFile(
      next,
      `github.com:\n    oauth_token: ${token}\n    git_protocol: https\n`,
      { mode: 0o640 }
    )
    await rename(next, path.join(dir, "hosts.yml"))
  }

  return {
    async refresh(app) {
      if (signedIn?.app === app.id && signedIn.until - now() > FRESH_MS) return
      const proof = proofOf(app, now())
      const places = await ask<{ id: number }[]>("/app/installations", proof)
      const place = places?.[0]
      if (!place)
        throw new Error("The GitHub App is not installed on any account yet.")
      const given = await ask<{ token: string; expires_at: string }>(
        `/app/installations/${place.id}/access_tokens`,
        proof,
        "POST"
      )
      if (!given) throw new Error("GitHub gave the app no token.")
      await write(given.token)
      await name(proof, given.token)
      signedIn = {
        token: given.token,
        until: Date.parse(given.expires_at),
        app: app.id,
      }
    },
    isSignedIn: () => signedIn !== null && signedIn.until > now(),
    get<T>(address: string) {
      if (signedIn === null) throw new Error("There is no sign-in to GitHub.")
      return ask<T>(address, signedIn.token)
    },
  }
}
