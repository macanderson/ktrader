/**
 * Which part of the repository may import which, for the rule in `rule.js` and the check of
 * every package.json. `packages/eslint-config/boundaries.js` has the same list for the lint of
 * each workspace. A new workspace or import has to be added to both: `boundaries.test.ts`
 * fails when they differ. One difference is meant: here the web app may import the recorder,
 * and there only the files in `EXCEPTIONS` may.
 */

/**
 * The packages that each workspace may import, by folder. Its own name and the shared
 * settings in `TOOLS` are always allowed.
 *
 * @type {Readonly<Record<string, readonly string[]>>}
 */
export const MAY_IMPORT = {
  // Pure: no clock, no network, no other package.
  "packages/core": [],
  "packages/kalshi": ["core"],
  "packages/feeds": ["core"],
  "packages/db": ["core"],
  "packages/ui": ["core"],
  "packages/live": ["core", "kalshi", "feeds", "db"],
  // Models are market work. They know no database and no account.
  "packages/contracts": ["core", "kalshi", "feeds"],
  "packages/billing": ["core", "db"],
  "packages/vault": ["core", "db", "kalshi"],
  // Contracts of what the backend can do. No storage, so that every surface can read them.
  "packages/capabilities": ["core"],
  // Stella and the model providers. It knows nothing of trading.
  "packages/agent": [],

  // No contracts: a page never holds a model or a strategy.
  "apps/web": [
    "core",
    "kalshi",
    "feeds",
    "live",
    "db",
    "ui",
    "recorder",
    "billing",
    "vault",
    "capabilities",
    "agent",
  ],
  // It knows the web app's address and nothing else of this repository.
  "apps/cli": [],
  // Coding sessions. It knows nothing of trading.
  "apps/stella": ["agent"],
  "apps/engine": ["core", "contracts", "kalshi", "feeds", "live", "db"],
  // Neither Kalshi nor a model: it only passes on what the engine has published.
  "apps/stream": ["core", "db"],
  // `feeds` is for the price watch of today's bot. It goes once the bot follows the engine.
  "apps/bot": ["core", "contracts", "kalshi", "feeds", "live", "db", "vault"],
  "apps/recorder": ["core", "kalshi", "feeds", "live", "db"],

  // Tests of everything together, from the outside.
  "packages/platform-tests": [
    "core",
    "kalshi",
    "feeds",
    "live",
    "db",
    "contracts",
    "billing",
    "vault",
  ],

  "packages/eslint-config": [],
  "packages/typescript-config": [],
}

/**
 * Folders with JavaScript that are no workspace: a program in another language whose tests
 * run under `node --test`. They have no package.json, so `MAY_IMPORT` cannot list them
 * (`boundaries.test.ts` holds that list to the workspaces). They import nothing of ours.
 */
export const OUTSIDE = ["apps/lake"]

/** Settings of the tools, which every workspace shares. */
export const TOOLS = ["eslint-config", "typescript-config"]

/**
 * Modules that only the bot may import, with everything below them. In the package that
 * holds one, only its own tests may.
 */
export const BOT_ONLY = [
  {
    workspace: "packages/kalshi",
    module: "gateway",
    why: "It places real orders.",
  },
  {
    workspace: "packages/vault",
    module: "open",
    why: "It reads customers' Kalshi keys.",
  },
]

/**
 * The one file that may import a module whose name is known only when it runs: the
 * loader for packages of contract types.
 */
export const LOADER = "packages/contracts/src/load.ts"

/** The scope of the private packages. They are named in a setting, never in the code. */
export const PRIVATE_SCOPE = "@macanderson/"
