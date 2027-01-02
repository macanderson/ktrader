/**
 * CI starts the bot's container with as much memory as the server does. It is here and not among
 * the tests of apps/bot, because it reads what CI runs: turbo would run all of those again, the
 * slowest there are, after every change of the workflow. What has to fit into that memory is in
 * apps/bot/deploy/aws/memory.test.mjs.
 */
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { it } from "node:test"

const ROOT = join(import.meta.dirname, "../..")
/** @param {string} path */
const read = (path) => readFileSync(join(ROOT, path), "utf8")
/** Every `--memory` in a text, in MB. @param {string} text */
const limitsIn = (text) =>
  [...text.matchAll(/--memory (\d+)([mg])\b/g)].map(
    ([, size, unit]) => Number(size) * (unit === "g" ? 1_024 : 1)
  )

const SERVER = "apps/bot/deploy/aws/ktrader-bot@.service"
/** Where CI may start a container: its workflow, and the scripts that it runs. */
const CI = [
  ".github/workflows/ci.yml",
  ...readdirSync(join(ROOT, ".github/checks"))
    .filter((name) => name.endsWith(".sh"))
    .map((name) => `.github/checks/${name}`),
]
/** The function `refuses` that starts the bot's image, up to the program in it. */
const START = /refuses\(\) \{([^}]*?ktrader-bot \\\n[^}]*?src\/main\.ts)/g

it("starts in CI with as much as on the server", () => {
  const server = limitsIn(read(SERVER))
  assert.equal(
    server.length,
    1,
    `${SERVER} needs one "--memory", in m or g, such as "--memory 1g". This check found ${server.length}.`
  )
  const starts = CI.flatMap((path) =>
    [...read(path).matchAll(START)].map(([, start = ""]) => ({
      path,
      limits: limitsIn(start),
    }))
  )
  const [{ path, limits } = { path: "", limits: [] }] = starts
  assert.equal(
    starts.length,
    1,
    `CI starts the bot's image in one function "refuses() { ... ktrader-bot ... src/main.ts", in .github/workflows/ci.yml or in a script of .github/checks. This check found ${starts.length}. When that start was rewritten, bring START in .github/checks/bot-memory.test.mjs up to date.`
  )
  assert.deepEqual(
    limits,
    server,
    `The function "refuses" in ${path} starts the bot's image with ${limits.join(" and ") || "no"} MB of memory, and ${SERVER} with ${server[0]} MB. Give "refuses" the "--memory" of the server.`
  )
})

it("takes 1g and 1024m for the same", () => {
  assert.deepEqual(limitsIn("--memory 1g \\\n --memory 1024m"), [1_024, 1_024])
})
