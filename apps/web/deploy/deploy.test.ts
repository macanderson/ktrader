/**
 * What the server is given: the image's settings, the timers of the jobs, and the script,
 * which runs here with stand-ins for AWS, Docker and systemd.
 */
import { spawnSync } from "node:child_process"
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { LEAVING_FILE } from "../lib/leaving"
import { VERCEL_SIGNS } from "../lib/owner/lock"
import { RECORDERS_JOBS } from "../server/job-switch"

const read = (path: string): string =>
  readFileSync(new URL(path, import.meta.url), "utf8")
const AWS = fileURLToPath(new URL("aws/", import.meta.url))

it("keeps a connection longer than the load balancer, however it is started", () => {
  const seconds = (text: string, pattern: RegExp): number =>
    Number(pattern.exec(text)?.[1])
  const balancer = seconds(
    read("../../../terraform/live/backend/main.tf"),
    /^ {2}silence = (\d+)$/m
  )
  expect(balancer).toBeGreaterThan(800)
  for (const file of ["Dockerfile", "aws/ktrader-web.service"])
    expect(
      seconds(read(file), /--keepAliveTimeout\W+(\d+)/) / 1000,
      file
    ).toBeGreaterThan(balancer)
})

describe("the timers of the jobs", () => {
  const { crons } = JSON.parse(read("../jobs.json")) as {
    crons: { path: string; schedule: string }[]
  }
  const planned = Object.fromEntries(
    crons.map(({ path, schedule }) => [
      path.replace("/api/cron/", ""),
      schedule,
    ])
  )
  const TIMER = /^ktrader-web-job@([a-z-]+)\.timer$/
  const timers = Object.fromEntries(
    readdirSync(AWS).flatMap((file) => {
      const job = TIMER.exec(file)?.[1]
      return job ? [[job, read(`aws/${file}`)]] : []
    })
  )
  /** The minutes of the hour as cron writes them. Every timer here is on certain minutes of every hour. */
  const cronOf = (timer: string): string => {
    const lines = timer.match(/^OnCalendar=.*$/gm) ?? []
    expect(lines).toHaveLength(1)
    const minutes = /^OnCalendar=\*:(\*|\d\d(?:,\d\d)*):00$/.exec(
      lines[0] ?? ""
    )?.[1]
    if (minutes === undefined)
      throw new Error(`Cannot read the timer's "${lines[0]}".`)
    const cron =
      minutes === "*" ? "*" : minutes.split(",").map(Number).join(",")
    return `${cron} * * * *`
  }

  it("are those of jobs.json, without the two jobs of the recorder", () => {
    const expected = Object.fromEntries(
      Object.entries(planned).filter(
        ([job]) => !RECORDERS_JOBS.some((name) => name === job)
      )
    )
    expect(Object.keys(planned)).toEqual(
      expect.arrayContaining([...RECORDERS_JOBS])
    )
    expect(
      Object.fromEntries(
        Object.entries(timers).map(([job, timer]) => [job, cronOf(timer)])
      )
    ).toEqual(expected)
  })

  it("say the schedule at their top as `jobs.json` has it", () => {
    for (const [job, timer] of Object.entries(timers))
      expect(timer.split("\n", 1)[0], job).toBe(
        `# ${planned[job]} in apps/web/jobs.json. deploy/deploy.test.ts compares the two.`
      )
  })

  it("start on the second, and with the server", () => {
    for (const [job, timer] of Object.entries(timers)) {
      // Without this systemd may wait a minute, and the odds of a minute belong to it.
      expect(timer, job).toContain("\nAccuracySec=1s\n")
      expect(timer, job).toContain("\nWantedBy=timers.target\n")
    }
  })
})

describe("the image", () => {
  const image = read("Dockerfile")

  it("runs no job until the server says so, and no root", () => {
    expect(image).toMatch(/^ENV KTRADER_JOBS=off$/m)
    expect(image).toMatch(/^USER node$/m)
    expect(read("aws/ktrader-web.service")).toContain("--read-only")
  })

  it("is started by the unit as it starts by itself", () => {
    const words = JSON.parse(
      /^CMD (\[.*\])$/m.exec(image)?.[1] ?? "[]"
    ) as string[]
    expect(read("aws/ktrader-web.service")).toContain(
      `node --env-file=/run/ktrader/web.secrets ${words.slice(1).join(" ")}\n`
    )
  })
})

describe("ktrader-web", () => {
  /** Made up. It opens nothing. */
  const JOB_SECRET = "a-made-up-secret-for-the-jobs"
  const COMMIT = "0123456789abcdef0123456789abcdef01234567"
  let root = ""
  const at = (path: string): string => join(root, path)

  /** Puts a program on the path. Each call of it goes into the file `calls`. */
  function fake(name: string, body: string): void {
    writeFileSync(
      at(`bin/${name}`),
      `#!/bin/bash\necho "${name} $*" >>"${at("calls")}"\n${body}\n`
    )
    chmodSync(at(`bin/${name}`), 0o755)
  }
  const calls = (): string =>
    existsSync(at("calls")) ? readFileSync(at("calls"), "utf8") : ""

  function run(...args: string[]) {
    const { status, stdout, stderr } = spawnSync(
      "bash",
      [join(AWS, "ktrader-web.sh"), ...args],
      {
        encoding: "utf8",
        env: {
          NODE_ENV: "test",
          PATH: `${at("bin")}:${process.env.PATH}`,
          KTRADER_ETC: at("etc"),
          KTRADER_RUN: at("run"),
          KTRADER_CODE: at("code"),
          KTRADER_PROGRAMS: at("programs"),
          KTRADER_UNITS: at("units"),
        },
      }
    )
    return { status, said: stdout + stderr }
  }

  /** What Parameter Store holds. */
  function store(parameters: Record<string, string>): void {
    mkdirSync(at("store"), { recursive: true })
    for (const [name, value] of Object.entries(parameters))
      writeFileSync(at(`store/${name}`), value)
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "ktrader-web-"))
    for (const folder of ["bin", "etc", "run", "programs", "units"])
      mkdirSync(at(folder))
    writeFileSync(at("etc/aws.conf"), 'REGION="us-east-2"\n')
    writeFileSync(at("etc/web.env"), "PORT=3123\nKTRADER_JOBS=on\n")
    fake(
      "aws",
      `while (($#)); do
        case $1 in
        --path) printf '/ktrader/web/%s\\t' $(ls "${at("store")}"); exit ;;
        --name) cat "${at("store")}/\${2##*/}"; exit ;;
        esac
        shift
      done`
    )
    fake("chown", "")
    fake("sleep", "")
    fake("systemctl", "")
    fake("systemd-run", "")
    store({ CRON_SECRET: JOB_SECRET })
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it("hands the secrets over exactly as they are, readable for nobody else", () => {
    const secrets = {
      CRON_SECRET: JOB_SECRET,
      A_KEY_FILE: "-----BEGIN X-----\nab+/=\ncd\n-----END X-----",
      WITH_SIGNS: 'a$b #c "d" \\n `e` ${F}',
      WITH_A_QUOTE: "it's #1 \\n",
    }
    store(secrets)
    const { status, said } = run("secrets")
    expect(said).toBe("")
    expect(status).toBe(0)
    expect(statSync(at("run/web.secrets")).mode & 0o777).toBe(0o400)
    const node = spawnSync(
      process.execPath,
      [
        `--env-file=${at("run/web.secrets")}`,
        "--print",
        "JSON.stringify(process.env)",
      ],
      { encoding: "utf8", env: { NODE_ENV: "test" } }
    )
    expect(JSON.parse(node.stdout)).toMatchObject(secrets)
    expect(readFileSync(at("run/web-job.header"), "utf8")).toBe(
      `Authorization: Bearer ${JOB_SECRET}\n`
    )
    expect(calls()).not.toContain(JOB_SECRET)
  })

  it("does not take a setting that would make this server look like Vercel's", () => {
    for (const name of VERCEL_SIGNS) {
      store({ [name]: "1" })
      const { status, said } = run("secrets")
      expect(status, name).toBe(1)
      expect(said).toContain(`/ktrader/web/${name} does not belong here`)
      expect(existsSync(at("run/web.secrets"))).toBe(false)
      rmSync(at(`store/${name}`))
    }
  })

  it("keeps the secrets it has when one cannot be read", () => {
    writeFileSync(at("run/web.secrets"), "OLD='1'\n")
    fake(
      "aws",
      `[[ $* == *get-parameters-by-path* ]] && echo /ktrader/web/CRON_SECRET && exit\nexit 255`
    )
    expect(run("secrets").status).toBe(1)
    expect(readFileSync(at("run/web.secrets"), "utf8")).toBe("OLD='1'\n")
  })

  describe("a job", () => {
    /** The app answers so. */
    const answers = (status: number, body: string): void =>
      fake(
        "curl",
        `while (($#)); do [[ $1 == --output ]] && printf %s '${body}' >"$2"; shift; done; printf ${status}`
      )
    beforeEach(() => {
      run("secrets")
      rmSync(at("calls"))
    })

    it("is asked at its own address, and the secret is on no command line", () => {
      answers(200, "{}")
      expect(run("call", "news")).toEqual({
        status: 0,
        said: "ktrader-web: news is done.\n",
      })
      expect(calls()).toContain("http://127.0.0.1:3123/api/cron/news")
      expect(calls()).toContain(`--header @${at("run/web-job.header")}`)
      expect(calls()).not.toContain(JOB_SECRET)
    })

    it("that is switched off is no failure, and any other refusal is one", () => {
      answers(503, '{"reason":"not_here","error":"Switched off."}')
      expect(run("call", "news")).toMatchObject({ status: 0 })
      answers(503, '{"error":"CRON_SECRET is not set."}')
      expect(run("call", "news")).toMatchObject({ status: 1 })
      answers(500, '{"error":"It broke."}')
      const { status, said } = run("call", "news")
      expect(status).toBe(1)
      expect(said).toContain("It broke.")
    })

    it("is asked again while the app restarts, and never after it may have run", () => {
      const asked = (): number => calls().split("curl ").length - 1
      fake("curl", "exit 7")
      expect(run("call", "news").status).toBe(1)
      expect(asked()).toBe(6)
      rmSync(at("calls"))
      // The answer broke off.
      fake("curl", "exit 52")
      expect(run("call", "news").status).toBe(1)
      expect(asked()).toBe(1)
    })

    it("starts as a unit of its own, so that a long run does not hold up the next", () => {
      expect(run("job", "minute").status).toBe(0)
      expect(calls()).toMatch(
        /^systemd-run .*--unit ktrader-web-run-minute-\d+ .*ktrader-web call minute$/m
      )
      expect(run("job", "underlying-values").status).toBe(0)
      expect(calls()).toContain("ktrader-web call underlying-values")
      for (const wrong of ["minute; reboot", "-minute", "../news"])
        expect(run("job", wrong).status, wrong).toBe(1)
    })
  })

  describe("the gap scanner", () => {
    const UNIT = "ktrader-gap-scan.service"
    const version = (text: string): void =>
      writeFileSync(at("files/gap-scan.version"), text)
    /** `setup` of the files in `files`. Says what it did with the scanner. */
    const setup = (): string[] => {
      rmSync(at("calls"), { force: true })
      const { status } = spawnSync(
        "bash",
        [at("files/ktrader-web.sh"), "setup"],
        {
          env: {
            NODE_ENV: "test",
            PATH: `${at("bin")}:${process.env.PATH}`,
            KTRADER_ETC: at("etc"),
            KTRADER_RUN: at("run"),
            KTRADER_PROGRAMS: at("programs"),
            KTRADER_UNITS: at("units"),
          },
        }
      )
      expect(status).toBe(0)
      return calls()
        .split("\n")
        .filter((call) => call.includes(UNIT))
    }
    beforeEach(() => {
      cpSync(AWS, at("files"), { recursive: true })
      version("one")
      writeFileSync(at("etc/web.env"), "KTRADER_JOBS=off\n")
    })

    it("starts beside the app, and again only when its own code is new", () => {
      const started = [
        `systemctl enable ${UNIT}`,
        `systemctl restart --no-block ${UNIT}`,
      ]
      expect(setup()).toEqual(started)
      expect(setup()).toEqual([])
      version("two")
      expect(setup()).toEqual(started)
    })

    it("is not on the server with the jobs, and leaves it when they move there", () => {
      setup()
      writeFileSync(at("etc/web.env"), "KTRADER_JOBS=on\n")
      expect(setup()).toEqual([`systemctl disable --now ${UNIT}`])
      expect(existsSync(at(`units/${UNIT}`))).toBe(false)
      expect(setup()).toEqual([])
    })

    it("leaves when the app goes back to a version without it", () => {
      setup()
      rmSync(at(`files/${UNIT}`))
      expect(setup()).toEqual([`systemctl disable --now ${UNIT}`])
    })

    it("does not hold up the app when it cannot start", () => {
      fake("systemctl", `[[ $* != *${UNIT}* ]]`)
      // `setup` ends well all the same.
      setup()
    })

    it("has a bound on what it may take, and no key of its own", () => {
      const unit = read(`aws/${UNIT}`)
      expect(unit).toMatch(/--cpus 0\.\d --cpu-shares \d+ --memory 1g/)
      expect(unit).not.toContain("KALSHI")
      expect(unit).toContain("--read-only")
    })
  })

  describe("before it stops", () => {
    const unit = read("aws/ktrader-web.service")

    it("leaves the load balancer first, for longer than that needs to see it", () => {
      const stops = unit.match(/^ExecStop=.*$/gm)
      expect(stops).toEqual([
        "ExecStop=-/usr/local/bin/ktrader-web leave",
        expect.stringContaining("docker stop"),
      ])
      const door = read("../../../terraform/live/backend/door.tf")
      const number = (name: string): number =>
        Number(new RegExp(`^ +${name} += (\\d+)$`, "m").exec(door)?.[1])
      const seen = number("unhealthy_threshold") * number("interval")
      expect(seen).toBeGreaterThan(0)
      writeFileSync(at("etc/web.env"), "KTRADER_BALANCER=on\n")
      fake("docker", "")
      expect(run("leave")).toEqual({ status: 0, said: "" })
      expect(calls()).toContain(
        `docker exec ktrader-web touch ${LEAVING_FILE}\n`
      )
      const waited = Number(/^sleep (\d+)$/m.exec(calls())?.[1])
      expect(waited).toBeGreaterThan(seen)
      expect(waited).toBeLessThan(
        Number(/^TimeoutStopSec=(\d+)$/m.exec(unit)?.[1])
      )
    })

    it("does not wait without a load balancer, or when the app is down", () => {
      fake("docker", "exit 1")
      expect(run("leave").status).toBe(0)
      writeFileSync(at("etc/web.env"), "KTRADER_BALANCER=on\n")
      expect(run("leave").status).toBe(0)
      expect(calls()).not.toContain("sleep")
    })
  })

  describe("a new version", () => {
    const NEWS = "ktrader-web-job@news.timer"
    /** The files in the image of a version: those of this commit until a test changes them. */
    const inImage = (tag: string, file: string): string =>
      at(`images/${tag}/${file}`)
    const onServer = (file: string): string =>
      readFileSync(at(`units/${file}`), "utf8")
    /** Moves the job news to another minute in the image of the version. */
    const moveNews = (tag: string): string => {
      const moved = read(`aws/${NEWS}`).replace(
        /^OnCalendar=.*$/m,
        "OnCalendar=*:07:00"
      )
      writeFileSync(inImage(tag, NEWS), moved)
      return moved
    }
    const timersOnServer = (): string[] =>
      readdirSync(at("units")).filter((file) => file.endsWith(".timer"))
    beforeEach(() => {
      for (const tag of ["next", "before"])
        cpSync(AWS, at(`images/${tag}`), { recursive: true })
    })

    /** What Docker does when the files of an image are copied out of it. */
    const takesFiles = (): string => `
        "create ktrader-web:"*) echo "made-of-\${2#*:}" ;;
        "cp made-of-"*)
          [[ $2 == *:/app/apps/web/deploy/aws/. ]] || exit 1
          from=\${2%%:*}
          cp -r "${at("images")}/\${from#made-of-}/." "$3" ;;`
    /** `migrates`: the deploy step ends well. `label`: the commit that the image says it is of. */
    const docker = (migrates: boolean, label = COMMIT): void =>
      fake(
        "docker",
        `case "$1 $2" in
        "image inspect") echo ${label} ;;
        "run --rm") exit ${migrates ? 0 : 1} ;;
        ${takesFiles()}
        esac`
      )
    /** The order in which the tables and the app were changed. */
    const steps = (): string[] =>
      calls()
        .split("\n")
        .flatMap((call) =>
          call.includes("migrate-live.ts --server")
            ? ["migrate"]
            : call === "systemctl restart ktrader-web"
              ? ["restart"]
              : / tag (\S+) ktrader-web:latest/.exec(call)
                ? [/ tag (\S+) /.exec(call)?.[1] ?? ""]
                : []
        )

    it("goes live after its migrations", () => {
      docker(true)
      fake("curl", "")
      // docs/web-on-aws.md tells an older script, which changes the image alone, by its shorter sentence.
      expect(run("update", COMMIT)).toEqual({
        status: 0,
        said: `ktrader-web: ${COMMIT} runs, with its script, unit and timers.\n`,
      })
      expect(steps()).toEqual(["migrate", "ktrader-web:next", "restart"])
    })

    it("takes the names of the earlier ones away before it is fetched, so that none fills the disk", () => {
      const named = ["a", "b"].map(
        (one) => `ghcr.io/macanderson/ktrader-web:${one.repeat(40)}`
      )
      fake(
        "docker",
        `case "$1 $2" in
        "image ls") printf '%s\\n' ${named.join(" ")} 'ghcr.io/macanderson/ktrader-web:<none>' ;;
        "image inspect") echo ${COMMIT} ;;
        ${takesFiles()}
        esac`
      )
      fake("curl", "")
      expect(run("update", COMMIT).status).toBe(0)
      expect(
        calls()
          .split("\n")
          .filter((call) => /^docker (rmi|pull|image prune)/.test(call))
      ).toEqual([
        `docker rmi ${named.join(" ")}`,
        "docker image prune -f",
        `docker pull --quiet ghcr.io/macanderson/ktrader-web:${COMMIT}`,
        "docker image prune -f",
      ])
    })

    it("goes live also when an earlier image cannot be taken away", () => {
      fake(
        "docker",
        `case "$1 $2" in
        "image ls") echo ghcr.io/macanderson/ktrader-web:old ;;
        "rmi "* | "image prune") [[ -e ${at("tried")} ]] || { touch ${at("tried")}; exit 1; } ;;
        "image inspect") echo ${COMMIT} ;;
        ${takesFiles()}
        esac`
      )
      fake("curl", "")
      expect(run("update", COMMIT).status).toBe(0)
    })

    it("is told of a new database by the word alone, and by nothing else", () => {
      docker(true)
      fake("curl", "")
      /** What stands behind `--server` in the call of the deploy step. */
      const words = (): string | undefined =>
        /migrate-live\.ts --server(.*)$/m.exec(calls())?.[1]
      expect(run("update", COMMIT).status).toBe(0)
      expect(words()).toBe("")
      rmSync(at("calls"))
      expect(run("update", COMMIT, "--new-database").status).toBe(0)
      expect(words()).toBe(" --new-database")
      rmSync(at("calls"))
      expect(run("update", COMMIT, "--new-databse").status).toBe(1)
      expect(calls()).toBe("")
    })

    it("does not go live when they fail, or when it is of another commit", () => {
      docker(false)
      expect(run("update", COMMIT).status).toBe(1)
      expect(steps()).toEqual(["migrate"])
      rmSync(at("calls"))
      docker(true, "f".repeat(40))
      expect(run("update", COMMIT).status).toBe(1)
      expect(steps()).toEqual([])
    })

    it("brings its script, its unit and its timers along", () => {
      expect(run("setup").status).toBe(0)
      expect(timersOnServer()).toContain(NEWS)
      rmSync(at("calls"))
      const moved = moveNews("next")
      writeFileSync(inImage("next", "ktrader-web-job@fresh.timer"), "fresh\n")
      rmSync(inImage("next", "ktrader-web-job@books.timer"))
      writeFileSync(inImage("next", "ktrader-web.service"), "another unit\n")
      const script = `${read("aws/ktrader-web.sh")}# of the new version\n`
      writeFileSync(inImage("next", "ktrader-web.sh"), script)
      docker(true)
      fake("curl", "")

      expect(run("update", COMMIT).status).toBe(0)
      expect(onServer(NEWS)).toBe(moved)
      expect(onServer("ktrader-web.service")).toBe("another unit\n")
      expect(readFileSync(at("programs/ktrader-web"), "utf8")).toBe(script)
      expect(timersOnServer()).toContain("ktrader-web-job@fresh.timer")
      expect(timersOnServer()).not.toContain("ktrader-web-job@books.timer")

      const systemd = calls()
        .split("\n")
        .filter((call) => call.startsWith("systemctl "))
      const place = (call: string): number => {
        expect(systemd).toContain(call)
        return systemd.indexOf(call)
      }
      place("systemctl disable --now ktrader-web-job@books.timer")
      place("systemctl enable --now ktrader-web-job@fresh.timer")
      // The app starts by the new unit. Of the timers only the one that moved starts again.
      expect(place("systemctl daemon-reload")).toBeLessThan(
        place("systemctl restart ktrader-web")
      )
      expect(
        systemd.filter((call) => call.startsWith("systemctl restart"))
      ).toEqual([`systemctl restart ${NEWS}`, "systemctl restart ktrader-web"])
    })

    it("leaves the search for new versions as it was: on, or off for whoever stays on a version", () => {
      const FOLLOW = "ktrader-web-follow.timer"
      expect(run("setup").status).toBe(0)
      expect(timersOnServer()).toContain(FOLLOW)
      expect(calls()).toContain(`systemctl enable --now ${FOLLOW}`)
      docker(true)
      for (const answer of ["", "exit 7"]) {
        fake("curl", answer)
        fake("systemctl", "")
        rmSync(at("calls"))
        run("update", COMMIT)
        expect(calls()).not.toContain(`disable --now ${FOLLOW}`)

        fake("systemctl", "[[ $1 != is-enabled ]]")
        rmSync(at("calls"))
        run("update", COMMIT)
        // The last word about it, after every setup.
        const said = calls()
          .split("\n")
          .filter((call) => call.endsWith(`able --now ${FOLLOW}`))
        expect(said.at(-1)).toBe(`systemctl disable --now ${FOLLOW}`)
      }
    })

    it("changes nothing when its files cannot be read", () => {
      expect(run("setup").status).toBe(0)
      rmSync(at("calls"))
      rmSync(at("images/next"), { recursive: true })
      docker(true)
      const { status, said } = run("update", COMMIT)
      expect(status).toBe(1)
      expect(said).toContain("Nothing was changed.")
      expect(steps()).toEqual([])
    })

    it("leaves its timers behind when it is taken back", () => {
      expect(run("setup").status).toBe(0)
      moveNews("next")
      writeFileSync(inImage("next", "ktrader-web-job@fresh.timer"), "fresh\n")
      docker(true)
      fake("curl", "exit 7")
      expect(run("update", COMMIT).status).toBe(1)
      expect(onServer(NEWS)).toBe(read(`aws/${NEWS}`))
      expect(timersOnServer()).not.toContain("ktrader-web-job@fresh.timer")
    })

    it("leaves the server's own script when it is taken back to an image with an older one", () => {
      expect(run("setup").status).toBe(0)
      const own = read("aws/ktrader-web.sh")
      // The script of such an image knows no more than how to put itself in place.
      writeFileSync(
        inImage("before", "ktrader-web.sh"),
        `cp "$0" "$KTRADER_PROGRAMS/ktrader-web"\n`
      )
      writeFileSync(inImage("next", "ktrader-web.sh"), `${own}# newer\n`)
      const unit = onServer("ktrader-web.service")
      writeFileSync(inImage("before", "ktrader-web.service"), "older unit\n")
      docker(true)
      fake("curl", "exit 7")
      const { status, said } = run("update", COMMIT)
      expect(status).toBe(1)
      expect(said).not.toContain("could not be put back")
      expect(readFileSync(at("programs/ktrader-web"), "utf8")).toBe(own)
      expect(onServer("ktrader-web.service")).toBe(unit)
    })

    it("changes nothing when the files of the server cannot be kept", () => {
      expect(run("setup").status).toBe(0)
      rmSync(at("units/ktrader-web.service"))
      rmSync(at("calls"))
      docker(true)
      const { status, said } = run("update", COMMIT)
      expect(status).toBe(1)
      expect(said).toContain("Nothing was changed.")
      expect(steps()).toEqual([])
    })

    it("is taken back when it does not answer", () => {
      docker(true)
      fake("curl", "exit 7")
      const { status, said } = run("update", COMMIT)
      expect(status).toBe(1)
      expect(said).toContain("the version before it runs again")
      expect(steps()).toEqual([
        "migrate",
        "ktrader-web:next",
        "restart",
        "ktrader-web:before",
        "restart",
      ])
    })

    describe("found by the server itself", () => {
      const [NEWEST, MIDDLE, OLDEST] = ["a", "b", "c"].map((one) =>
        one.repeat(40)
      ) as [string, string, string]
      /** `runs` is live, main has the three commits, and CI has made images of `published`. */
      function world(runs: string, published: string[]): void {
        fake("date", "echo 08")
        fake(
          "git",
          // As long as the real list: git dies of a reader that stops at the first match.
          `[[ $* == *rev-list* ]] || exit 0
          printf '%s\\n' ${NEWEST} ${MIDDLE} ${OLDEST}
          exec seq -f '%040.0f' 1 5000`
        )
        fake(
          "docker",
          `case "$1 $2" in
          "image inspect") [[ $* == *ktrader-web:latest ]] && echo ${runs} || echo "\${@: -1}" | sed 's/.*://' ;;
          "manifest inspect") [[ " ${published.join(" ")} " == *" \${3##*:} "* ]] ;;
          ${takesFiles()}
          esac`
        )
        fake("curl", "")
        writeFileSync(
          inImage("next", "ktrader-web.sh"),
          `echo "its script: $*" >>"${at("calls")}"
`
        )
      }

      it("is the newest one with an image, and its script and timers come with it", () => {
        world(OLDEST, [MIDDLE, OLDEST])
        expect(run("follow")).toEqual({
          status: 0,
          said: `ktrader-web: ${MIDDLE} runs, with its script, unit and timers.\n`,
        })
        expect(steps()).toEqual(["migrate", "ktrader-web:next", "restart"])
        expect(calls()).toContain(`checkout --quiet --force --detach ${MIDDLE}`)
        expect(calls()).toContain("its script: setup")
        // Nobody looks on, so a database that is not ktrader's is always refused.
        expect(calls()).not.toContain("--new-database")
      })

      it("is never an older one than the one that runs", () => {
        world(MIDDLE, [MIDDLE, OLDEST])
        expect(run("follow")).toEqual({ status: 0, said: "" })
        world("d".repeat(40), [NEWEST, MIDDLE, OLDEST])
        expect(run("follow").status).toBe(1)
        expect(steps()).toEqual([])
      })

      it("waits for this server's turn, so that the other one answers", () => {
        world(OLDEST, [NEWEST])
        fake("date", "echo 04")
        expect(run("follow").status).toBe(0)
        expect(steps()).toEqual([])
        writeFileSync(at("etc/web.env"), "PORT=3123\nKTRADER_JOBS=off\n")
        expect(run("follow").status).toBe(0)
        expect(steps()).toContain("restart")
      })

      it("waits while the shepherd is awake, and comes once it sleeps", () => {
        world(OLDEST, [NEWEST])
        fake(
          "systemctl",
          '[[ $* == *list-units*ktrader-web-run-shepherd-* ]] && echo "ktrader-web-run-shepherd-1.service loaded active running" || true'
        )
        const { status, said } = run("follow")
        expect(status).toBe(0)
        expect(said).toContain("The shepherd is awake")
        expect(steps()).toEqual([])
        fake("systemctl", "")
        expect(run("follow").status).toBe(0)
        expect(steps()).toContain("restart")
      })

      it("is not started again after it did not answer", () => {
        world(OLDEST, [NEWEST])
        fake("curl", "exit 7")
        expect(run("follow").status).toBe(1)
        expect(steps()).toHaveLength(5)
        rmSync(at("calls"))
        expect(run("follow").status).toBe(0)
        expect(steps()).toEqual([])
      })
    })
  })
})
