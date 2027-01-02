/**
 * The lint rule that refuses what `boundaries.js` does not allow. It holds no list of its
 * own: `importRule` gets them from there. It reads every way to name a module, which
 * `no-restricted-imports` does not: `require`, `import()`, the type `import("a").B`.
 */
import { posix, relative, resolve, sep } from "node:path"

const SCOPE = "@ktrader/"
const TABLE = "packages/eslint-config/boundaries.js"

/**
 * @typedef {object} Lists What `boundaries.js` says. It explains each of them.
 * @property {Readonly<Record<string, readonly string[]>>} mayImport
 * @property {readonly string[]} apps
 * @property {readonly string[]} tools
 * @property {readonly { workspace: string, module: string, why: string }[]} botOnly
 * @property {readonly { workspace: string, file: string }[]} loaders
 * @property {string} privateScope
 */

/**
 * @typedef {object} Where The options of the rule, for one group of files.
 * @property {string} workspace Its name without "@ktrader/".
 * @property {boolean} isTest May use the helpers of the tests.
 * @property {readonly string[]} [except] Imports that pass as they are written.
 */

/**
 * The module that only the bot may import, when this is one and this file may not.
 *
 * @param {Lists} lists
 * @param {string} file The importing file, from the folder of its workspace.
 * @param {string} workspace Of the importing file.
 * @param {string} owner The workspace of the imported module.
 * @param {string} path The imported module inside it.
 */
function botOnlyProblem({ botOnly }, file, workspace, owner, path) {
  const module = path
    .replace(/^src\//, "")
    .replace(/\.[cm]?[jt]sx?$/, "")
    .replace(/\/index$/, "")
  const secret = botOnly.find(
    (one) =>
      one.workspace === owner &&
      (module === one.module || module.startsWith(`${one.module}/`))
  )
  if (!secret || workspace === "bot") return null
  // The module itself, its parts and the tests of its own package.
  const isOwn =
    workspace === owner &&
    (file.startsWith(`src/${secret.module}/`) ||
      file.startsWith(`src/${secret.module}.`) ||
      file.startsWith("src/testing/") ||
      /\.test\.tsx?$/.test(file))
  return isOwn
    ? null
    : `Only apps/bot may import ${secret.module} of ${owner}. ${secret.why} Do this work in apps/bot. The list is BOT_ONLY in ${TABLE}.`
}

/**
 * What is wrong with one import, as a sentence. Null when it is allowed.
 *
 * @param {Lists} lists
 * @param {Where} where
 * @param {string} file The importing file, from the folder of its workspace.
 * @param {string} specifier What it imports.
 * @returns {string | null}
 */
function importProblem(lists, { workspace, isTest, except }, file, specifier) {
  if (except?.includes(specifier)) return null
  const { mayImport, apps, tools, privateScope } = lists
  const helper = /^(?:.*\/)?(?:testing|e2e)(?:[/.]|$)/.test(specifier)
    ? `Only a test may import the helpers of the tests. Move what is needed out of the folder, or see EXCEPTIONS in ${TABLE}.`
    : null

  if (specifier.startsWith(".")) {
    const target = posix.join(posix.dirname(file), specifier)
    if (target === ".." || target.startsWith("../"))
      return `This path leaves the workspace. Import the other package by its name, if ${TABLE} allows it.`
    return (
      botOnlyProblem(lists, file, workspace, workspace, target) ??
      (isTest ? null : helper)
    )
  }

  const ours = specifier.startsWith(SCOPE)
  const [name = "", ...path] = (
    ours ? specifier.slice(SCOPE.length) : specifier
  ).split("/")

  // The private package may name itself.
  if (specifier.startsWith(privateScope) && !specifier.startsWith(workspace))
    return `Private packages are never imported by name: the loader finds them through the setting CONTRACT_PACKAGES. See PRIVATE_SCOPE in ${TABLE}.`

  if (ours && name !== workspace && !tools.includes(name)) {
    const row = mayImport[workspace]
    if (!row)
      return `${workspace} has no row in ${TABLE}. Say there what it may import.`
    if (!row.includes(name))
      return `${workspace} may not import ${SCOPE}${name}, only ${row.join(", ") || "nothing"}. Use one of those, or change its row in ${TABLE} and in the tables of docs/.`
  }
  if (!ours && apps.includes(name))
    return `Nobody imports an app. Move what two of them need into a package. What passes today is in EXCEPTIONS in ${TABLE}.`

  return (
    (ours
      ? botOnlyProblem(lists, file, workspace, name, `src/${path.join("/")}`)
      : null) ?? (isTest ? null : helper)
  )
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

/**
 * @param {Lists} lists
 * @returns {import("eslint").Rule.RuleModule}
 */
export const importRule = (lists) => ({
  meta: {
    type: "problem",
    docs: { description: "Keeps every part to the packages it may import" },
    schema: [{ type: "object" }],
  },
  create(context) {
    const where = /** @type {Where} */ (context.options[0])
    const file = relative(context.cwd, resolve(context.cwd, context.filename))
      .split(sep)
      .join("/")
    // The private package is no workspace of this repository: its test loads what it built.
    const mayComputeNames =
      where.workspace.startsWith(lists.privateScope) ||
      lists.loaders.some(
        (one) => one.workspace === where.workspace && one.file === file
      )

    /** @param {any} source */
    const check = (source) => {
      const specifier = textOf(source)
      const message =
        specifier !== null
          ? importProblem(lists, where, file, specifier)
          : mayComputeNames
            ? null
            : `Write out the name of what is imported. Only ${lists.loaders.map((one) => `packages/${one.workspace}/${one.file}`).join(" and ")} may import something whose name is known only when it runs (LOADERS in ${TABLE}).`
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
})
