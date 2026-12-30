/** The decision records: how a number is taken, and what the check refuses. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, describe, it } from "node:test"

import {
  check,
  create,
  postRef,
  problems,
  pushRef,
  reserve,
} from "../../scripts/adr.mjs"

const folders = []
after(() => {
  for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

const git = (cwd, ...args) =>
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim()

/** A made-up GitHub with a main branch, and as many checkouts of it as asked for. */
function world(count) {
  const top = mkdtempSync(join(tmpdir(), "adr-"))
  folders.push(top)
  const remote = join(top, "remote.git")
  git(top, "init", "--quiet", "--bare", "--initial-branch=main", remote)
  const copies = Array.from({ length: count }, (_, index) => {
    const copy = join(top, `agent-${index}`)
    git(top, "clone", "--quiet", remote, copy)
    git(copy, "config", "user.name", "agent")
    git(copy, "config", "user.email", "agent@example.com")
    git(copy, "checkout", "--quiet", "-B", "main")
    if (index === 0) {
      git(copy, "commit", "--quiet", "--allow-empty", "-m", "start")
      git(copy, "push", "--quiet", "origin", "main")
    } else git(copy, "pull", "--quiet", "origin", "main")
    return copy
  })
  return { remote, copies }
}

const save = (copy, message) => {
  git(copy, "add", "--all")
  git(copy, "commit", "--quiet", "-m", message)
  return git(copy, "rev-parse", "HEAD")
}

/** Fills in the template, as an author does. */
const write = (copy, path) =>
  writeFileSync(
    join(copy, path),
    readFileSync(join(copy, path), "utf8").replaceAll("TODO:", "Written:")
  )

describe("taking a number", () => {
  it("gives two agents that do not know of each other two numbers", () => {
    const { copies } = world(2)
    const [a] = create(copies[0], "One")
    const [b] = create(copies[1], "Two")
    assert.equal(a, "docs/adr/0001-one.md")
    assert.equal(b, "docs/adr/0002-two.md")
  })

  it("takes the next one when another agent is faster in between", () => {
    const { remote, copies } = world(2)
    let theirs
    const late = (root, number, message) => {
      theirs ??= pushRef(copies[1], number, "Faster")
      return pushRef(root, number, message)
    }
    assert.equal(reserve(copies[0], "Slower", [late]).number, "0002")
    assert.equal(git(remote, "rev-parse", "refs/adr/0001"), theirs)
  })

  it("is refused by the remote when the number is taken", () => {
    const { remote, copies } = world(2)
    const first = pushRef(copies[0], "0001", "One")
    assert.throws(() => pushRef(copies[1], "0001", "Two"))
    assert.equal(git(remote, "rev-parse", "refs/adr/0001"), first)
  })

  it("asks GitHub's API for the repository that origin names", () => {
    const { copies } = world(1)
    const [copy] = copies
    const bin = mkdtempSync(join(tmpdir(), "gh-"))
    folders.push(bin)
    const log = join(bin, "log")
    writeFileSync(
      join(bin, "gh"),
      `#!/bin/sh\necho "$2" >> "${log}"\necho abc\n`,
      {
        mode: 0o755,
      }
    )
    const path = process.env.PATH
    process.env.PATH = `${bin}:${path}`
    try {
      for (const url of [
        "https://github.com/some/thing.git",
        "git@github.com:some/thing.git",
        "http://proxy@127.0.0.1:4000/git/some/thing",
      ]) {
        git(copy, "remote", "set-url", "origin", url)
        assert.equal(postRef(copy, "0001", "One"), "abc")
      }
    } finally {
      process.env.PATH = path
    }
    assert.deepEqual(
      [...new Set(readFileSync(log, "utf8").trim().split("\n"))],
      [
        "repos/some/thing/commits/HEAD",
        "repos/some/thing/git/commits",
        "repos/some/thing/git/refs",
      ]
    )
  })

  it("uses the second way when the first is not allowed", () => {
    const { copies } = world(1)
    const refused = () => {
      throw new Error("403")
    }
    let asked = 0
    const second = (root, number) => {
      asked++
      git(root, "push", "origin", `HEAD:refs/adr/${number}`)
      return git(root, "rev-parse", "HEAD")
    }
    assert.equal(reserve(copies[0], "One", [refused, second]).number, "0001")
    assert.equal(asked, 1)
  })

  it("writes no file when no number can be reserved", () => {
    const { copies } = world(1)
    const refused = () => {
      throw new Error("403")
    }
    assert.throws(
      () => create(copies[0], "One", [], [refused]),
      /Do not pick a number yourself/
    )
    assert.deepEqual(readdirSync(copies[0]), [".git"])
  })

  it("takes no number for an option given as a title", () => {
    const { remote, copies } = world(1)
    assert.throws(
      () => create(copies[0], "--help"),
      /Give the decision a title/
    )
    assert.equal(git(remote, "for-each-ref", "refs/adr"), "")
  })

  it("takes no number for a record that cannot be superseded", () => {
    const { remote, copies } = world(1)
    assert.throws(() => create(copies[0], "One", ["0009"]), /no record 0009/)
    assert.equal(git(remote, "for-each-ref", "refs/adr"), "")
  })
})

describe("the check", () => {
  /** A main with one finished record in it. */
  function started() {
    const { copies } = world(1)
    const [copy] = copies
    const start = git(copy, "rev-parse", "HEAD")
    const [path] = create(copy, "One")
    write(copy, path)
    const main = save(copy, "one")
    return { copy, path, start, main }
  }
  const change = (copy, path, from, to) =>
    writeFileSync(
      join(copy, path),
      readFileSync(join(copy, path), "utf8").replace(from, to)
    )

  it("accepts a new record that is filled in", () => {
    const { copy, start } = started()
    assert.deepEqual(check(copy, start), [])
  })

  it("refuses one that still holds the template's words", () => {
    const { copies } = world(1)
    create(copies[0], "One")
    assert.match(check(copies[0], "HEAD").join(), /TODO/)
  })

  it("refuses a number that somebody made up", () => {
    const { copy, path, main } = started()
    const text = readFileSync(join(copy, path), "utf8")
    writeFileSync(
      join(copy, "docs/adr/0002-guess.md"),
      text.replaceAll("0001", "0002")
    )
    assert.match(check(copy, main).join(), /0002 was not reserved/)
  })

  it("refuses a number that belongs to another record", () => {
    const { copy, path, main } = started()
    reserve(copy, "Of another agent")
    const text = readFileSync(join(copy, path), "utf8")
    writeFileSync(
      join(copy, "docs/adr/0002-mine.md"),
      text.replaceAll("0001", "0002")
    )
    assert.match(check(copy, main).join(), /0002 was not reserved/)
  })

  it("refuses to delete or rename a record on main", () => {
    const { copy, path, main } = started()
    unlinkSync(join(copy, path))
    assert.match(check(copy, main).join(), /never deleted or renamed/)
  })

  it("refuses to change the text of a record on main", () => {
    const { copy, path, main } = started()
    change(copy, path, "## Decision\n", "## Decision\n\nSomething else.\n")
    assert.match(check(copy, main).join(), /does not change/)
  })

  it("accepts a record that supersedes another, and keeps both", () => {
    const { copy, path, main } = started()
    const [next, old] = create(copy, "Better", ["0001"])
    write(copy, next)
    assert.equal(old, path)
    assert.deepEqual(check(copy, main), [])
    assert.match(
      readFileSync(join(copy, path), "utf8"),
      /status: superseded\n[\s\S]*superseded-by: 0002\n/
    )
  })

  it("refuses to supersede in one direction only", () => {
    const { copy, main } = started()
    const [next] = create(copy, "Better", ["0001"])
    write(copy, next)
    git(copy, "checkout", "--", "docs/adr/0001-one.md")
    assert.match(check(copy, main).join(), /does not name it/)
  })

  it("refuses to change a superseded record again", () => {
    const { copy, path } = started()
    const [next] = create(copy, "Better", ["0001"])
    write(copy, next)
    const main = save(copy, "two")
    assert.throws(
      () => create(copy, "Third", ["0001"]),
      /already superseded by 0002/
    )
    change(copy, path, "status: superseded", "status: accepted")
    change(copy, path, "superseded-by: 0002", "superseded-by: none")
    assert.match(check(copy, main).join(), /does not change/)
  })

  it("does not take a record that main got later for a deleted one", () => {
    const { copy, start, main } = started()
    git(copy, "checkout", "--quiet", "-b", "behind", start)
    assert.deepEqual(check(copy, main), [])
  })

  it("counts a record of another open branch as not merged", () => {
    const { copy, path, start } = started()
    change(
      copy,
      path,
      "## Decision\n",
      "## Decision\n\nChanged before the merge.\n"
    )
    assert.deepEqual(check(copy, start), [])
    const text = readFileSync(join(copy, path), "utf8")
    writeFileSync(
      join(copy, "docs/adr/0002-guess.md"),
      text.replaceAll("0001", "0002")
    )
    save(copy, "a guess in the branch below")
    git(copy, "checkout", "--quiet", "-b", "above")
    assert.match(check(copy, start).join(), /0002 was not reserved/)
  })

  it("sees records in folders and with other endings", () => {
    const { copy, path, main } = started()
    const text = readFileSync(join(copy, path), "utf8")
    mkdirSync(join(copy, "docs/adr/bot"))
    writeFileSync(join(copy, "docs/adr/bot/0002-guess.md"), text)
    writeFileSync(join(copy, "docs/adr/0003-guess.markdown"), text)
    const found = check(copy, main).join("\n")
    assert.match(found, /bot\/0002-guess\.md: the name is not like/)
    assert.match(found, /0003-guess\.markdown: the name is not like/)
  })

  it("refuses an empty part", () => {
    const { copy, path, start } = started()
    change(
      copy,
      path,
      /## Context\n[\s\S]*?## Decision/,
      "## Context\n\n## Decision"
    )
    assert.match(check(copy, start).join(), /"## Context" is empty/)
  })

  it("lets one of two names for the same record go", () => {
    const { copy, path } = started()
    const text = readFileSync(join(copy, path), "utf8")
    const base = new Map([
      ["0001-one.md", text],
      ["0001-other.md", text],
    ])
    const here = new Map([["0001-one.md", text]])
    assert.deepEqual(problems({ here, base }), [])
    assert.match(problems({ here: new Map(), base }).join(), /never deleted/)
  })

  it("refuses a number that is used twice, and a name without one", () => {
    const { copy, path } = started()
    const text = readFileSync(join(copy, path), "utf8")
    const found = problems({
      here: new Map([
        ["0001-one.md", text],
        ["0001-two.md", text],
        ["notes.md", text],
      ]),
      base: new Map([["0001-one.md", text]]),
    }).join("\n")
    assert.match(found, /0001 is used twice/)
    assert.match(found, /notes\.md: the name is not like/)
  })
})

it("the records of this repository are in order", () => {
  assert.deepEqual(check(join(import.meta.dirname, "../..")), [])
})
