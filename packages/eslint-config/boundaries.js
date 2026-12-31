import { readFileSync } from "node:fs"
import { join } from "node:path"

/**
 * Who may import whom: the import tables of docs/architecture.md and docs/platform.md
 * as lint rules. `boundaries.test.js` keeps the documents and this list the same.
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
    "agent",
  ],
  bot: ["core", "kalshi", "feeds", "db", "live", "contracts", "vault"],
  recorder: ["core", "kalshi", "feeds", "db", "live"],
  engine: ["core", "kalshi", "feeds", "db", "live", "contracts"],
  stream: ["core", "db"],
  cli: [],
  stella: ["agent"],

  "eslint-config": [],
  "typescript-config": [],

  // The private repository of this name holds ktrader as a submodule and lints with these rules.
  "@macanderson/ktrader-contracts": ["core", "contracts", "kalshi", "feeds"],
}

/** An app is a process of its own. No other workspace imports one, not even in a test. */
export const APPS = [
  "web",
  "bot",
  "recorder",
  "engine",
  "stream",
  "cli",
  "stella",
]

/** The settings of the tools, which every workspace shares. */
const TOOLS = ["eslint-config", "typescript-config"]

/** The only app that may place an order. */
const MAY_ORDER = "bot"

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
 * is no longer needed, so it can only get shorter.
 *
 * @type {readonly { workspace: string, file: string, imports: readonly string[], lane: string }[]}
 */
export const EXCEPTIONS = [
  // The web app runs the recorder's shifts. The shared part becomes a package.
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

/** @param {readonly string[]} texts */
const oneOf = (texts) =>
  `(?:${texts.map((text) => text.replaceAll(".", "\\.")).join("|")})`

/**
 * What a file of this workspace may not import, each as a pattern and the reason.
 *
 * @param {string} workspace
 * @param {{ isTest: boolean, except?: readonly string[] }} file
 * @returns {{ regex: string, message: string }[]}
 */
function forbidden(workspace, { isTest, except = [] }) {
  const row = MAY_IMPORT[workspace]
  const patterns = [
    {
      regex: `@ktrader/(?!${oneOf([workspace, ...(row ?? []), ...TOOLS])}(?:/|$))`,
      message: row
        ? `${workspace} may import ${row.join(", ") || "nothing"}. The list is in packages/eslint-config/boundaries.js.`
        : `${workspace} has no row in packages/eslint-config/boundaries.js. Say there what it may import.`,
    },
    {
      regex: `${oneOf(APPS)}(?:/|$)`,
      message:
        "Nobody imports an app. What two of them need belongs in a package.",
    },
    {
      regex:
        "(?:\\.\\./)+(?:(?:apps|packages)/|[\\w-]+/src/|web/(?:app|components|e2e|lib|worker)/)",
      message:
        "This path leaves the workspace. Import the other package by its name.",
    },
  ]
  if (workspace !== MAY_ORDER)
    patterns.push({
      regex: "@ktrader/kalshi/gateway(?:[/.]|$)",
      message: "Only apps/bot may place an order.",
    })
  if (!isTest)
    patterns.push({
      regex: "(?:.*/)?(?:testing|e2e)(?:[/.]|$)",
      message: "Only a test may import the helpers of the tests.",
    })
  const but = except.length > 0 ? `(?!${oneOf(except)}$)` : ""
  return patterns.map(({ regex, message }) => ({
    regex: `^${but}${regex}`,
    message,
  }))
}

/**
 * The same for `import("...")`, which `no-restricted-imports` does not look at.
 *
 * @param {string} workspace
 * @param {{ isTest: boolean, except?: readonly string[] }} file
 */
const forbiddenLater = (workspace, file) =>
  forbidden(workspace, file).map(({ regex, message }) => ({
    // A selector cannot hold a slash inside its pattern.
    selector: `ImportExpression[source.value=/${regex.replaceAll("/", "\\x2F")}/]`,
    message,
  }))

/**
 * A number of contracts can be a part of one, and as a float 0.29 x 100 is a hair less
 * than 29. So `contracts * CONTRACT` loses a hundredth in every comparison and every
 * `Math.floor`. This finds each such product by the name of its other side. One that goes
 * straight into `Math.round` is right: `qtyFromContracts` does just that.
 */
const PARTS = {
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

/**
 * Everything that `no-restricted-syntax` forbids in a file.
 *
 * @param {string} workspace
 * @param {{ isTest: boolean, except?: readonly string[] }} file
 */
const forbiddenSyntax = (workspace, file) => [
  ...forbiddenLater(workspace, file),
  ...(file.isTest ? [] : [PARTS]),
]

/**
 * @param {string} workspace
 * @param {{ isTest: boolean, except?: readonly string[] }} file
 * @returns {import("eslint").Linter.RulesRecord}
 */
const rulesFor = (workspace, file) => ({
  "no-restricted-imports": ["error", { patterns: forbidden(workspace, file) }],
  "no-restricted-syntax": ["error", ...forbiddenSyntax(workspace, file)],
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
 * For a config that sets `no-restricted-syntax` itself. ESLint takes the last value
 * of a rule and does not join two, so that config has to repeat this part.
 */
export const importsLater = (workspace = here()) =>
  forbiddenSyntax(workspace, { isTest: false })

/**
 * The import rules of one workspace.
 *
 * @returns {import("eslint").Linter.Config[]}
 */
export function boundaries(workspace = here()) {
  const isTest = ONLY_TESTS.includes(workspace)
  return [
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
