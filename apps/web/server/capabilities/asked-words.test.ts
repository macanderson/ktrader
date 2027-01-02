import { describe, expect, it } from "vitest"

import { askedProblem, type AskedWords } from "./asked-words"

const said = (...texts: string[]): AskedWords => ({
  said: texts,
  hasRead: false,
})
const reason = (...asked: Parameters<typeof askedProblem>) => {
  const problem = askedProblem(...asked)
  return problem && !problem.ok ? problem.refusal.reason : null
}
const EMAIL = "ruth@example.com"

describe("askedProblem", () => {
  it("lets through what the owner wrote", () => {
    for (const text of [
      `Add Ruth, ${EMAIL}.`,
      `add <${EMAIL}>`,
      `Please add RUTH@Example.com!`,
      `Her address:${EMAIL}`,
    ])
      expect(reason(said(text), { email: EMAIL }), text).toBeNull()
    expect(reason(said("Yes", `Add ${EMAIL}`), { email: EMAIL })).toBeNull()
  })

  it("takes no address that is only like the one that the owner wrote", () => {
    for (const text of [
      "Add Ruth",
      `Add not${EMAIL}`,
      `Add ${EMAIL}.evil.example`,
      "Add ruth@example.co",
    ])
      expect(reason(said(text), { email: EMAIL }), text).toBe("not_said")
  })

  it("wants the person named by a name or by the address, as whole words", () => {
    const person = [
      { kind: "name", text: "Ruth Example" },
      { kind: "name", text: "Ruth" },
      { kind: "email", text: EMAIL },
    ] as const
    for (const text of [
      "Switch ruth off",
      `${EMAIL} off`,
      "off: Ruth  Example",
    ])
      expect(reason(said(text), { person }), text).toBeNull()
    for (const text of ["Switch them off", "Tell the truth", "Ruthless"])
      expect(reason(said(text), { person }), text).toBe("not_said")
  })

  it("wants every part of a new name", () => {
    const names = ["Ruth", "Zoë"]
    expect(reason(said("She is Ruth Zoë"), { names })).toBeNull()
    expect(reason(said("She is Ruth Zo\u0065\u0308"), { names })).toBeNull()
    expect(reason(said("She is Ruth"), { names })).toBe("not_said")
    expect(reason(said("She is Ruth"), { names: ["Ruth", ""] })).toBeNull()
  })

  it("wants the owner to have said what happens with the bots", () => {
    for (const text of ["Stop them", "let her bots go on", "keep them"])
      expect(reason(said(text), { bots: true }), text).toBeNull()
    expect(reason(said("Switch Ruth off"), { bots: true })).toBe("not_said")
  })

  it("lets nothing through once other words were read, or outside the chat", () => {
    const words = { ...said(`Add ${EMAIL}`), hasRead: true }
    expect(reason(words, { email: EMAIL })).toBe("has_read")
    expect(reason(undefined, { email: EMAIL })).toBe("only_in_chat")
  })
})
