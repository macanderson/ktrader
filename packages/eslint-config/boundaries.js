import { readFileSync } from "node:fs"
import { join } from "node:path"

import { importRule } from "./import-rule.js"

/**
 * Who may import whom. This file is the one source of it: the lint of each workspace reads it,
 * `repository.test.js` checks every file and every package.json of the repository against it,
 * and `boundaries.test.js` keeps the import tables of docs/architecture.md and
 * docs/platform.md the same as it. The rule that reads it is in `import-rule.js`.
 *
 * Every shared config includes `boundaries()`. It finds its row by the name in the
 * package.json of the folder that ESLint runs in.
 *
 * Names are without "@ktrader/"; a name of another scope is whole. A workspace without a row may import nothing of ours.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const MAY_IMPORT = {
  core: [],
  kalshi: ["core"],
  feeds: ["core"],
  db: ["core"],
  live: ["core", "kalshi", "feeds", "db"],
  ui: ["core"],
  contracts: ["core", "kalshi", "feeds"],
  billing: ["core", "db"],
  vault: ["core", "db", "kalshi"],
  capabilities: ["core"],
  charts: ["core", "ui", "capabilities"],
  reports: ["core", "ui", "capabilities", "charts"],
  agent: [],
  "platform-tests": [
    "core",
    "kalshi",
    "feeds",
    "db",
    "live",
    "contracts",
    "billing",
    "vault",
  ],

  web: [
    "core",
    "kalshi",
    "feeds",
    "db",
    "live",
    "ui",
    "billing",
    "vault",
    "capabilities",
    "charts",
    "reports",
    "agent",
  ],
  bot: ["core", "kalshi", "feeds", "db", "live", "contracts", "vault"],
  recorder: ["core", "kalshi", "feeds", "db", "live"],
  "gap-scan": ["core", "kalshi", "db", "live"],
  engine: ["core", "kalshi", "feeds", "db", "live", "contracts"],
  stream: ["core", "db"],
  cli: [],
  stella: ["agent"],

  "eslint-config": [],
  "share-out": [],
  "typescript-config": [],

  // The private repository of this name holds ktrader as a submodule and lints with these rules.
  "@macanderson/ktrader-contracts": ["core", "contracts", "kalshi", "feeds"],
}

/** An app is a process of its own. No other workspace imports one, not even in a test. */
export const APPS = [
  "web",
  "bot",
  "recorder",
  "gap-scan",
  "engine",
  "stream",
  "cli",
  "stella",
]

/** What the tools need, which every workspace shares. */
export const TOOLS = ["eslint-config", "share-out", "typescript-config"]

/**
 * Modules that only apps/bot may import, with everything below them. In the package that
 * holds one, only its own tests may.
 */
export const BOT_ONLY = [
  { workspace: "kalshi", module: "gateway", why: "It places real orders." },
  {
    workspace: "vault",
    module: "open",
    why: "It reads customers' Kalshi keys.",
  },
]

/**
 * The files that may import a module whose name is known only when they run: the loader for
 * packages of contract types, and the check of the migrations, which reads its sample rows
 * as an older commit has them.
 */
export const LOADERS = [
  { workspace: "contracts", file: "src/load.ts" },
  { workspace: "db", file: "scripts/upgrade-check.ts" },
]

/** The scope of the private packages. They are named in a setting, never in the code. */
export const PRIVATE_SCOPE = "@macanderson/"

/** A workspace that is nothing but tests. */
const ONLY_TESTS = ["platform-tests"]

/** Files that may use the helpers of the tests: the tests, the helpers and the tools that run them. */
const TESTS = [
  "**/*.test.*",
  "**/*.e2e.*",
  "**/testing/**",
  "**/testing.*",
  "**/e2e/**",
  "playwright.config.*",
  "vitest.config.*",
]

/**
 * What breaks the rules today, file by file. `lane` is the lane of the repair plan
 * that removes it. Do not add to this list. `boundaries.test.js` fails when a line
 * is no longer needed, so it can only get shorter. A package.json may name an app only
 * while a line here imports from it (`repository.test.js`).
 *
 * @type {readonly { workspace: string, file: string, imports: readonly string[], lane: string }[]}
 */
export const EXCEPTIONS = [
  // The web app and the recorder: the web app's jobs `record` and `pack` (apps/web/jobs.json) run
  // the recorder's shifts in its own process, so these files need its code. They are not a row of
  // MAY_IMPORT, because no other file of the web app may. They go with the two jobs
  // (docs/recorder-on-aws.md), and with them "recorder" in apps/web/package.json.
  {
    workspace: "web",
    file: "app/api/cron/pack/route.ts",
    imports: ["recorder/shift"],
    lane: "2D",
  },
  {
    workspace: "web",
    file: "app/api/cron/pack/route.test.ts",
    imports: ["recorder/shift/testing/lines", "recorder/shift/testing/parts"],
    lane: "2D",
  },
  {
    workspace: "web",
    file: "app/api/cron/record/route.ts",
    imports: ["recorder/shift"],
    lane: "2D",
  },
  {
    workspace: "web",
    file: "app/api/cron/record/route.test.ts",
    imports: ["recorder/shift"],
    lane: "2D",
  },
  {
    workspace: "web",
    file: "app/api/cron/vercel.test.ts",
    imports: ["recorder/shift"],
    lane: "2D",
  },
  {
    workspace: "web",
    file: "app/api/recorder/health/health.ts",
    imports: ["recorder/shift"],
    lane: "2D",
  },
  {
    workspace: "web",
    file: "app/api/recorder/health/health.test.ts",
    imports: [
      "recorder/shift",
      "recorder/shift/testing/lines",
      "recorder/shift/testing/parts",
    ],
    lane: "2D",
  },

  // Made-up records that the browser tests ask the running app for.
  {
    workspace: "web",
    file: "app/api/bot/tools.ts",
    imports: ["../../../e2e/bot-samples"],
    lane: "2C",
  },
  {
    workspace: "web",
    file: "app/journal/sources.ts",
    imports: ["../../e2e/journal-lab-samples"],
    lane: "2C",
  },
  {
    workspace: "web",
    file: "app/reports/tools.ts",
    imports: ["../../e2e/reports-samples"],
    lane: "2C",
  },
  // The gallery and the practice mode run on the samples of the engine's tests.
  {
    workspace: "web",
    file: "app/kit/flow-samples.ts",
    imports: ["@ktrader/core/testing/random"],
    lane: "2C",
  },
  {
    workspace: "web",
    file: "app/kit/samples.ts",
    imports: ["@ktrader/core/testing/random"],
    lane: "2C",
  },
  {
    workspace: "web",
    file: "worker/practice-source.ts",
    imports: [
      "@ktrader/core/learning/testing",
      "@ktrader/core/testing/scenario",
    ],
    lane: "2C",
  },

  // A stand-in for an exchange that only tests use. It belongs in a testing folder.
  {
    workspace: "core",
    file: "src/sim/unreliable-exchange.ts",
    imports: ["../testing/random"],
    lane: "4A",
  },
]

/**
 * A number of contracts can be a part of one, and as a float 0.29 x 100 is a hair less
 * than 29. So `contracts * CONTRACT` loses a hundredth in every comparison and every
 * `Math.floor`. This finds each such product by the name of its other side. One that goes
 * straight into `Math.round` is right: `qtyFromContracts` does just that.
 *
 * No import rule. It is here because every shared config includes this file. ESLint takes
 * the last value of a rule and does not join two, so `library.js` has to repeat this one.
 */
export const PARTS = {
  selector: [
    ["left", "right"],
    ["right", "left"],
  ]
    .map(
      ([count, one]) =>
        `BinaryExpression[operator='*'][${one}.name='CONTRACT']:matches([${count}.name=/contracts$/i], [${count}.property.name=/contracts$/i])`
    )
    .map(
      (product) =>
        `${product}:not(CallExpression[callee.property.name='round'] > *)`
    )
    .join(", "),
  message:
    "Use qtyFromContracts(contracts) from @ktrader/core/units: 0.29 * CONTRACT is a hair less than 29.",
}

const PLUGIN = {
  rules: {
    boundaries: importRule({
      mayImport: MAY_IMPORT,
      apps: APPS,
      tools: TOOLS,
      botOnly: BOT_ONLY,
      loaders: LOADERS,
      privateScope: PRIVATE_SCOPE,
    }),
  },
}

/**
 * @param {string} workspace
 * @param {{ isTest: boolean, except?: readonly string[] }} file
 * @returns {import("eslint").Linter.RulesRecord}
 */
const rulesFor = (workspace, file) => ({
  "ktrader/boundaries": ["error", { workspace, ...file }],
  // A test writes its numbers out.
  "no-restricted-syntax": file.isTest ? "off" : ["error", PARTS],
})

/** The name of the workspace that ESLint runs in, without "@ktrader/". */
function here() {
  /** @type {{ name: string }} */
  const { name } = JSON.parse(
    readFileSync(join(process.cwd(), "package.json"), "utf8")
  )
  return name.replace("@ktrader/", "")
}

/**
 * The import rules of one workspace.
 *
 * @returns {import("eslint").Linter.Config[]}
 */
export function boundaries(workspace = here()) {
  const isTest = ONLY_TESTS.includes(workspace)
  return [
    { plugins: { ktrader: PLUGIN } },
    {
      files: ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"],
      rules: rulesFor(workspace, { isTest }),
    },
    { files: TESTS, rules: rulesFor(workspace, { isTest: true }) },
    ...EXCEPTIONS.filter((one) => one.workspace === workspace).map(
      ({ file, imports }) => ({
        files: [file],
        rules: rulesFor(workspace, {
          isTest: file.includes(".test."),
          except: imports,
        }),
      })
    ),
  ]
}
