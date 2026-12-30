/** scripts/progress/folder.mjs, rest.mjs, git.mjs and keys.mjs: what a save holds of a folder. */
import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"

import * as world from "./progress-world.mjs"

const { KEY, OTHER_KEY, clone, commit, git, hub, top, write } = world
const { lookAt: look } = await import("../../scripts/progress/folder.mjs")
const { lookAtRest } = await import("../../scripts/progress/rest.mjs")
const { findFolders, run } = await import("../../scripts/progress/git.mjs")
const { keysIn, withoutKeys } = await import("../../scripts/progress/keys.mjs")

const placeOf = (path) => ({ path, repo: "ktrader", clone: join(path, ".git") })
const lookAt = (path, seen) => look(placeOf(path), seen)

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

    const row = await lookAt(folder)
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
    const again = await lookAt(folder)
    assert.ok(again.bundle.equals(row.bundle), "the same work, other bytes")
  })

  it("has a file that changed in the second of the last commit, with the same size", async () => {
    const folders = [0, 1, 2, 3, 4].map((n) => {
      const folder = clone()
      write(folder, { "r.txt": "v1\n" })
      commit(folder, "r")
      git(folder, "push", "-q", "origin", `HEAD:refs/heads/same-second-${n}`)
      write(folder, { "r.txt": "v2\n" })
      return folder
    })
    // A copy of the index that is younger than the file hides the change.
    await new Promise((done) => setTimeout(done, 1100))
    for (const folder of folders) {
      const row = await lookAt(folder)
      assert.equal(row.changed, 1)
      assert.equal(unpack(row).read("r.txt"), "v2")
    }
  })

  it("has every other file when git cannot read one, and names that one", async () => {
    const folder = clone()
    git(folder, "config", "filter.broken.clean", "false")
    git(folder, "config", "filter.broken.required", "true")
    write(folder, { ".gitattributes": "b.txt filter=broken\n" })
    write(folder, { "b.txt": "b\n", "c.txt": "c\n", "d.txt": "d\n" })
    const row = await lookAt(folder)
    const { files } = unpack(row)
    for (const name of ["c.txt", "d.txt", ".gitattributes"])
      assert.ok(files.includes(name), name)
    assert.equal(row.leftOut.length, 1)
    assert.match(row.leftOut[0], /^b\.txt \(git could not read it/)
  })

  it("names what it leaves out: files of secrets, and a repository inside", async () => {
    const folder = clone()
    write(folder, { "credentials.json": "{}", "key.p12": "x", "e.txt": "e\n" })
    mkdirSync(join(folder, "inner"))
    git(join(folder, "inner"), "init", "-q")
    write(join(folder, "inner"), { "x.txt": "x\n" })
    const row = await lookAt(folder)
    assert.deepEqual(row.leftOut.sort(), [
      "credentials.json (holds secrets, by its name)",
      "inner/ (a repository of its own)",
      "key.p12 (holds secrets, by its name)",
    ])
  })

  it("is nothing any more when its pull request was merged and the branch is gone", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/merged")
    write(folder, { "m.txt": "m\n" })
    const head = commit(folder, "to be merged")
    git(folder, "push", "-q", "origin", "claude/merged")
    git(folder, "push", "-q", "origin", "--delete", "claude/merged")
    git(folder, "fetch", "-q", "--prune")
    assert.equal((await lookAt(folder)).unpushed, 1)
    assert.equal((await lookAt(folder, [head])).bundle, null)
    git(folder, "switch", "-q", "main")
    const { clone: its, repo } = placeOf(folder)
    const rest = (seen) => lookAtRest({ repo, clone: its }, { seen })
    assert.equal((await rest([])).rows.length, 1)
    // A commit that the clone does not have is no reason to fail.
    assert.equal((await rest([head, "1".repeat(40)])).rows.length, 0)
  })

  it("is nothing when GitHub has everything", async () => {
    const row = await lookAt(clone())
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
    const row = await lookAt(folder)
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
      ".env.local (holds secrets, by its name)",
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
      "by the new name of a file": (folder) => {
        git(folder, "mv", "a.txt", ".env.production")
        commit(folder, "renamed")
      },
    }
    for (const [name, make] of Object.entries(cases)) {
      const folder = clone()
      write(folder, { "d.txt": "work\n" })
      make(folder)
      write(folder, { "c.txt": "clean again\n" })
      const row = await lookAt(folder)
      assert.equal(row.withoutCommits, "a secret in a commit", name)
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
    const row = await lookAt(folder)
    assert.equal(row.withoutCommits, undefined)
    assert.deepEqual(unpack(row).subjects, ["move"])
  })

  it("keeps the files that fit when the commits are too large, and names the others", async () => {
    const folder = clone()
    for (const n of [1, 2, 3, 4, 5]) {
      write(folder, { [`${n}.bin`]: randomBytes(9_000_000) })
      commit(folder, `large ${n}`)
    }
    const row = await lookAt(folder)
    assert.equal(row.withoutCommits, "the size of its commits")
    assert.equal(row.leftOut.length, 2)
    assert.equal(unpack(row).files.filter((f) => /bin/.test(f)).length, 3)
  })

  it("has the code that lies next to gigabytes of data, and names only a few of the others", async () => {
    const folder = clone()
    write(folder, { "study.py": "print(1)\n", ".env.a": "x", ".env.b": "x" })
    for (let n = 10; n < 40; n++)
      write(folder, { [`data-${n}.bin`]: randomBytes(3_000_000) })
    const seen = join(top, "read-by-git")
    git(folder, "config", "filter.seen.clean", `echo %f >> ${seen}; cat`)
    write(join(folder, ".git"), { "info/attributes": "* filter=seen\n" })
    const row = await lookAt(folder)
    assert.equal(unpack(row).read("study.py"), "print(1)")
    assert.equal(row.changed, 10)
    assert.equal(row.leftOut.length, 21)
    // Reading all of it would take minutes, and no save would ever end.
    const files = new Set(readFileSync(seen, "utf8").match(/data-\d+/g))
    assert.equal(files.size, 9)
  })

  it("comes out of a clone that is cut off, also when no branch leads to its commits", async () => {
    const folder = clone("--depth", "1")
    git(folder, "update-ref", "-d", "refs/remotes/origin/main")
    git(folder, "remote", "set-head", "origin", "--delete")
    write(folder, { "new.txt": "new\n" })
    const row = await lookAt(folder)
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
    const row = await lookAt(folder)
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
      const row = await lookAt(folder)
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

    const [place] = await findFolders({ roots: [[folder, 0]] })
    const shown = [git(folder, "rev-parse", "HEAD")]
    const { rows, leftOut } = await lookAtRest(place, { shown })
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
    const later = await lookAtRest(place, {
      ...{ shown, since: Date.now() + 60_000 },
    })
    assert.deepEqual(later.rows, [])
  })

  it("is in a save without the key when a branch that is not checked out has one", async () => {
    const folder = clone()
    git(folder, "switch", "-q", "-c", "claude/key")
    write(folder, { "k.txt": `work\n${OTHER_KEY}\n` })
    commit(folder, "with a key")
    git(folder, "switch", "-q", "main")
    const [row] = (await lookAtRest(placeOf(folder))).rows
    assert.equal(row.withoutCommits, "a secret in a commit")
    assert.equal(unpack(row).read("k.txt"), "work\n[a key was here]")
    assert.ok(!row.bundle.includes(OTHER_KEY))
  })

  it("is also in a worktree whose folder is gone, and in one that is in no save", async () => {
    const folder = clone()
    const tree = join(top, "a-worktree")
    git(folder, "worktree", "add", "-q", "-b", "claude/study", tree)
    write(tree, { "study.txt": "study\n" })
    const head = commit(tree, "a study")
    const place = placeOf(folder)
    const rest = (shown) => lookAtRest(place, { shown })
    assert.deepEqual((await rest([head])).rows, [])
    const [there] = (await rest([])).rows
    assert.deepEqual([there.name, there.own], ["claude/study", false])
    rmSync(tree, { recursive: true })
    const [gone] = (await rest([])).rows
    assert.deepEqual([gone.name, gone.own], ["claude/study", true])
    assert.equal(unpack(gone).read("study.txt"), "study")
  })

  it("is looked for in every clone and worktree of ktrader, and nowhere else", async () => {
    const below = join(top, "find")
    mkdirSync(below)
    git(below, "clone", "-q", join(hub, "ktrader.git"), "one")
    git(join(below, "one"), "worktree", "add", "-q", join(top, "elsewhere"))
    git(below, "init", "-q", "stranger")
    const names = (found) =>
      found.map(({ path, repo }) => [path.split("/").at(-1), repo])
    assert.deepEqual(
      names(await findFolders({ roots: [[below, 2]], trees: true })),
      [
        ["elsewhere", "ktrader"],
        ["one", "ktrader"],
      ]
    )
    // Where a session only worked in some paths, the other worktrees are not its own.
    const paths = [join(top, "elsewhere", "notes", "new.md"), "/none/at/all"]
    assert.deepEqual(names(await findFolders({ paths })), [
      ["elsewhere", "ktrader"],
    ])
  })
})

describe("a program that does not end", () => {
  it("is stopped with everything that it started", async () => {
    const script = "sleep 60 & echo $! > child; echo half; wait"
    await assert.rejects(
      run(top, "sh", ["-c", script], { wait: 500 }),
      /no end after 0\.5 seconds/
    )
    assert.ok(!world.lives(readFileSync(join(top, "child"), "utf8").trim()))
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
    ["postgres", `ql://me:${some}@db.acme.com/x`],
    ["redi", `ss://me:${some}@cache.acme.com:6379`],
    ["gh", `s_${some}.${some}-${some}`],
    ["np", `m_${some.slice(0, 36)}`],
    ["AI", `za${some.slice(0, 35)}`],
    ["xap", `p-1-${some}`],
    ["https://hooks.sl", `ack.com/services/T01/B01/${some}`],
    ["s", `k-${some}`],
    ["s", `k-or-v1-${some}`],
    ["Authorization: Bear", `er ${some}`],
    ["AWS_SECRET_ACC", `ESS_KEY: ${some}`],
    ['"CRON_SEC', `RET": "${some}"`],
    ["CRON_SEC", `RET = "${some}"`],
    ["ENCRYPTION_K", `EY=${some}`],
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
      "KALSHI_PRIVATE_KEY_FILE=/etc/ktrader/kalshi-key-2.pem",
      "KALSHI_PRIVATE_KEY=/etc/ktrader/kalshi-key-2.pem",
      "postgres://user:password@localhost:5432/ktrader",
      "postgres://user:password@db.example.com/x",
      'assert.match(text, "-----BEGIN PRIVATE KEY-----")',
      "Authorization: Bearer ${process.env.CRON_SECRET}",
    ])
      assert.equal(keysIn(text).size, 0, text)
  })
})
