/** scripts/progress/folder.mjs, git.mjs and keys.mjs: what a save holds of a folder. */
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"

import * as world from "./progress-world.mjs"

const { KEY, OTHER_KEY, clone, commit, git, hub, top, write } = world
const { lookAt, lookAtRest } = await import("../../scripts/progress/folder.mjs")
const { findFolders } = await import("../../scripts/progress/git.mjs")
const { keysIn, withoutKeys } = await import("../../scripts/progress/keys.mjs")

/** Reads a bundle the way a stranger does, and gives the files of its commit. */
function unpack(row) {
  const reader = clone()
  for (const sha of row.needs)
    git(reader, "update-ref", `refs/needs/${sha}`, sha)
  writeFileSync(join(reader, "in.bundle"), row.bundle)
  git(reader, "fetch", "-q", "in.bundle", "refs/heads/save:refs/heads/save")
  return {
    files: git(reader, "ls-tree", "-r", "--name-only", "save").split("\n"),
    read: (name) => git(reader, "show", `save:${name}`),
    subjects: git(reader, "log", "--format=%s", "origin/main..save").split(
      "\n"
    ),
  }
}

describe("the work of a folder", () => {
  it("has unpushed commits, changed, new and deleted files, and changes nothing in the folder", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/work")
    write(folder, { "b.txt": "pushed nowhere\n" })
    commit(folder, "a commit that is not pushed")
    write(folder, { "a.txt": "changed\n", "new.txt": "new\n" })
    write(folder, { "staged.txt": "staged\n" })
    git(folder, "add", "staged.txt")
    rmSync(join(folder, "gone.txt"))
    const before = git(folder, "status", "--porcelain")
    const objects = git(folder, "count-objects")

    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.equal(row.branch, "claude/work")
    assert.equal(row.unpushed, 1)
    assert.equal(row.changed, 4)
    const saved = unpack(row)
    assert.deepEqual(saved.subjects, [
      `Unsaved files of ${folder}`,
      "a commit that is not pushed",
    ])
    assert.equal(saved.read("a.txt"), "changed")
    assert.equal(saved.read("new.txt"), "new")
    assert.equal(saved.read("staged.txt"), "staged")
    assert.equal(saved.read("b.txt"), "pushed nowhere")
    assert.ok(!saved.files.includes("gone.txt"))

    assert.equal(git(folder, "status", "--porcelain"), before)
    assert.equal(git(folder, "count-objects"), objects)
    const again = await lookAt({ path: folder, repo: "ktrader" })
    assert.ok(again.bundle.equals(row.bundle), "the same work, other bytes")
  })

  it("is nothing when GitHub has everything", async () => {
    const row = await lookAt({ path: clone(), repo: "ktrader" })
    assert.equal(row.bundle, null)
  })

  it("leaves out what is too large, cuts keys out of files, and says so", async () => {
    const folder = clone()
    mkdirSync(join(folder, "ignored"))
    write(folder, {
      "with-key.txt": `my work\ntoken = ${OTHER_KEY}\n`,
      "made-up.txt": `${KEY}\nand more\n`,
      ".env.local": "SECRET=1\n",
      "large.bin": Buffer.alloc(10_000_001, 7),
      "ignored/x.txt": "x\n",
      "fine.txt": "fine\n",
    })
    const row = await lookAt({ path: folder, repo: "ktrader" })
    const saved = unpack(row)
    for (const name of [".env.local", "large.bin", "ignored/x.txt"])
      assert.ok(!saved.files.includes(name), name)
    assert.equal(
      saved.read("with-key.txt"),
      "my work\ntoken = [a key was here]"
    )
    assert.equal(saved.read("made-up.txt"), `${KEY}\nand more`)
    assert.equal(saved.read("fine.txt"), "fine")
    assert.deepEqual(row.leftOut.sort(), [
      "large.bin (too large)",
      "with-key.txt (a key in it was cut out)",
    ])
  })

  it("goes without the commits when one of them has a secret in it", async () => {
    const cases = {
      "in a file": (folder) => {
        write(folder, { "c.txt": `${OTHER_KEY}\n` })
        commit(folder, "with a key")
      },
      "in its message": (folder) => commit(folder, `with ${OTHER_KEY}`),
      "in bytes that are no text": (folder) => {
        write(folder, { "c.txt": Buffer.from(`\0\0\n${OTHER_KEY}\n\0`) })
        commit(folder, "with bytes")
      },
      "in the solution of a merge": (folder) => {
        git(folder, "switch", "-q", "-c", "side", "HEAD^")
        commit(folder, "side")
        git(folder, "switch", "-q", "main")
        git(folder, "merge", "-q", "--no-ff", "--no-commit", "side")
        write(folder, { "c.txt": `${OTHER_KEY}\n` })
        commit(folder, "merged")
      },
      "by the name of a file": (folder) => {
        write(folder, { ".env.production": "A=1\n" })
        git(folder, "add", "-f", ".env.production")
        commit(folder, "settings")
        git(folder, "rm", "-q", ".env.production")
      },
    }
    for (const [name, make] of Object.entries(cases)) {
      const folder = clone()
      write(folder, { "d.txt": "work\n" })
      make(folder)
      write(folder, { "c.txt": "clean again\n" })
      const row = await lookAt({ path: folder, repo: "ktrader" })
      assert.equal(row.withoutCommits, true, name)
      const saved = unpack(row)
      assert.equal(saved.subjects.length, 1, name)
      assert.equal(saved.read("c.txt"), "clean again", name)
      assert.equal(saved.read("d.txt"), "work", name)
      assert.ok(!saved.files.includes(".env.production"), name)
      assert.ok(!row.bundle.includes(OTHER_KEY), name)
      assert.ok(!JSON.stringify(row).includes(OTHER_KEY), name)
    }
  })

  it("keeps commits that only move a made-up key that GitHub has", async () => {
    const folder = clone()
    git(folder, "mv", "made-up.txt", "moved.txt")
    commit(folder, "move")
    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.equal(row.withoutCommits, undefined)
    assert.deepEqual(unpack(row).subjects, ["move"])
  })

  it("keeps the files that fit when the commits are too large, and names the others", async () => {
    const folder = clone()
    for (const n of [1, 2, 3, 4, 5]) {
      write(folder, { [`${n}.bin`]: randomBytes(9_000_000) })
      commit(folder, `large ${n}`)
    }
    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.equal(row.withoutCommits, true)
    assert.equal(row.leftOut.length, 2)
    assert.equal(unpack(row).files.filter((f) => /bin/.test(f)).length, 3)
  })

  it("comes out of a clone that is cut off, also when no branch leads to its commits", async () => {
    const folder = clone("--depth", "1")
    git(folder, "update-ref", "-d", "refs/remotes/origin/main")
    git(folder, "remote", "set-head", "origin", "--delete")
    write(folder, { "new.txt": "new\n" })
    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.equal(row.unpushed, 0)
    assert.deepEqual(row.needs, [row.head])
    assert.equal(unpack(row).read("new.txt"), "new")
  })

  it("comes out of a merge that stopped at a conflict", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "other")
    write(folder, { "a.txt": "theirs\n" })
    commit(folder, "theirs")
    git(folder, "switch", "-q", "main")
    write(folder, { "a.txt": "ours\n" })
    commit(folder, "ours")
    assert.throws(() => git(folder, "merge", "other"))
    const row = await lookAt({ path: folder, repo: "ktrader" })
    assert.match(unpack(row).read("a.txt"), /<<<<<<<[\s\S]*ours[\s\S]*theirs/)
    assert.deepEqual(row.merge, [git(folder, "rev-parse", "other")])
  })

  it("is saved from every state that a folder can be in", async () => {
    const states = {
      "a file gave way to a folder": (folder) => {
        rmSync(join(folder, "a.txt"))
        mkdirSync(join(folder, "a.txt"))
        write(folder, { "a.txt/b.txt": "b\n" })
        return { has: "a.txt/b.txt", lacks: "a.txt" }
      },
      "a folder gave way to a file": (folder) => {
        rmSync(join(folder, "notes"), { recursive: true })
        write(folder, { notes: "a file\n" })
        return { has: "notes", lacks: "notes/a.md" }
      },
      "both sides of a merge renamed one file": (folder) => {
        git(folder, "switch", "-q", "-c", "other")
        git(folder, "mv", "gone.txt", "theirs.txt")
        commit(folder, "theirs")
        git(folder, "switch", "-q", "main")
        git(folder, "mv", "gone.txt", "ours.txt")
        commit(folder, "ours")
        assert.throws(() => git(folder, "merge", "other"))
        return { has: "ours.txt", lacks: "gone.txt" }
      },
      "a branch without a commit": (folder) => {
        git(folder, "switch", "-q", "--orphan", "claude/empty")
        write(folder, { "first.txt": "first\n" })
        return { has: "first.txt", lacks: "a.txt" }
      },
      "a rebase that stopped": (folder) => {
        git(folder, "switch", "-q", "-c", "claude/rebased", "HEAD^")
        write(folder, { "a.txt": "mine\n", "mine.txt": "mine\n" })
        commit(folder, "mine")
        assert.throws(() => git(folder, "rebase", "origin/main"))
        return { has: "mine.txt", branch: "claude/rebased" }
      },
    }
    for (const [name, make] of Object.entries(states)) {
      const folder = clone()
      const { has, lacks, branch } = make(folder)
      const before = git(folder, "status", "--porcelain")
      const row = await lookAt({ path: folder, repo: "ktrader" })
      const { files } = unpack(row)
      assert.ok(files.includes(has), name)
      assert.ok(!files.includes(lacks), name)
      if (branch) assert.equal(row.branch, branch)
      assert.equal(git(folder, "status", "--porcelain"), before, name)
    }
  })

  it("is also in branches that are not checked out, in stashes, and in a stopped rebase", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/other")
    write(folder, { "other.txt": "other\n" })
    commit(folder, "on another branch")
    git(folder, "switch", "-q", "-c", "claude/rebased", "origin/main^")
    write(folder, { "one.txt": "one\n" })
    commit(folder, "one")
    write(folder, { "a.txt": "mine\n" })
    commit(folder, "two")
    write(folder, { "a.txt": "stashed\n" })
    git(folder, "stash")
    assert.throws(() => git(folder, "rebase", "origin/main"))

    const [place] = await findFolders([[folder, 0]])
    const { rows, leftOut } = await lookAtRest(place)
    assert.deepEqual(leftOut, [])
    assert.deepEqual(rows.map((row) => `${row.kind} ${row.name}`).sort(), [
      "branch claude/other",
      "branch claude/rebased",
      "stash stash-0",
    ])
    const of = (name) => unpack(rows.find((row) => row.name === name))
    assert.equal(of("claude/other").read("other.txt"), "other")
    assert.ok(of("claude/rebased").subjects.includes("two"))
    assert.equal(of("stash-0").read("a.txt"), "stashed")
    // On a person's computer the older branches belong to other sessions.
    const later = await lookAtRest(place, Date.now() + 60_000)
    assert.deepEqual(later.rows, [])
  })

  it("is looked for in every clone and worktree of ktrader, and nowhere else", async () => {
    const below = join(top, "find")
    mkdirSync(below)
    git(below, "clone", "-q", join(hub, "ktrader.git"), "one")
    git(join(below, "one"), "worktree", "add", "-q", join(top, "elsewhere"))
    git(below, "init", "-q", "stranger")
    const names = (found) =>
      found.map(({ path, repo }) => [path.split("/").at(-1), repo])
    assert.deepEqual(names(await findFolders([[below, 3]])), [
      ["elsewhere", "ktrader"],
      ["one", "ktrader"],
    ])
    // Where a session only worked in some paths, the other worktrees are not its own.
    const paths = [join(top, "elsewhere", "notes", "new.md"), "/none/at/all"]
    assert.deepEqual(names(await findFolders([], paths)), [
      ["elsewhere", "ktrader"],
    ])
  })
})

describe("a key", () => {
  // Each in two parts, so that no scan takes this file for one that holds keys.
  const some = "a1B2c3D4".repeat(6)
  const forms = [
    [
      "-----BEGIN RSA PRIV",
      `ATE KEY-----\n${some}\n${some}\n-----END RSA PRIVATE KEY-----`,
    ],
    ["-----BEGIN PRIV", `ATE KEY-----\n${some}\n${some}`],
    ["ghp", `_${some.slice(0, 36)}`],
    ["ASIA", "ABCDEFGH12345678"],
    ["whsec", `_${some}`],
    ["sk-pr", `oj-${some}`],
    ["xox", `b-${some}`],
    ["napi", `_${some}`],
    ["npg", `_${some.slice(0, 14)}`],
    ["STRIPE_WEBHOOK_SEC", `RET=${some}`],
    ["export MY_TOK", `EN="${some}"`],
    ["postgres", `ql://me:${some}@db.example.com/x`],
  ]
  it("is found in every form, to its last letter", () => {
    for (const parts of forms) {
      const text = `before ${parts.join("")}`
      const clean = withoutKeys(text)
      assert.ok(!clean.includes(some.slice(0, 12)), clean)
      assert.match(clean, /^before .*\[a key was here\]/)
    }
  })
  it("is not what code looks like", () => {
    for (const text of [
      "const KALSHI_API_KEY = process.env.KALSHI_API_KEY",
      "AWS_SECRET_ACCESS_KEY=${{ secrets.AWS_SECRET_ACCESS_KEY }}",
      "MAX_TOKEN=100000",
      "the sk-learn package, and napi_create_function",
    ])
      assert.equal(keysIn(text).size, 0, text)
  })
})
