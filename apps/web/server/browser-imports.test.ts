import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { stripVTControlCharacters } from "node:util"
import { describe, expect, it } from "vitest"

const WEB = fileURLToPath(new URL("..", import.meta.url))

/**
 * Builds the small app in `testing/browser-imports`. Each of its pages runs in the
 * browser and imports one file. Only Next.js itself can say what it lets through.
 */
function build() {
  const run = spawnSync(
    process.execPath,
    [
      "node_modules/next/dist/bin/next",
      "build",
      "server/testing/browser-imports",
    ],
    {
      cwd: WEB,
      encoding: "utf8",
      env: {
        ...process.env,
        NODE_ENV: "production",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    }
  )
  return {
    status: run.status,
    says: stripVTControlCharacters(run.stdout + run.stderr),
  }
}

describe("a page part that runs in the browser", () => {
  const { status, says } = build()

  it("cannot import the lock of the server", () => {
    expect(status, says).toBe(1)
    expect(says).toMatch(
      /lib\/owner\/deployment\.ts:\d+:\d+\nError: [^\n]*server-only/
    )
    expect(says).toContain("browser-imports/app/deployment/page.tsx")
  })

  it("cannot import who is looking, by either name, and can import the bars", () => {
    const refused = [...says.matchAll(/Can't resolve '([^']+)'/g)].map(
      ([, name]) => name
    )
    expect([...new Set(refused)].sort(), says).toEqual([
      "@ktrader/db",
      "@ktrader/db/viewer",
    ])
    expect(says).not.toContain("browser-imports/app/bars/page.tsx")
  })
})
