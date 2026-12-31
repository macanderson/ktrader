/** `scripts/save-env.mjs` against a stand-in for `aws`: nothing is lost in silence, and no value is ever printed. */
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const script = new URL("../../scripts/save-env.mjs", import.meta.url).pathname

/** Parameter Store in one file. A name that ends in REFUSED cannot be saved. */
const AWS = `#!/usr/bin/env node
const { readFileSync, writeFileSync } = require("node:fs")
const words = process.argv.slice(2)
const request = JSON.parse(readFileSync(words.at(-1).slice("file://".length), "utf8"))
const store = JSON.parse(readFileSync(process.env.STORE, "utf8"))
const fail = (kind) => { console.error("An error occurred (" + kind + "): " + JSON.stringify(request)); process.exit(254) }
if (words[1] === "get-parameter") {
  if (!(request.Name in store)) fail("ParameterNotFound")
  console.log(JSON.stringify({ Parameter: { Value: store[request.Name] } }))
} else {
  if (request.Name.endsWith("REFUSED")) fail("AccessDeniedException")
  if (request.Type !== "SecureString" || request.Overwrite) fail("ValidationException")
  writeFileSync(process.env.STORE, JSON.stringify({ ...store, [request.Name]: request.Value }))
}
`

test("saves every variable, names what it could not save, and never prints a value", () => {
  const folder = mkdtempSync(join(tmpdir(), "save-env-test-"))
  const store = join(folder, "store.json")
  writeFileSync(join(folder, "aws"), AWS, { mode: 0o755 })
  writeFileSync(store, "{}")
  const save = (text) => {
    writeFileSync(join(folder, "some.env"), text)
    const env = {
      ...process.env,
      PATH: `${folder}:${process.env.PATH}`,
      STORE: store,
    }
    const words = [script, join(folder, "some.env"), "laptop"]
    const { status, stdout, stderr } = spawnSync("node", words, {
      env,
      encoding: "utf8",
    })
    assert.doesNotMatch(stdout + stderr, /hidden/)
    return { status, stdout }
  }
  assert.equal(save('ONE=hidden-1\nKEY="hidden-2\nhidden-3"\n').status, 0)
  const second = save("ONE=hidden-9\nEMPTY=\nREFUSED=hidden-4\n")
  assert.equal(second.status, 2)
  assert.match(second.stdout, /Empty in the file, NOT saved: 1\n {2}EMPTY/)
  assert.match(second.stdout, /another value, NOT changed: 1\n {2}ONE/)
  assert.match(
    second.stdout,
    /Failed, NOT saved: 1\n {2}REFUSED \(AccessDeniedException\)/
  )
  assert.deepEqual(JSON.parse(readFileSync(store, "utf8")), {
    "/ktrader/saved-env/laptop/ONE": "hidden-1",
    "/ktrader/saved-env/laptop/KEY": "hidden-2\nhidden-3",
  })
})
