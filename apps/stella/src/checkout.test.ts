import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

import { expect, it } from "vitest"

import { openCheckouts } from "./checkout"
import { command } from "./command"

const env = {
  PATH: process.env.PATH,
  HOME: "/nonexistent",
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
}

function bench() {
  const dir = mkdtempSync(path.join(tmpdir(), "checkout-"))
  const origin = path.join(dir, "origin")
  mkdirSync(path.join(dir, "trees"))
  mkdirSync(origin)
  const git = (at: string, ...args: string[]): string =>
    execFileSync("git", ["-C", at, ...args], { env, encoding: "utf8" }).trim()
  git(origin, "init", "--quiet", "--initial-branch=main")
  git(origin, "commit", "--quiet", "--allow-empty", "-m", "one")
  git(origin, "branch", "old")
  git(origin, "commit", "--quiet", "--allow-empty", "-m", "two")
  const checkouts = openCheckouts({
    dir,
    run: command,
    env: () => env,
    origin: () => origin,
  })
  return { checkouts, git, origin }
}
const SESSION = {
  id: "id01",
  repository: "a/b",
  branch: "stella/x-id01",
  base: null,
}

it("starts a branch of its own from the newest default branch, or from another", async () => {
  const { checkouts, git } = bench()
  await checkouts.prepare(SESSION)
  const tree = checkouts.folder("id01")
  expect(git(tree, "branch", "--show-current")).toBe("stella/x-id01")
  expect(git(tree, "log", "-1", "--format=%s")).toBe("two")
  await checkouts.prepare({ ...SESSION, id: "id02", base: "old" })
  expect(git(checkouts.folder("id02"), "log", "-1", "--format=%s")).toBe("one")
})

it("keeps a checkout as it is, and makes one that was deleted again from what was pushed", async () => {
  const { checkouts, git } = bench()
  await checkouts.prepare(SESSION)
  const tree = checkouts.folder("id01")
  git(tree, "commit", "--quiet", "--allow-empty", "-m", "work")
  git(tree, "push", "--quiet")
  writeFileSync(path.join(tree, "note"), "x")
  await checkouts.prepare(SESSION)
  expect(existsSync(path.join(tree, "note"))).toBe(true)
  // What was left of one that was cut off while it was deleted.
  mkdirSync(`${tree}.half`)
  await checkouts.remove("id01")
  expect(existsSync(tree)).toBe(false)
  expect(existsSync(`${tree}.half`)).toBe(false)
  await checkouts.prepare(SESSION)
  expect(git(tree, "log", "-1", "--format=%s")).toBe("work")
})

it("says what git said when there is no such branch", async () => {
  const { checkouts } = bench()
  await expect(
    checkouts.prepare({ ...SESSION, base: "nosuch" })
  ).rejects.toThrow(/nosuch/)
  expect(existsSync(checkouts.folder("id01"))).toBe(false)
})
