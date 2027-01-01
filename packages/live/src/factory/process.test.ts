import { mkdtempSync, readdirSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { ProgramError } from "@ktrader/core/factory/program"
import type { Look, News } from "@ktrader/core/factory/program"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { startProcess } from "./process"

// judge.test.ts starts programs too, in the temp folder that every test file shares. `tmpdir()` reads TMPDIR at each call.
beforeEach(() => {
  vi.stubEnv("TMPDIR", mkdtempSync(join(tmpdir(), "process-test-")))
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const news: News = { ts: 0, opened: [], bars: [], values: [], results: [] }
const look: Look = {
  ts: 0,
  ticker: "A-1",
  isBarEnd: true,
  position: {
    ticker: "A-1",
    qty: 0,
    avgPrice: 0,
    realized: 0,
    fees: 0,
  } as never,
  orders: [],
}
const python = (body: string, seconds = 30) =>
  startProcess({ command: ["python3", "-I", "-c", body], seconds })
const folders = (): string[] =>
  readdirSync(tmpdir()).filter((name) => name.startsWith("program-"))

describe("an outside program", () => {
  it("answers each look with one line, and leaves nothing behind", () => {
    const before = folders()
    const program = python(
      "import sys,json\nn=0\nfor l in sys.stdin:\n  t=json.loads(l)\n  if 'see' in t: n+=1\n  else: print(json.dumps(['ü'*n]),flush=True)"
    )
    program.see(news)
    expect(program.decide(look)).toEqual(["ü"])
    program.see(news)
    expect(program.decide(look)).toEqual(["üü"])
    program.end?.()
    expect(folders()).toEqual(before)
  })

  it.each([
    ["ends early", "import sys\nsys.stdin.readline()"],
    ["says no JSON", "input()\nprint('hello',flush=True)\ninput()"],
    ["says too much", "input()\nprint('x'*3000000,flush=True)"],
  ])("is broken when it %s", (_, body) => {
    const program = python(body)
    expect(() => program.decide(look)).toThrow(ProgramError)
    program.end?.()
  })

  it("is broken when its time is over, and the judge does not wait for it", () => {
    const program = python("import time\ntime.sleep(600)", 1)
    expect(() => program.decide(look)).toThrow(ProgramError)
    program.end?.()
  })

  it("gets nothing of the judge's environment but the path", () => {
    vi.stubEnv("SOME_LOGIN", "secret")
    const program = python(
      "import os,json\ninput()\nprint(json.dumps(sorted(os.environ)),flush=True)"
    )
    vi.unstubAllEnvs()
    const names = program.decide(look) as unknown as string[]
    program.end?.()
    // The shell and Python add a few of their own.
    const own = ["LANG", "LC_CTYPE", "OLDPWD", "PATH", "PWD", "SHLVL", "_"]
    expect(names.filter((name) => !own.includes(name))).toEqual([])
  })
})
