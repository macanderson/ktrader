#!/usr/bin/env node
/**
 * Lets agents outside of the web app reach the owner's ktrader. A person runs it on their own
 * computer, from anywhere inside their checkout: `node scripts/agent-access.mjs`.
 *
 * With `--widget` it does the same for the widgets of `apps/widget`, with two passwords of
 * their own: they open the summary of the bots and nothing else, and can be replaced alone. It
 * then puts the setup code, which holds both, on the clipboard of a Mac.
 *
 * It makes two random passwords, saves them in `.env.local` at the root of the checkout, puts
 * them on the Vercel project through the Vercel CLI, deploys production again and asks the app
 * whether they work. Run again, it keeps the passwords it finds and does only what is missing.
 * `--new` makes new ones. Then every agent needs the new ones, and the old way past Vercel's
 * login is taken back, by a later run when this one fails before that.
 *
 * No password is printed, and none is an argument of another program, where `ps` shows it.
 * `docs/agent.md`, "Set it up", says what each password is for.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { randomInt } from "node:crypto"
import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import process from "node:process"
import { setTimeout as wait } from "node:timers/promises"
import { parseEnv } from "node:util"

const TEAM = "oxagen-inc"
const PROJECT = "ktrader"
const SITE = "https://ktrader-alpha.vercel.app"

const IS_WIDGET = process.argv.includes("--widget")

/**
 * `token` and `bypass` are names in `.env.local`, for agents those that apps/cli reads.
 * `setting` is what the web app calls the token, and `path` an address that it opens.
 */
const {
  token: TOKEN,
  bypass: BYPASS,
  setting: SETTING,
  path: PATH,
} = IS_WIDGET
  ? {
      ...{ token: "KTRADER_WIDGET_TOKEN", bypass: "KTRADER_WIDGET_BYPASS" },
      ...{ setting: "KTRADER_WIDGET_TOKEN", path: "/api/bots/summary" },
    }
  : {
      ...{ token: "KTRADER_TOKEN", bypass: "VERCEL_AUTOMATION_BYPASS_SECRET" },
      ...{ setting: "AGENT_ACCESS_TOKEN", path: "/api/capabilities" },
    }
/** Those that `--new` replaced and Vercel still has, with commas between. Gone once they are taken back. */
const REPLACED = `${BYPASS}_OLD`

/** Vercel takes a bypass of exactly 32 letters and digits. ktrader takes a token from 32 on. */
const SHAPE = { [TOKEN]: /^\S{32,}$/, [BYPASS]: /^[A-Za-z0-9]{32}$/ }
const LENGTH = { [TOKEN]: 48, [BYPASS]: 32 }

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

class Problem extends Error {}

const say = (text) => console.log(text)

const randomPassword = (length) =>
  Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)]).join("")

/** The checkout that the command was typed in. The script itself can lie somewhere else. */
function findRoot() {
  try {
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (existsSync(join(root, "apps/cli/bin/ktrader.mjs"))) return root
  } catch {
    // Not in a repository: the same answer as in another one.
  }
  throw new Problem(
    "Run this inside your ktrader folder: cd ~/Projects/ktrader"
  )
}

const isLineOf = (name) => (line) =>
  new RegExp(`^\\s*(export\\s+)?${name}\\s*=`).test(line)

const linesOf = (text) =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n")

/** The passwords in `.env.local`, and new ones for those that are missing. Saved before Vercel has them. */
function savePasswords(root, isNew) {
  const path = join(root, ".env.local")
  if (
    spawnSync("git", ["check-ignore", "-q", ".env.local"], { cwd: root })
      .status !== 0
  )
    throw new Problem(
      "Git does not ignore .env.local here, so the passwords could be committed. Nothing was done."
    )
  const before = existsSync(path) ? readFileSync(path, "utf8") : ""
  const saved = parseEnv(before)
  const passwords = {}
  const lines = linesOf(before)
  const put = (name, value) => {
    const line = `${name}=${value}`
    const at = lines.findIndex(isLineOf(name))
    if (at === -1) lines.push(line)
    else lines[at] = line
  }
  const replaced = (saved[REPLACED] ?? "")
    .split(",")
    .filter((one) => SHAPE[BYPASS].test(one))
  for (const name of [TOKEN, BYPASS]) {
    const keeps = !isNew && SHAPE[name].test(saved[name] ?? "")
    passwords[name] = keeps ? saved[name] : randomPassword(LENGTH[name])
    if (!keeps) put(name, passwords[name])
  }
  // In the same write: a run that fails later must not lose sight of the old one.
  if (isNew && SHAPE[BYPASS].test(saved[BYPASS] ?? "")) {
    replaced.push(saved[BYPASS])
    put(REPLACED, replaced.join(","))
  }
  const after = `${lines.join("\n")}\n`
  if (after !== before) writeFileSync(path, after, { mode: 0o600 })
  chmodSync(path, 0o600)
  return { path, passwords, replaced }
}

/** Takes the line with the replaced ones out of `.env.local`. */
function forgetReplaced(path) {
  const lines = linesOf(readFileSync(path, "utf8"))
  const left = lines.filter((line) => !isLineOf(REPLACED)(line))
  if (left.length < lines.length) writeFileSync(path, `${left.join("\n")}\n`)
}

/** The installed Vercel CLI, or the newest one through npx. */
function findVercel() {
  const has = spawnSync("vercel", ["--version"], { stdio: "ignore" })
  return has.error ? ["npx", "--yes", "vercel@latest"] : ["vercel"]
}

function connect(hidden) {
  const [program, ...first] = findVercel()
  const hide = (text) =>
    hidden().reduce((left, one) => left.replaceAll(one, "[password]"), text)

  function run(args, input) {
    const { status, stdout, stderr } = spawnSync(
      program,
      [...first, ...args, "--scope", TEAM],
      { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 }
    )
    if (status === 0) return stdout
    throw new Problem(
      [
        `Vercel refused: vercel ${args.join(" ")}`,
        hide(`${stderr ?? ""}\n${stdout ?? ""}`).trim(),
        `Your Vercel account needs access to the team ${TEAM}. An old Vercel CLI may not know this command: npm i -g vercel@latest`,
      ].join("\n")
    )
  }

  return {
    /** Asks in the browser when nobody is signed in. */
    signIn() {
      const who = [...first, "whoami"]
      if (spawnSync(program, who, { stdio: "ignore" }).status === 0) return
      spawnSync(program, [...first, "login"], { stdio: "inherit" })
      if (spawnSync(program, who, { stdio: "ignore" }).status !== 0)
        throw new Problem("Nobody is signed in to Vercel. Run: vercel login")
    },
    api(path, method = "GET", body) {
      const sends = body === undefined ? [] : ["--input", "-"]
      const answer = run(
        ["api", path, "-X", method, "--raw", ...sends],
        body && JSON.stringify(body)
      )
      return answer.trim() === "" ? {} : JSON.parse(answer)
    },
    redeploy: (url) =>
      run(["redeploy", url, "--environment", "production"]).trim(),
  }
}

/** Null when the app answers as it should. */
async function problemOf(passwords) {
  try {
    const answer = await fetch(`${SITE}${PATH}`, {
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${passwords[TOKEN]}`,
        "x-vercel-protection-bypass": passwords[BYPASS],
      },
      redirect: "error",
    })
    if (answer.ok) return null
    const said = await answer.text()
    return said.includes('"protection"')
      ? "Vercel's login still refuses it."
      : `ktrader answered with ${answer.status}.`
  } catch {
    return `${SITE} did not answer.`
  }
}

async function main(args) {
  const isNew = args.includes("--new")
  if (args.some((one) => !["--new", "--widget"].includes(one)))
    throw new Problem("Usage: node scripts/agent-access.mjs [--widget] [--new]")
  const root = findRoot()
  const known = []
  const vercel = connect(() => known)
  vercel.signIn()
  // Before anything is written: this fails when the account cannot see the project.
  const project = vercel.api(`/v9/projects/${PROJECT}`)

  const { path, passwords, replaced } = savePasswords(root, isNew)
  const at = `/v1/projects/${project.id}/protection-bypass`
  const bypasses = project.protectionBypass ?? {}
  // Those of the other mode too: Vercel can name any of them in an error.
  known.push(...Object.values(passwords), ...replaced, ...Object.keys(bypasses))
  say(`Saved both passwords in ${path}`)

  /**
   * Only once the new passwords work, so that whoever uses an old one is not shut out by a run
   * that failed. That run left its old ones in the file, for the next one that ends well.
   */
  const takeBack = () => {
    const left = replaced.filter(
      (one) => one !== passwords[BYPASS] && Object.hasOwn(bypasses, one)
    )
    // One bypass is always the default of the project, and the default cannot be taken back. The
    // agents' one takes its place. The widgets' one does only where theirs was it: they came first.
    // Vercel leaves `isEnvVar` out for a default from before it had several.
    const wasDefault = left.some((one) => bypasses[one].isEnvVar !== false)
    if (left.length > 0 && (!IS_WIDGET || wasDefault)) {
      const update = { secret: passwords[BYPASS], isEnvVar: true }
      vercel.api(at, "PATCH", { update })
    }
    for (const secret of left)
      vercel.api(at, "PATCH", { revoke: { secret, regenerate: false } })
    forgetReplaced(path)
    return left.length > 0
  }

  if ((await problemOf(passwords)) === null) {
    say(
      takeBack()
        ? "ktrader already takes them. The old way past Vercel's login is taken back."
        : "ktrader already takes them. Nothing to change in Vercel."
    )
    return finish(path, passwords)
  }

  if (!Object.hasOwn(bypasses, passwords[BYPASS]))
    vercel.api(at, "PATCH", { generate: { secret: passwords[BYPASS] } })
  say("Vercel's login lets the bypass password through.")

  vercel.api(`/v10/projects/${project.id}/env?upsert=true`, "POST", {
    key: SETTING,
    value: passwords[TOKEN],
    type: "sensitive",
    target: ["production"],
  })
  say(`${SETTING} is set for production.`)

  // The newest one and not the one that is live: a merge may be deploying right now, and an
  // older commit must not take its place.
  const { deployments = [] } = vercel.api(
    `/v6/deployments?projectId=${project.id}&target=production&limit=20`
  )
  const newest = deployments.find(
    ({ state, readyState }) =>
      !["ERROR", "CANCELED", "DELETED"].includes(state ?? readyState)
  )
  if (!newest) throw new Problem("There is no production deployment to repeat.")
  say("Deploying production again. This takes a few minutes.")
  vercel.redeploy(newest.url)

  let problem = await problemOf(passwords)
  for (let tries = 1; problem !== null && tries < TRIES; tries += 1) {
    await wait(PAUSE_MS)
    problem = await problemOf(passwords)
  }
  if (problem !== null)
    throw new Problem(
      `${problem} The passwords are saved and set. Look at the newest deployment in Vercel, then run this again.`
    )
  takeBack()
  say("ktrader takes both passwords.")
  finish(path, passwords)
}

/** The site can need a moment to move to the new deployment. */
const TRIES = 13
const PAUSE_MS = Number(process.env.KTRADER_TEST_PAUSE_MS ?? 5000)

const HOST = new URL(SITE).host
const finish = (path, passwords) =>
  IS_WIDGET ? handSetupCode(passwords) : tellAgents(path)

/** What the app of `apps/widget` takes: `Access.init(setupCode:)` in Access.swift there reads it. */
function handSetupCode(passwords) {
  const code = Buffer.from(
    JSON.stringify({
      ...{ address: SITE, token: passwords[TOKEN], bypass: passwords[BYPASS] },
    })
  ).toString("base64url")
  const { error, status } = spawnSync("pbcopy", { input: code })
  if (error || status !== 0)
    throw new Problem(
      "Both passwords work, but the setup code could not be copied. Run this again on a Mac."
    )
  say(`
The setup code is on the clipboard. Open ktrader on this Mac or on your iPhone and press
Paste. What you copy on a Mac can be pasted on an iPhone with the same Apple Account.

It shows how your bots do and can change nothing. Never paste it into a chat.`)
}

const tellAgents = (path) =>
  say(`
On this computer:
  node --env-file=${path} apps/cli/bin/ktrader.mjs bot_status --bot paper

For cloud sessions, save two network secrets for ${HOST} in the settings of the
cloud environment. On a Mac, these copy each value:
  1. Bearer token, header Authorization:
     grep '^${TOKEN}=' ${path} | cut -d= -f2- | tr -d '\\n' | pbcopy
  2. Header x-vercel-protection-bypass, with no word before the value:
     grep '^${BYPASS}=' ${path} | cut -d= -f2- | tr -d '\\n' | pbcopy

Whoever has both can start and stop the bot, with real money too. Never paste them into a chat.`)

try {
  await main(process.argv.slice(2))
} catch (error) {
  if (!(error instanceof Problem)) throw error
  console.error(error.message)
  process.exitCode = 1
}
