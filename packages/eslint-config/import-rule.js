import { posix, relative, sep } from "node:path"

import {
  BOT_ONLY,
  LOADER,
  MAY_IMPORT,
  OUTSIDE,
  PRIVATE_SCOPE,
  TOOLS,
} from "./table.js"

const SCOPE = "@ktrader/"

/** @param {string} path */
const workspaceOf = (path) => path.split("/").slice(0, 2).join("/")

/**
 * The folder behind the name of a package: `@ktrader/core` is `packages/core`. The
 * recorder is the one app that others import.
 *
 * @param {string} name
 */
const folderOf = (name) =>
  name === "recorder" ? "apps/recorder" : `packages/${name}`

/**
 * What is wrong with one import, as a sentence. Null when it is allowed.
 *
 * @param {string} file The importing file, from the root of the repository.
 * @param {string} specifier What it imports.
 * @returns {string | null}
 */
export function importProblem(file, specifier) {
  const home = workspaceOf(file)
  const allowed = MAY_IMPORT[home] ?? (OUTSIDE.includes(home) ? [] : undefined)
  if (!allowed)
    return `${home} is not in packages/platform-tests/boundaries/table.js. Say there, and in packages/eslint-config/boundaries.js, what it may import. A folder without a package.json goes into OUTSIDE there.`

  if (specifier.startsWith(PRIVATE_SCOPE))
    return "Private packages are never imported by name. The loader finds them through the setting CONTRACT_PACKAGES."

  if (specifier.startsWith(".")) {
    const target = posix.join(posix.dirname(file), specifier)
    if (!target.startsWith(`${home}/`))
      return `This path leaves ${home}. Import the other package by its name.`
    return botOnlyProblem(file, home, target.slice(home.length + 1))
  }

  const [name, ...path] = specifier.startsWith(SCOPE)
    ? specifier.slice(SCOPE.length).split("/")
    : specifier.split("/")
  const isOurs = specifier.startsWith(SCOPE) || name === "recorder"
  if (!isOurs || name === undefined) return null
  const target = folderOf(name)
  if (target !== home && !allowed.includes(name) && !TOOLS.includes(name))
    return `${home} may not import ${specifier.startsWith(SCOPE) ? SCOPE : ""}${name}. The list is in packages/platform-tests/boundaries/table.js, and again in packages/eslint-config/boundaries.js.`
  return botOnlyProblem(file, target, `src/${path.join("/")}`)
}

/**
 * @param {string} file
 * @param {string} workspace The workspace of the imported file.
 * @param {string} path The imported file inside it.
 */
function botOnlyProblem(file, workspace, path) {
  const module = path
    .replace(/^src\//, "")
    .replace(/\.[cm]?[jt]sx?$/, "")
    .replace(/\/index$/, "")
  const secret = BOT_ONLY.find(
    (one) =>
      one.workspace === workspace &&
      (module === one.module || module.startsWith(`${one.module}/`))
  )
  if (!secret || workspaceOf(file) === "apps/bot") return null
  // The module itself, its parts and the tests next to it.
  const inside = file.slice(workspace.length + 1)
  const isOwn =
    workspaceOf(file) === workspace &&
    (inside.startsWith(`src/${secret.module}/`) ||
      inside.startsWith(`src/${secret.module}.`) ||
      inside.startsWith("src/testing/") ||
      /\.test\.tsx?$/.test(inside))
  return isOwn
    ? null
    : `Only apps/bot may import ${secret.module} of ${workspace}. ${secret.why}`
}

/**
 * The text of a string that is written out in the code. Null when it is put together
 * while the program runs.
 *
 * @param {any} node
 * @returns {string | null}
 */
function textOf(node) {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0)
    return node.quasis[0].value.cooked
  if (node?.type === "TSLiteralType") return textOf(node.literal)
  return null
}

/** Whether this calls `require`, `require.resolve` or `import.meta.resolve`. @param {any} callee */
function isRequire(callee) {
  if (callee.type === "Identifier") return callee.name === "require"
  return (
    callee.type === "MemberExpression" &&
    callee.property.type === "Identifier" &&
    callee.property.name === "resolve" &&
    ((callee.object.type === "Identifier" &&
      callee.object.name === "require") ||
      callee.object.type === "MetaProperty")
  )
}

/** @type {import("eslint").Rule.RuleModule} */
export const boundaries = {
  meta: {
    type: "problem",
    docs: { description: "Keeps every part to the packages it may import" },
    schema: [],
  },
  create(context) {
    const file = relative(context.cwd, context.filename).split(sep).join("/")

    /** @param {any} source */
    const check = (source) => {
      const specifier = textOf(source)
      const message =
        specifier !== null
          ? importProblem(file, specifier)
          : file === LOADER
            ? null
            : `Write out the name of what is imported. Only ${LOADER} may import something whose name is known only when it runs.`
      if (message !== null) context.report({ node: source, message })
    }

    /** @type {Record<string, (node: any) => void>} */
    const visitors = {
      ImportDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => {
        if (node.source) check(node.source)
      },
      ImportExpression: (node) => check(node.source),
      // `import("a").B` in a type, and `import a = require("a")`.
      TSImportType: (node) => check(node.source ?? node.argument),
      TSExternalModuleReference: (node) => check(node.expression),
      CallExpression: (node) => {
        const [first] = node.arguments
        if (first && isRequire(node.callee)) check(first)
      },
    }
    return visitors
  },
}
