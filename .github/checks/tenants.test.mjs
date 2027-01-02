/** `scripts/check-tenants.mjs`: that this repository passes, and that a mistake does not. */
import assert from "node:assert/strict"
import { test } from "node:test"
import { fileURLToPath } from "node:url"

import { check, problemsOf } from "../../scripts/check-tenants.mjs"

const ROOT = fileURLToPath(new URL("../..", import.meta.url))

test("no file opens storage without a tenant", () => {
  assert.deepEqual(check(ROOT), [])
})

test("a page or a route that opens the stores itself fails", () => {
  for (const source of [
    'import { getDb } from "@ktrader/db"',
    'import { getDocuments as open } from "@ktrader/db"',
    'import * as all from "@ktrader/db"\nconst who = await all.getViewer()',
    'import { environmentVault } from "@ktrader/db/viewer"',
    'import { readKey } from "../cron/cron"',
    'import { withOperator } from "@ktrader/db/tenancy"',
  ]) {
    assert.equal(problemsOf("apps/web/app/api/new/route.ts", source).length, 1)
    assert.deepEqual(problemsOf("apps/web/server/storage.ts", source), [])
    assert.deepEqual(problemsOf("apps/web/app/api/cron/x/route.ts", source), [])
  }
})

test("what storage.ts opens for the system fails outside the files that are listed for it", () => {
  for (const name of ["systemDocuments", "systemStorage"]) {
    const source = `import { ${name} } from "@/server/storage"`
    assert.equal(problemsOf("apps/web/app/api/new/route.ts", source).length, 1)
    assert.deepEqual(problemsOf("apps/web/app/api/start/route.ts", source), [])
  }
})

test("a comment that names one is no mistake", () => {
  const source = "/** Not getDb. */\n// Nor getDocuments.\nexport const a = 1"
  assert.deepEqual(problemsOf("apps/web/lib/a.ts", source), [])
})

test("a folder that somebody put together from an id fails, in every workspace", () => {
  for (const source of [
    "const name = `bot/${viewer.userId}/state.json`",
    "const name = `agent/${id}/chats.json`",
    'const name = "strategies/owner/deleted.json"',
  ])
    assert.equal(problemsOf("packages/live/src/new.ts", source).length, 1)
  const right = '`${tenantFolder("bot", viewer)}state.json`'
  assert.deepEqual(problemsOf("packages/live/src/new.ts", right), [])
})
