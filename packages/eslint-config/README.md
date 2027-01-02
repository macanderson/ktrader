# `@ktrader/eslint-config`

Shared eslint configuration for the workspace.

`boundaries.js` is the one source of who may import whom, one row for each workspace. Every shared
config includes it, and it finds its row by the name in the `package.json` of the folder that ESLint
runs in. Its rule is `import-rule.js`. `pnpm test` here runs the rule over the whole repository and
over every `package.json` (`repository.test.js`). Give a new workspace a row there and in the table
of `docs/architecture.md` or `docs/platform.md`: a test compares them.
`EXCEPTIONS` in the same file lists what breaks the rules today, file by file.
