import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"

import { afterEach, beforeEach, describe, expect, it } from "vitest"

import { run } from "./run"
import { BrokeOff } from "./send"
import { TOKEN_FILE, tokenOf } from "./token"

const TOKEN = "a-token-that-nobody-may-see-0123456789"

let home: string
let file: string
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), "ktrader-home-"))
  file = path.join(home, TOKEN_FILE)
  await mkdir(path.dirname(file), { recursive: true })
})
afterEach(() => rm(home, { recursive: true }))

const save = (text: string, mode = 0o600): Promise<void> =>
  writeFile(file, text, { mode })

describe("the token", () => {
  it("comes from the file in the home folder, or from the one that is named", async () => {
    await save(`${TOKEN}\n`)
    expect(await tokenOf({}, home)).toBe(TOKEN)
    const elsewhere = { KTRADER_TOKEN_FILE: file }
    expect(await tokenOf(elsewhere, "/nowhere")).toBe(TOKEN)
    // What is set for this one call goes first.
    expect(await tokenOf({ KTRADER_TOKEN: "other" }, home)).toBe("other")
  })

  it("is none without a file, unless one is named", async () => {
    expect(await tokenOf({}, home)).toBeNull()
    await expect(tokenOf({ KTRADER_TOKEN_FILE: file }, home)).rejects.toThrow(
      `There is no file ${file}`
    )
  })

  it("is not taken from a file that others can open", async () => {
    await save(TOKEN)
    for (const mode of [0o644, 0o640, 0o602]) {
      await chmod(file, mode)
      await expect(tokenOf({}, home)).rejects.toThrow(`chmod 600 "${file}"`)
    }
  })

  it("is the only thing in its file", async () => {
    for (const text of ["", `${TOKEN}\nmore`, `TOKEN = ${TOKEN}`]) {
      await save(text)
      await expect(tokenOf({}, home)).rejects.toThrow("the token alone")
    }
  })

  it("is sent, and never printed, whatever happens", async () => {
    const LIST = {
      capabilities: [
        {
          ...{
            name: "news_read",
            title: "Read news",
            description: "Reads it.",
          },
          input: { type: "object", properties: {} },
        },
      ],
    }
    const done = Response.json({ kind: "done", value: { a: 1 } })
    const refused = Response.json(
      { error: "No.", reason: "no" },
      { status: 400 }
    )
    const answers: (Response | Error)[] = [
      done,
      refused,
      Response.json({ error: "Sign in." }, { status: 401 }),
      new Response("Cut off", { status: 504 }),
      new BrokeOff(`Broke off: Bearer ${TOKEN}`),
      new Error(`Invalid header: Bearer ${TOKEN}`),
    ]
    let printed = ""
    const print = (text: string) => (printed += text)
    const call = async (
      words: string[],
      env: Readonly<Record<string, string | undefined>>,
      last?: Response | Error
    ): Promise<string[]> => {
      const sent: string[] = []
      await run(words, {
        ...{ env, home, isTerminal: true, out: print, err: print },
        send: ({ pathname }, { headers }) => {
          sent.push(headers.Authorization ?? "none")
          if (pathname === "/api/capabilities" || !last)
            return Promise.resolve(Response.json(LIST))
          return last instanceof Error
            ? Promise.reject(last)
            : Promise.resolve(last.clone())
        },
      })
      return sent
    }
    await save(TOKEN)
    for (const env of [{}, { KTRADER_TOKEN: TOKEN }])
      for (const answer of answers)
        expect(await call(["news_read"], env, answer)).toEqual([
          `Bearer ${TOKEN}`,
          `Bearer ${TOKEN}`,
        ])
    for (const words of [[], ["help"], ["help", "news_read"], ["nothing"]])
      await call(words, {})
    for (const [text, mode] of [
      [`${TOKEN} more`, 0o600],
      [TOKEN, 0o644],
    ] as const) {
      await save(text)
      await chmod(file, mode)
      expect(await call(["news_read"], {})).toEqual([])
    }
    expect(printed).toContain("chmod 600")
    expect(printed).not.toContain(TOKEN)
  })
})
