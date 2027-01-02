import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

import { afterEach, describe, expect, it, vi } from "vitest"

import { eventLine } from "./agent/turn"
import { logError } from "./log"
import { withoutSecrets } from "./secrets"
import { loggedLines } from "./testing"

/** What the ways in for programs and the providers of the agent use. Made up: they open nothing. */
const OF_PROGRAMS = {
  AGENT_ACCESS_TOKEN: "a-made-up-token-for-programs-0123456789",
  ANTHROPIC_API_KEY: "sk-ant-made-up-0123456789",
  OPENROUTER_API_KEY: "sk-made-up-0123456789",
  STELLA_TOKEN: "a-made-up-token-for-the-engine",
  KTRADER_MCP_TOKEN: "a-made-up-token-for-mcp-0123456789012",
  KTRADER_WIDGET_TOKEN: "a-made-up-token-for-widgets-0123456789",
}

/** Settings that the code reads and whose values anyone may see. */
const OPEN = [
  "AGENT_TURN_LIMIT_USD",
  "AWS_REGION",
  "BACKEND_URL",
  // The certificate of an authority, never its key.
  "DATABASE_CA",
  "DATABASE_POOL_SIZE",
  // Switches of the browser tests.
  "E2E_BUILT",
  "E2E_FRONTEND_DIR",
  "E2E_NO_FRONTEND",
  "E2E_NO_TYPES",
  "JOURNAL_KEEP_DAYS",
  "JOURNAL_LIMIT_MB",
  "KTRADER_ADDRESS",
  // The name that an agent signs with.
  "KTRADER_AGENT",
  "KTRADER_BALANCER",
  "KTRADER_BRANCH",
  // Where the file of the command lies.
  "KTRADER_CLI",
  "KTRADER_COMMIT",
  "KTRADER_JOBS",
  "KTRADER_MCP_HOST",
  "KTRADER_SAMPLE_RECORDS",
  // The address that ktrader's mails come from. Everybody who gets one sees it.
  "MAIL_FROM",
  // Next.js says with it where the code runs: "nodejs" or "edge".
  "NEXT_RUNTIME",
  "NODE_ENV",
  "OWNER_LOCK",
  "RECORDER_SHIFT_MINUTES",
  "SHEPHERD_RESEARCH_HOURS",
  "SHEPHERD_TAKES_TICKETS",
  "SHEPHERD_WAKE_LIMIT_USD",
  "SITE_URL",
  "SOURCE_CONTACT",
  "STELLA_URL",
  "VERCEL_DEPLOYMENT_ID",
  "VERCEL_ENV",
  "VERCEL_GIT_COMMIT_REF",
  "VERCEL_GIT_COMMIT_SHA",
  "VERCEL_PROJECT_PRODUCTION_URL",
  "VERCEL_REGION",
  "VERCEL_URL",
]

const ROOT = path.resolve(import.meta.dirname, "..", "..", "..")
/** A setting that is read, whatever the object is called that holds them. */
const SETTING =
  /(?:(?<=[\w)\]])(?<!\bNumber|\bconstants)\??\.|\[")([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g

/** The code below a folder, without what was installed or built and without the tests. */
async function codeBelow(folder: string): Promise<string[]> {
  const entries = await readdir(path.join(ROOT, folder), {
    withFileTypes: true,
  })
  const found = await Promise.all(
    entries.map(async (entry) => {
      const name = path.join(folder, entry.name)
      if (entry.isDirectory())
        return /^(node_modules|\.next|e2e)$/.test(entry.name)
          ? []
          : await codeBelow(name)
      return /(?<!\.test)\.tsx?$/.test(entry.name) ? [name] : []
    })
  )
  return found.flat()
}

/** Every setting that the web app and the packages read, with a file that reads it. */
async function settingsRead(): Promise<Map<string, string>> {
  const files = await Promise.all(["apps/web", "packages"].map(codeBelow))
  const read = await Promise.all(
    files.flat().map(async (file) => {
      const text = await readFile(path.join(ROOT, file), "utf8")
      return [...text.matchAll(SETTING)].map(
        ([, name = ""]) => [name, file] as const
      )
    })
  )
  return new Map(read.flat())
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe("withoutSecrets", () => {
  const env = {
    CRON_SECRET: "cron-secret-value",
    DATABASE_URL: "postgres://user:password@host/db",
    BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_token",
    // Made up, and in two parts, so that no scan takes this file for one that holds a key.
    KALSHI_PRIVATE_KEY:
      "-----BEGIN PRIV" +
      "ATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIFirstLine\nSecondLineOfTheKey==\n-----END PRIVATE KEY-----",
    KALSHI_API_KEY_ID: "",
    NODE_ENV: "production-like",
    BOT_MAX_ORDER: "25",
    PGPASSWORD: "short",
  }

  it("hides every secret setting, whole or line by line", () => {
    expect(
      withoutSecrets(
        "cron-secret-value / postgres://user:password@host/db / vercel_blob_rw_token / SecondLineOfTheKey==",
        env
      )
    ).toBe("[hidden] / [hidden] / [hidden] / [hidden]")
    expect(withoutSecrets(env.KALSHI_PRIVATE_KEY, env)).not.toContain(
      "FirstLine"
    )
  })

  it("hides the AWS account where it stands without the bucket", () => {
    const bucket = { DOCUMENTS_BUCKET: "made-up-documents-123456789012" }
    expect(
      withoutSecrets(
        "arn:aws:sts::123456789012:assumed-role/web on arn:aws:s3:::made-up-documents-123456789012/a; queue /123456789012/b",
        bucket
      )
    ).toBe(
      "arn:aws:sts::[hidden]:assumed-role/web on arn:aws:s3:::[hidden]/a; queue /[hidden]/b"
    )
    expect(withoutSecrets("arn:aws:iam::210987654321:role/web", {})).toBe(
      "arn:aws:iam::[hidden]:role/web"
    )
  })

  it("hides the recorder's second token and its webhook, and no other setting of the recorder", () => {
    const recorder = {
      RECORDER_SECOND_BLOB_TOKEN: "vercel_blob_rw_second_token",
      RECORDER_NOTIFY_URL: "https://hooks.example/a-secret-path",
      RECORDER_FAMILIES: "KXBTC15M",
      RECORDER_NOTIFY_URL_NOTE: "KXBTCD-and-more",
    }
    expect(
      withoutSecrets(
        "vercel_blob_rw_second_token / https://hooks.example/a-secret-path / KXBTC15M 2027-01-05T12 / KXBTCD-and-more",
        recorder
      )
    ).toBe("[hidden] / [hidden] / KXBTC15M 2027-01-05T12 / KXBTCD-and-more")
  })

  it("hides the owner's access key, and no setting that only begins like it", () => {
    const owner = {
      // Made up for this test. It opens nothing.
      OWNER_ACCESS_KEY: "a-made-up-access-key-for-this-test-0123456789",
      OWNER_ACCESS_KEY_NOTE: "set-in-december",
    }
    expect(
      withoutSecrets(
        "a-made-up-access-key-for-this-test-0123456789 / set-in-december",
        owner
      )
    ).toBe("[hidden] / set-in-december")
  })

  it("knows a key, a token, a secret and a password by the end of the name", () => {
    // Nobody named these in the code. The next setting of this kind is hidden all the same.
    for (const name of ["NEW_KEY", "NEW_TOKEN", "NEW_SECRET", "NEW_PASSWORD"]) {
      expect(
        withoutSecrets("Refused made-up-value.", { [name]: "made-up-value" }),
        name
      ).toBe("Refused [hidden].")
      const note = { [`${name}_NOTE`]: "made-up-value" }
      expect(withoutSecrets("Refused made-up-value.", note), name).toBe(
        "Refused made-up-value."
      )
    }
  })

  it("hides every setting that the code reads, unless it is known to be open", async () => {
    const read = await settingsRead()
    for (const name of [...Object.keys(OF_PROGRAMS), "DATABASE_URL"])
      expect([...read.keys()]).toContain(name)
    const unknown = [...read].filter(
      ([name]) =>
        !OPEN.includes(name) &&
        withoutSecrets("made-up-value", { [name]: "made-up-value" }) !==
          "[hidden]"
    )
    expect(
      unknown.map(([name, file]) => `${name} in ${file}`),
      "Add each to SECRET_NAMES in server/secrets.ts, or to OPEN in this file when anyone may see its value."
    ).toEqual([])
  })

  it.each(Object.entries(OF_PROGRAMS))(
    "keeps %s out of the log and out of what the page is sent",
    (name, value) => {
      vi.stubEnv(name, value)
      const lines = loggedLines()
      logError("asking a model", new Error(`No such key: ${value}`))
      expect(lines()).toMatchObject([
        { causes: [{ message: "No such key: [hidden]" }] },
      ])
      const text = `A model answered 401: ${value}`
      const line = eventLine({
        type: "end",
        ok: false,
        text,
        costUsd: 0,
        models: [],
      })
      expect(line).toContain("A model answered 401: [hidden]")
      expect(line).not.toContain(value)
    }
  )

  it("leaves ordinary words and other settings alone", () => {
    const text = "It ran production-like for 25 seconds. That was short."
    expect(withoutSecrets(text, env)).toBe(text)
    expect(withoutSecrets("", env)).toBe("")
  })
})
