/**
 * CI starts the bot's container with as much memory as the server does. It is here and not among
 * the tests of apps/bot, because it reads ci.yml: turbo would run all of those again, the slowest
 * there are, after every change of the workflow. What has to fit into that memory is in
 * apps/bot/deploy/aws/memory.test.mjs.
 */
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { it } from "node:test"

const ROOT = join(import.meta.dirname, "../..")
/** @param {string} path */
const read = (path) => readFileSync(join(ROOT, path), "utf8")
/** Every `--memory` in a text. @param {string} text */
const limitsIn = (text) =>
  [...text.matchAll(/--memory (\S+)/g)].map(([, size]) => size)

it("starts in CI with as much as on the server", () => {
  const server = limitsIn(read("apps/bot/deploy/aws/ktrader-bot@.service"))
  assert.equal(server.length, 1)
  const [, start = ""] =
    /refuses\(\) \{([^}]*?ktrader-bot \\\n[^}]*?src\/main\.ts)/.exec(
      read(".github/workflows/ci.yml")
    ) ?? []
  assert.deepEqual(limitsIn(start), server)
})
