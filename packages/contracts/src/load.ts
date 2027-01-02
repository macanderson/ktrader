/**
 * Loads packages of contract types by name when a process starts.
 *
 * The names come from the setting CONTRACT_PACKAGES. The engine reads it, and does not
 * start when a package that it names is missing: a process that quietly leaves out a
 * contract type would look healthy and send no signal for it. The bot loads them in a process
 * of their own (`apps/bot/src/package-odds-main.ts`) and trades on without one: only the
 * strategies that go by its odds then buy nothing, and say why.
 */
import { packageProblems } from "./package"
import type { ContractPackage } from "./package"
import { ContractPackageError, createRegistry } from "./registry"
import type { Registry } from "./registry"

/** The setting that names the packages, with commas between them. */
export const PACKAGES_SETTING = "CONTRACT_PACKAGES"

export type ImportModule = (name: string) => Promise<unknown>

/** The name of an installed package, with a path inside it or without. Never a file, an address or a module of Node.js. */
const PACKAGE_NAME = /^@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*(\/[a-z0-9][\w-]*)*$/

const importInstalled: ImportModule = (name) => import(name) as Promise<unknown>

/** The names in the setting, each once. */
export const packageNames = (setting: string | undefined): string[] => [
  ...new Set((setting ?? "").split(",").flatMap((name) => name.trim() || [])),
]

/** Throws a `ContractPackageError` that lists everything that is wrong. */
export async function loadContracts(
  names: readonly string[],
  importModule: ImportModule = importInstalled
): Promise<Registry> {
  if (names.length === 0)
    throw new ContractPackageError([
      `${PACKAGES_SETTING} is not set. Set it to the packages of contract types to load, with commas between them, such as @ktrader/contracts/sample.`,
    ])
  const loaded = await Promise.all(
    names.map((name) => load(name, importModule))
  )
  const problems = loaded.flatMap((one) =>
    "problems" in one ? one.problems : []
  )
  if (problems.length > 0) throw new ContractPackageError(problems)
  return createRegistry(
    loaded.flatMap((one) => ("contracts" in one ? [one.contracts] : []))
  )
}

type Loaded = { contracts: ContractPackage } | { problems: string[] }

async function load(name: string, importModule: ImportModule): Promise<Loaded> {
  if (!PACKAGE_NAME.test(name))
    return {
      problems: [
        `${PACKAGES_SETTING} holds ${JSON.stringify(name)}, which is not the name of a package such as @ktrader/contracts/sample.`,
      ],
    }
  let exported: unknown
  try {
    exported = await importModule(name)
  } catch (error) {
    return {
      problems: [
        isNotInstalled(error, name)
          ? `${PACKAGES_SETTING} names ${name}, which is not installed here.`
          : `The package ${name} could not be loaded. ${error instanceof Error ? error.message : String(error)}`,
      ],
    }
  }
  const contracts: unknown =
    typeof exported === "object" && exported !== null && "contracts" in exported
      ? exported.contracts
      : undefined
  const problems = packageProblems(contracts)
  return problems.length === 0
    ? { contracts: contracts as ContractPackage }
    : {
        problems: problems.map(
          (problem) => `The package ${name} cannot be used. ${problem}`
        ),
      }
}

/** Tells a package that is not there from one that is there and lacks something itself. */
function isNotInstalled(error: unknown, name: string): boolean {
  if (!(error instanceof Error) || !("code" in error)) return false
  if (error.code === "ERR_PACKAGE_PATH_NOT_EXPORTED") return true
  const root = name.split("/").slice(0, 2).join("/")
  return (
    (error.code === "ERR_MODULE_NOT_FOUND" ||
      error.code === "MODULE_NOT_FOUND") &&
    (error.message.includes(`'${root}'`) || error.message.includes(`'${name}'`))
  )
}
