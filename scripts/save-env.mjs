/**
 * Saves every variable of an env file in AWS Parameter Store, encrypted, so that none is lost.
 *
 *   node scripts/save-env.mjs <file> <label>      for example: .env.local laptop
 *
 * They go to /ktrader/saved-env/<label>/<NAME>. It prints names and never a value, and it reads
 * each one back. One that is there with another value stays, and is named: take another label.
 * It uses the AWS profile `ktrader`, or keys in the environment.
 */
import { execFileSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseEnv } from "node:util"

const [file, label] = process.argv.slice(2)
if (!file || !/^[a-z0-9-]+$/.test(label ?? "")) {
  console.error(
    "Usage: node scripts/save-env.mjs <file> <label>. The label has small letters, digits and hyphens."
  )
  process.exit(1)
}

const env = { ...process.env, AWS_PAGER: "" }
if (!env.AWS_ACCESS_KEY_ID) env.AWS_PROFILE ??= "ktrader"
const folder = mkdtempSync(join(tmpdir(), "save-env-"))

/** The request goes through a file that only this user can read: other users can see the words of a command. */
function ssm(action, request) {
  const input = join(folder, "request.json")
  writeFileSync(input, JSON.stringify(request), { mode: 0o600 })
  const words = [
    "ssm",
    action,
    "--region",
    "us-east-2",
    "--output",
    "json",
    "--cli-input-json",
    `file://${input}`,
  ]
  return JSON.parse(
    execFileSync("aws", words, {
      env,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }) || "{}"
  )
}

function saved(Name) {
  try {
    return ssm("get-parameter", { Name, WithDecryption: true }).Parameter.Value
  } catch (error) {
    if (String(error.stderr).includes("ParameterNotFound")) return null
    throw error
  }
}

const done = {
  Saved: [],
  "Already saved": [],
  "Empty in the file, NOT saved": [],
  "Saved before with another value, NOT changed": [],
  "Failed, NOT saved": [],
}
try {
  for (const [name, value] of Object.entries(
    parseEnv(readFileSync(file, "utf8"))
  )) {
    const Name = `/ktrader/saved-env/${label}/${name}`
    try {
      if (value === "") {
        done["Empty in the file, NOT saved"].push(name)
        continue
      }
      const before = saved(Name)
      if (before === null) {
        // More than 4 KB needs the paid tier. AWS picks it only for those.
        ssm("put-parameter", {
          Name,
          Value: value,
          Type: "SecureString",
          Tier: "Intelligent-Tiering",
        })
        if (saved(Name) !== value) throw new Error("It reads back differently.")
        done["Saved"].push(name)
      } else {
        done[
          before === value
            ? "Already saved"
            : "Saved before with another value, NOT changed"
        ].push(name)
      }
    } catch (error) {
      // Only the kind of error: the rest could hold a value.
      const kind =
        /\((\w+)\)/.exec(String(error.stderr))?.[1] ??
        error.code ??
        "read back differently"
      done["Failed, NOT saved"].push(`${name} (${kind})`)
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true })
}
for (const [what, names] of Object.entries(done))
  if (names.length > 0)
    console.log(`${what}: ${names.length}\n  ${names.join("\n  ")}`)
const isWhole = Object.entries(done).every(
  ([what, names]) => !what.includes("NOT") || names.length === 0
)
process.exit(isWhole ? 0 : 2)
