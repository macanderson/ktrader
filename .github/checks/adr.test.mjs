/** The decision records: how a number is taken, and what the check refuses. */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import {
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

import { check, create, problems, reserve } from "../../scripts/adr.mjs"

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
    const { copies } = world(2)
    let first = true
    const push = (root, number) => {
      if (first) {
        first = false
        assert.equal(reserve(copies[1], "Faster").number, number)
      }
      // The same push as the real one, on a ref that may exist by now.
      const commit = git(root, "commit-tree", "HEAD^{tree}", "-m", `${root}`)
      const ref = `refs/adr/${number}`
      git(
        root,
        "push",
        `--force-with-lease=${ref}:`,
        "origin",
        `${commit}:${ref}`
      )
      return commit
    }
    assert.equal(reserve(copies[0], "Slower", [push]).number, "0002")
  })

  it("never writes over a number that is taken", () => {
    const { remote, copies } = world(2)
    const { reservation } = reserve(copies[0], "One")
    reserve(copies[1], "Two")
    assert.equal(git(remote, "rev-parse", "refs/adr/0001"), reservation)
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
