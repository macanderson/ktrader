import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterAll, describe, expect, it } from "vitest"

import { codeOf } from "./code.mjs"

const folder = mkdtempSync(join(tmpdir(), "code-"))
afterAll(() => {
  rmSync(folder, { recursive: true, force: true })
})

/** What a small program looks like after its files were changed. */
async function code(changes = {}) {
  const dir = mkdtempSync(join(folder, "app-"))
  const files = {
    "main.ts": `import { used } from "./part"\nconsole.log(used())\n`,
    "part.ts": `export const used = () => 1\nexport const unused = () => 2\n`,
    "main.test.ts": `import "./main"\n`,
    "README.md": "How it works\n",
    unit: "# A comment\nRestart=always\n",
    ...changes,
  }
  for (const [name, text] of Object.entries(files))
    writeFileSync(join(dir, name), text)
  return codeOf({ dir, entries: ["main.ts"], files: ["unit"] })
}

describe("the hash of what the recorder runs", () => {
  it("is the same for the same code, wherever it lies", async () => {
    expect(await code()).toMatch(/^[0-9a-f]{16}$/)
    expect(await code()).toBe(await code())
  })

  it("changes with a file that the program uses, and with how it is started", async () => {
    const before = await code()
    expect(await code({ "part.ts": "export const used = () => 3\n" })).not.toBe(
      before
    )
    expect(await code({ unit: "Restart=no\n" })).not.toBe(before)
  })

  it("does not change with tests, docs, comments and code that nobody calls", async () => {
    const before = await code()
    for (const changes of [
      { "main.test.ts": "// Another test\n" },
      { "README.md": "How it works now\n" },
      {
        "part.ts": `// Says one.\nexport const used = () => 1\nexport const unused = () => 4\n`,
      },
      { unit: "# Another comment\nRestart=always\n" },
    ])
      expect(await code(changes)).toBe(before)
  })

  it("changes with the process of the fast feeds, which the recorder starts", async () => {
    expect(await codeOf({ entries: ["src/main.ts"] })).not.toBe(await codeOf())
  })

  it("can be told for the recorder itself, the same every time", async () => {
    const own = await codeOf()
    expect(own).toMatch(/^[0-9a-f]{16}$/)
    expect(await codeOf()).toBe(own)
  })
})
