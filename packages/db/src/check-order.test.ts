import { execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { type Entry, orderProblem } from "../scripts/check-order"

const INIT: Entry = { tag: "0000_init", when: 100 }
const A: Entry = { tag: "0001_a", when: 200 }
const B: Entry = { tag: "0001_b", when: 300 }

describe("orderProblem", () => {
  it("lets through a new migration that is the newest, and no new one", () => {
    expect(orderProblem([INIT], [INIT])).toBe(null)
    expect(orderProblem([INIT, A], [INIT, A, B])).toBe(null)
    expect(orderProblem([INIT, B], [INIT])).toBe(null)
  })

  it("names one that is dated earlier than the newest on the main branch", () => {
    expect(orderProblem([INIT, B], [INIT, A])).toContain("0001_a")
    expect(orderProblem([INIT, B], [INIT, A, B])).toContain("0001_a")
    expect(orderProblem([INIT, B], [INIT, B, A])).toContain("0001_a")
    expect(orderProblem([INIT, B], [INIT, { ...A, when: 300 }])).toContain(
      "0001_a"
    )
  })

  it("names one that is out of order in its own list, or got another date", () => {
    expect(orderProblem([INIT], [INIT, B, A])).toContain("0001_a")
    expect(orderProblem([INIT, A], [INIT, { ...A, when: 250 }])).toContain(
      "0001_a"
    )
  })
})

describe("the command", () => {
  const SCRIPT = fileURLToPath(
    new URL("../scripts/check-order.ts", import.meta.url)
  )
  let repository: string
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd: repository, stdio: "pipe" }
    )
  const write = (entries: Entry[], text = "select 1;") => {
    const folder = join(repository, "packages/db/migrations")
    mkdirSync(join(folder, "meta"), { recursive: true })
    writeFileSync(
      join(folder, "meta/_journal.json"),
      JSON.stringify({ entries })
    )
    for (const { tag } of entries)
      writeFileSync(join(folder, `${tag}.sql`), text)
  }
  /** With the Node that runs the tests and nothing else: no loader, no packages. */
  const run = (...args: string[]) => {
    const { status, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], {
      cwd: repository,
      encoding: "utf8",
    })
    return { status, stderr }
  }

  beforeEach(() => {
    repository = mkdtempSync(join(tmpdir(), "check-order-"))
    git("init", "--quiet", "--initial-branch", "main")
    write([INIT, B])
    git("add", ".")
    git("commit", "--quiet", "--message", "main")
    git("update-ref", "refs/remotes/origin/main", "main")
  })
  afterEach(() => {
    rmSync(repository, { recursive: true, force: true })
  })

  it("ends with 0 when the order is fine", () => {
    expect(run().status).toBe(0)
    write([INIT, B, { tag: "0002_c", when: 400 }])
    expect(run("main").status).toBe(0)
  })

  it("ends with 1 and the name of a migration that is dated too early", () => {
    write([INIT, A, B])
    const { status, stderr } = run()
    expect(stderr).toContain("0001_a")
    expect(status).toBe(1)
  })

  it("ends with 1 when a merged migration says something else now", () => {
    write([INIT, B], "select 2;")
    const { status, stderr } = run()
    expect(stderr).toContain("0000_init")
    expect(status).toBe(1)
  })

  it("does not call it fine when it cannot look", () => {
    const { status, stderr } = run("origin/nothing")
    expect(stderr).toContain("origin/nothing")
    expect(status).toBe(2)
  })
})
