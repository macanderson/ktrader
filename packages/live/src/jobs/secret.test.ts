import { describe, expect, it } from "vitest"

import { checkSecret } from "./secret"

describe("checkSecret", () => {
  it("lets the right secret in", () => {
    expect(checkSecret("Bearer open-sesame", "open-sesame")).toBe("ok")
    expect(checkSecret("Bearer open-sesame", " open-sesame\n")).toBe("ok")
  })

  it("turns everything else away", () => {
    for (const header of [
      null,
      "",
      "open-sesame",
      "Bearer ",
      "Bearer open-sesam",
      "Bearer open-sesame1",
      "bearer open-sesame",
      "Basic open-sesame",
    ])
      expect(checkSecret(header, "open-sesame")).toBe("wrong")
  })

  it("lets nobody in while no secret is set", () => {
    for (const secret of [undefined, "", "   "]) {
      expect(checkSecret("Bearer ", secret)).toBe("not_set")
      expect(checkSecret("Bearer undefined", secret)).toBe("not_set")
      expect(checkSecret(null, secret)).toBe("not_set")
    }
  })
})
