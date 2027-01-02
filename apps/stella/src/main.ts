/** Starts Stella's server. README.md says how it is set up on AWS. */
import { randomBytes } from "node:crypto"
import path from "node:path"

import { openCheckouts } from "./checkout"
import { command, commandAs } from "./command"
import { readConfig } from "./config"
import { openDoor } from "./door"
import { openGitHub } from "./github"
import { openIssues } from "./issues"
import { NO_SECRETS, readSecrets, type Secrets } from "./secrets"
import { openSessions } from "./sessions"
import { openStore, type Saved } from "./store"
import { runTurn } from "./turn"

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

const config = readConfig(process.env)
const now = (): number => Date.now()
/** The journal of systemd keeps it. */
const say = (line: string): void => {
  process.stdout.write(`${line}\n`)
}
const report = (what: string, error: unknown): void => {
  say(`${what}: ${error instanceof Error ? error.message : String(error)}`)
}
const run = commandAs(config.as)
let secrets: Secrets = NO_SECRETS

/** What every program of a session gets. Of ours only what it needs, so nothing slips in. */
const plainEnv = (): NodeJS.ProcessEnv => ({
  PATH: process.env.PATH,
  LANG: "C.UTF-8",
  HOME: path.join(config.dir, "home"),
  GH_CONFIG_DIR: path.join(config.runDir, "gh"),
  GH_PROMPT_DISABLED: "1",
  GIT_TERMINAL_PROMPT: "0",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
})
const envOf = ({ id, repository }: Saved): NodeJS.ProcessEnv => ({
  ...plainEnv(),
  ...secrets.env,
  ...secrets.models,
  // Stella keeps every other secret from the commands it runs.
  STELLA_SUBPROCESS_ENV_ALLOW: Object.keys(secrets.env).join(","),
  ...(config.trusted.includes(
    repository.split("/")[0]?.toLowerCase() ?? ""
  ) && { STELLA_TRUST_PROJECT: "1" }),
  CODING_SESSION: id,
  CODING_LOCAL_PORT: config.localPort.toString(),
})

const github = openGitHub({
  dir: path.join(config.runDir, "gh"),
  run: (file, args) => run(file, args, { env: plainEnv() }),
  now,
})
const sessions = openSessions({
  store: openStore(config.dir),
  checkouts: openCheckouts({ dir: config.dir, run, env: plainEnv }),
  github,
  secrets: () => secrets,
  envOf,
  run,
  runTurn,
  stella: [...config.as, "stella"],
  overlayOf: (effort) => path.join(config.efforts, `${effort}.toml`),
  atOnce: config.atOnce,
  turnLimitMs: config.turnMinutes * MINUTE_MS,
  parameters: config.parameters,
  now,
  newId: () => randomBytes(4).toString("hex"),
  report,
})

async function readKeys(): Promise<void> {
  try {
    secrets = await readSecrets(command, config.parameters, config.region)
  } catch (error) {
    report("reading the keys", error)
  }
  if (secrets.app)
    await github.refresh(secrets.app).catch((error: unknown) => {
      report("the sign-in to GitHub", error)
    })
}

/** One after the other: never twice at the same time. */
function every(ms: number, work: () => Promise<void>): void {
  const again = async (): Promise<void> => {
    await work().catch((error: unknown) => {
      report("the work of every minute", error)
    })
    setTimeout(() => void again(), ms)
  }
  setTimeout(() => void again(), ms)
}

/** Stella refuses a model that is not in its list, so the list has to be newer than the newest model. */
const learnModels = (): Promise<void> =>
  run("stella", ["models", "refresh"], { env: plainEnv() }).then(
    () => undefined,
    (error: unknown) => {
      report("the list of models", error)
    }
  )

await Promise.all([readKeys(), learnModels()])
sessions.goOn()
every(MINUTE_MS, async () => {
  await readKeys()
  await sessions.watch()
})
every(HOUR_MS, async () => {
  await learnModels()
  await sessions.tidy()
})

openDoor({
  sessions,
  token: () => secrets.token,
  engine: config.engine,
  issues: openIssues({ app: () => secrets.app, now }),
  report,
}).listen(config.port)
openDoor({ sessions, token: null, engine: null, issues: null, report }).listen(
  config.localPort,
  "127.0.0.1"
)
say(`Stella's server listens on port ${config.port}.`)
