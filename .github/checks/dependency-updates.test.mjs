/**
 * New versions arrive as pull requests of Dependabot: .github/dependabot.yml. A folder that is in no
 * list there gets none, and nothing else would show it. So this compares the lists with the files of
 * the repository. Dependabot's pull requests run without any secret, which is checked here too.
 */
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { describe, it } from "node:test"

const ROOT = join(import.meta.dirname, "../..")
const CONFIG = ".github/dependabot.yml"
/** @param {string} path */
const read = (path) => readFileSync(join(ROOT, path), "utf8")
const tracked = execFileSync("git", ["ls-files"], {
  cwd: ROOT,
  encoding: "utf8",
  maxBuffer: 2 ** 26,
}).split("\n")

/** The entries of the file, by the name of the ecosystem. */
const entries = new Map(
  read(CONFIG)
    .split(/^ {2}- package-ecosystem: /m)
    .slice(1)
    .map((text) => [
      /^[\w-]+/.exec(text)?.[0] ?? "",
      {
        text,
        folders: [...text.matchAll(/^ {6}- "(\/[^"]*)"$/gm)].map(
          ([, folder = ""]) => folder
        ),
      },
    ])
)

/** Which file says that a folder belongs to an ecosystem. */
const FILES = {
  npm: /(^|\/)pnpm-lock\.yaml$/,
  "github-actions": /^\.github\/actions\/[^/]+\/action\.ya?ml$/,
  docker: /(^|\/)Dockerfile$/,
  gomod: /(^|\/)go\.mod$/,
  terraform: /(^|\/)\.terraform\.lock\.hcl$/,
}

describe("the pull requests with new versions", () => {
  it("are asked for once for each kind, and for no kind without a check here", () =>
    assert.deepEqual([...entries.keys()].sort(), Object.keys(FILES).sort()))

  for (const [name, file] of Object.entries(FILES))
    it(`reach every folder of ${name}, and name none that is gone`, () => {
      const folders = tracked
        .filter((path) => file.test(path))
        .map((path) => join("/", dirname(path)))
      // Dependabot reads .github/workflows when it is told "/".
      if (name === "github-actions") folders.push("/")
      assert.deepEqual(
        entries.get(name)?.folders.toSorted(),
        folders.toSorted(),
        `"directories" of ${name} in ${CONFIG} has to name each folder with such a file, and no other.`
      )
    })

  it("are few: weekly, in groups, each kind on a day of its own", () => {
    const days = new Set()
    let open = 0
    for (const [name, { text }] of entries) {
      const [, day] =
        /^ {4}schedule: \{ interval: weekly, day: (\w+),/m.exec(text) ?? []
      assert.ok(day, `${name}: weekly, with a day.`)
      days.add(day)
      assert.match(text, /^ {4}groups:$/m, name)
      assert.match(text, /^ {4}cooldown: \{ default-days: 7 \}$/m, name)
      open += Number(/^ {4}open-pull-requests-limit: (\d+)$/m.exec(text)?.[1])
    }
    assert.equal(days.size, entries.size)
    assert.ok(
      open <= 10,
      `${open} may be open at once. Each can start all of CI.`
    )
  })

  it("run without a secret, like those of a stranger", () => {
    for (const file of tracked.filter(
      (path) =>
        /^\.github\/(workflows|actions)\//.test(path) &&
        existsSync(join(ROOT, path))
    )) {
      const text = read(file)
      assert.doesNotMatch(
        text,
        /\bsecrets\b\s*[.[]|^\s*secrets:/m,
        `${file}: Dependabot's pull requests get no secret, so this is empty there.`
      )
      assert.doesNotMatch(
        text,
        /pull_request_target/,
        `${file}: this would run what a pull request brings with the rights of main.`
      )
    }
  })
})

describe("the scan of the images", () => {
  const WORKFLOW = ".github/workflows/image-scan.yml"

  it("looks at the images of the bot, the recorder and the web app every night", () => {
    const text = read(WORKFLOW)
    assert.match(text, /^ {4}- cron: /m)
    assert.match(
      text,
      /image-holes\.sh ktrader-bot ktrader-recorder ktrader-web$/m
    )
  })

  it("names no hole in a log that everybody can read", () => {
    const script = read(".github/checks/image-holes.sh")
    const shown = script
      .split("\n")
      .filter((line) => line.includes("found.txt") && !line.includes('>"$box'))
    assert.deepEqual(
      shown.map((line) => line.trim()),
      ['[[ -n ${GITHUB_ACTIONS:-} ]] || cat "$box/found.txt"']
    )
  })
})
