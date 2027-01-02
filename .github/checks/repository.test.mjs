/**
 * Rules for the files around the code. CI runs them with `node --test`,
 * after `pnpm install`.
 */
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { describe, it } from "node:test"

const ROOT = join(import.meta.dirname, "../..")
const git = (...args) => spawnSync("git", args, { cwd: ROOT, encoding: "utf8" })
const tracked = git("ls-files").stdout.trim().split("\n")

describe(".gitignore", () => {
  /** @param {string} path */
  const isIgnored = (path) =>
    git("check-ignore", "--quiet", "--no-index", path).status === 0

  for (const path of [
    "packages/db/src/journal/x.ts",
    "packages/core/src/data/x.ts",
    "apps/web/lib/data/x.ts",
    "apps/web/app/journal/x.ts",
  ])
    it(`keeps code: ${path}`, () => assert.equal(isIgnored(path), false))

  for (const path of [
    "data/x",
    "research/data/x",
    "research/journal/x",
    "apps/web/.env",
    "apps/bot/a.pem",
  ])
    it(`leaves out what is private: ${path}`, () =>
      assert.equal(isIgnored(path), true))

  it("has nothing in the repository that it leaves out", () => {
    const { stdout } = git(
      "ls-files",
      "--cached",
      "--ignored",
      "--exclude-standard"
    )
    assert.equal(stdout, "")
  })
})

describe("the name of the agent in the app", () => {
  // ADR 0017. What was decided and recorded keeps its words, and the prompt forbids the old name.
  const MAY_SAY_IT =
    /^docs\/adr\/|^apps\/web\/server\/agent\/prompt(\.test)?\.ts$|(^|\/)pnpm-lock\.yaml$|^\.github\/checks\/repository\.test\.mjs$/
  it("is K Agent, and nowhere the old one", () => {
    const old = /(?<![a-z0-9])k[ -]?ai(?![a-z0-9])|\bKai(?:Mark|Name)\b/i
    const isText = /\.(tsx?|mjs|js|css|md|html|json|ya?ml|svg|swift|py|sh|txt)$/
    assert.deepEqual(
      tracked.filter(
        (path) =>
          isText.test(path) &&
          !MAY_SAY_IT.test(path) &&
          existsSync(join(ROOT, path)) &&
          old.test(readFileSync(join(ROOT, path), "utf8"))
      ),
      []
    )
  })
})

describe("market data", () => {
  it("is in no file of the repository", () => {
    const isData =
      /\.(parquet|feather|arrow|csv|jsonl|ndjson|zst|sqlite|duckdb)(\.gz)?$/
    assert.deepEqual(
      tracked.filter((path) => isData.test(path)),
      []
    )
  })
})

describe("the images of the servers", () => {
  const files = tracked.filter((path) => /(^|\/)Dockerfile$/.test(path))

  it("are found", () => assert.ok(files.length >= 2))

  for (const file of files)
    it(`start from a base that is pinned by its hash: ${file}`, () => {
      const text = readFileSync(join(ROOT, file), "utf8")
      const stages = [
        ...text.matchAll(/^FROM\s+(?:--\S+\s+)*(\S+)(?:\s+AS\s+(\S+))?/gim),
      ]
      const names = stages.map(([, , name]) => name)
      assert.ok(stages.length > 0)
      for (const [, base] of stages)
        assert.ok(
          names.includes(base) || /@sha256:[0-9a-f]{64}$/.test(base),
          `${base} can change from one day to the next. Add its hash, "@sha256:" and 64 characters: docker buildx imagetools inspect ${base}`
        )
    })
})

describe("the version of Node", () => {
  const read = (path) => readFileSync(join(ROOT, path), "utf8")
  // One place names it. CI reads the file itself; what cannot is compared with it here.
  const major = read(".nvmrc").trim()
  /** @param {RegExp} name */
  const files = (name) => tracked.filter((path) => name.test(path))
  /** Fails with the file and what it names, when any of `found` is another version. */
  const same = (file, found) => {
    for (const version of found)
      assert.equal(
        version,
        major,
        `${file} names Node ${version}, and .nvmrc names ${major}.`
      )
  }

  it("is a major version and nothing else", () => assert.match(major, /^\d+$/))

  it("is what every package asks for", () => {
    const named = files(/(^|\/)package\.json$/).flatMap((file) => {
      const { engines } = JSON.parse(read(file))
      if (!engines?.node) return []
      same(file, [engines.node.replace(/\.x$/, "")])
      return [file]
    })
    // Vercel takes the one of apps/web, and no setting of its project.
    assert.ok(named.includes("apps/web/package.json"))
    assert.doesNotMatch(read("terraform/live/frontend/main.tf"), /node_version/)
  })

  it("has the types of that version", () => {
    for (const file of ["pnpm-workspace.yaml", "infra/package.json"]) {
      const found = [...read(file).matchAll(/@types\/node"?: "?\^(\d+)/g)]
      assert.equal(found.length, 1, file)
      same(file, [found[0][1]])
    }
  })

  it("is what every image, server, command and text names", () => {
    const names = [
      /\bnode:(\d+)-/g,
      /\bnode[ -]v?(\d+)\.\d+\.\d+/g,
      /\bsetup_(\d+)\.x/g,
      /\bNode(?:\.js)? v?(\d{2})\b/g,
      /\bnodejs-?(\d{2})\b/g,
    ]
    // The package of Amazon Linux, which has its own versions. It runs a stand-in in a test's container.
    const other = { "terraform/live/lake/tests/boot.sh": /\bnodejs22\b/g }
    for (const file of files(/(Dockerfile|\.(sh|ya?ml|md|tf|tpl|mjs|ts))$/))
      // A decision record is never changed.
      if (!file.startsWith("docs/adr/")) {
        const text = read(file).replace(other[file] ?? /(?!)/, "")
        for (const name of names)
          same(
            file,
            [...text.matchAll(name)].map(([, version]) => version)
          )
      }
  })

  it("is what CI runs", () => {
    for (const file of files(/^\.github\/(workflows|actions)\//)) {
      const text = read(file)
      assert.equal(
        text.match(/node-version-file: \.nvmrc$/gm)?.length ?? 0,
        text.match(/uses: actions\/setup-node@/g)?.length ?? 0,
        `${file}: every setup-node takes "node-version-file: .nvmrc".`
      )
    }
  })

  it("makes every task of turbo due when it changes", () => {
    // A result of another Node would count as one of this one otherwise.
    const { globalDependencies } = JSON.parse(read("turbo.json"))
    assert.ok(globalDependencies.includes(".nvmrc"))
  })

  it("installs pnpm without Corepack, which Node no longer brings", () => {
    for (const file of files(/(^|\/)Dockerfile$/)) {
      const text = read(file)
      if (!/\bpnpm\b/.test(text)) continue
      assert.doesNotMatch(text, /corepack enable/, file)
      assert.match(text, /npm install --global .*packageManager/, file)
    }
  })
})

describe("the migrations on a real Postgres", () => {
  const MIGRATIONS = ".github/checks/migrations.sh"
  const check = readFileSync(join(ROOT, MIGRATIONS), "utf8")

  it("run on the version of production, in an image that is pinned by its hash", () => {
    const [, version] =
      /^version=(\d+)$/m.exec(
        readFileSync(
          join(ROOT, "terraform/live/data/server/install.sh"),
          "utf8"
        )
      ) ?? []
    assert.ok(version, "terraform/live/data/server/install.sh names no version")
    assert.match(
      check,
      new RegExp(`^image=postgres:${version}@sha256:[0-9a-f]{64}$`, "m"),
      `${MIGRATIONS} has to use postgres:${version}, as production does, with its hash.`
    )
  })
})

describe("the bot's server", () => {
  const read = (path) => readFileSync(join(ROOT, path), "utf8")

  it("lets the timer end nothing that an update by hand is using", () => {
    // systemd runs this line after every start, also one that finds the lock taken.
    assert.doesNotMatch(
      read("apps/bot/deploy/aws/ktrader-bot-releases.service"),
      /^ExecStopPost=/m
    )
  })

  it("says whether the bot trades with the numbers that the server reads", () => {
    assert.match(
      read("apps/bot/src/release.ts"),
      /\{ yes: 0, no: 3, unknown: 1 \}/
    )
    assert.match(
      read("apps/bot/deploy/aws/ktrader-bot.sh"),
      /trades "\$1" \|\| code=\$\?\n.*code == 0.*return 0.*\n.*code != 3.*return 3/
    )
  })

  it("takes a version for new when anything that the bot is built from has changed", () => {
    const script = read("apps/bot/deploy/aws/ktrader-bot.sh")
    const [, list = ""] = /^PARTS=\(([^)]*)\)/m.exec(script) ?? []
    const parts = list.split(/\s+/).filter(Boolean)
    /** Every package of the workspace that `folder` needs to run. */
    const needs = (folder, found = new Set()) => {
      const { dependencies = {} } = JSON.parse(read(`${folder}/package.json`))
      for (const name of Object.keys(dependencies)) {
        const path = name.replace(/^@ktrader\//, "packages/")
        if (path === name || found.has(path)) continue
        found.add(path)
        needs(path, found)
      }
      return found
    }
    assert.deepEqual(
      parts.toSorted(),
      ["apps/bot", ...needs("apps/bot"), "pnpm-lock.yaml"].toSorted()
    )
  })
})

describe("the recorder's server", () => {
  const read = (path) => readFileSync(join(ROOT, path), "utf8")
  const script = read("apps/recorder/deploy/aws/ktrader-recorder.sh")

  it("lets the timer end nothing that an update by hand is using", () => {
    assert.doesNotMatch(
      read("apps/recorder/deploy/aws/ktrader-recorder-releases.service"),
      /^ExecStopPost=/m
    )
  })

  it("takes the same lock as the bot, because both use one folder", () => {
    const lock = /^ {2}exec 9>(\S+)$/m
    const [, own] = lock.exec(script) ?? []
    assert.ok(own)
    assert.equal(
      lock.exec(read("apps/bot/deploy/aws/ktrader-bot.sh"))?.[1],
      own
    )
  })

  it("counts everything that it installs as part of a version", () => {
    const [, setup = ""] = /^setup\(\) \{\n([\s\S]*?)^\}/m.exec(script) ?? []
    const installed = [...setup.matchAll(/\$HERE\/([\w.-]+)/g)].map(
      ([, name]) => `"deploy/aws/${name}"`
    )
    assert.ok(installed.length >= 4)
    const code = read("apps/recorder/deploy/code.mjs")
    assert.deepEqual(
      installed.filter((path) => !code.includes(path)),
      []
    )
  })
})

describe("the build cache", () => {
  /** What turbo names the build of the web app in this environment. */
  const buildFor = (environment) => {
    const plan = JSON.parse(
      execFileSync(
        "pnpm",
        ["exec", "turbo", "run", "build", "--filter=web", "--dry=json"],
        {
          cwd: ROOT,
          encoding: "utf8",
          env: { ...process.env, VERCEL_ENV: environment },
        }
      )
    )
    return plan.tasks.find(({ taskId }) => taskId === "web#build").hash
  }

  it("keeps a preview's build apart from production's", () => {
    assert.equal(buildFor("preview"), buildFor("preview"))
    assert.notEqual(buildFor("preview"), buildFor("production"))
  })
})

describe("what the texts say about migrations", () => {
  /** Sentences that let a merge or a build apply migrations, or put their login into Vercel. @param {string} text */
  const wrong = (text) =>
    text
      // A row of a table and a paragraph end a sentence too.
      .split(/\n\s*\n|\|\n/)
      .flatMap((part) => part.replace(/\s+/g, " ").split(/(?<=[.:;]) /))
      .filter(
        (sentence) =>
          (/\b(merge|build)\b.*\bappl(y|ies|ying)\b.*\bmigration/i.test(
            sentence
          ) ||
            /Vercel.*DATABASE_OWNER_URL|DATABASE_OWNER_URL.*Vercel/.test(
              sentence
            )) &&
          !/\b(no|not|never|neither)\b/i.test(sentence)
      )

  it("is that an update of the backend applies them, never a merge or Vercel", () => {
    const found = tracked
      // A decision record is never changed.
      .filter((file) => file.endsWith(".md") && !file.startsWith("docs/adr/"))
      .flatMap((file) =>
        wrong(readFileSync(join(ROOT, file), "utf8")).map(
          (sentence) => `${file}: ${sentence}`
        )
      )
    assert.deepEqual(
      found,
      [],
      "Only `ktrader-web update <commit>` applies migrations. Correct these: packages/db/scripts/README.md says how it is."
    )
  })

  it("is found when it is wrong", () => {
    for (const sentence of [
      "A merge applies its own\nmigrations in the production build on Vercel.",
      "A merge to `main` applies\nthe migration;",
      "In Vercel,\n   add it as `DATABASE_OWNER_URL`, so that a merge can go on applying migrations.",
      "In Vercel, add it as `DATABASE_OWNER_URL`.",
    ])
      assert.equal(wrong(sentence).length, 1, sentence)
    assert.deepEqual(wrong("A merge alone applies no migration."), [])
  })
})
