/** The check of the migrations on a real Postgres (CI's job "migrations") keeps to a test server. */
import { describe, expect, it } from "vitest"

import { testServer } from "../scripts/upgrade-check"

describe("where the check of the migrations may run", () => {
  it("takes a server on this machine", () => {
    expect(testServer("postgres://postgres:x@127.0.0.1:5432/postgres").port).toBe(
      "5432"
    )
  })

  it("refuses every other address", () => {
    for (const url of [
      undefined,
      "",
      "postgres://u:p@db.ktrader.internal:5432/ktrader",
      "postgres://u:p@127.0.0.1.example.com/postgres",
      "postgres://u:p@127.0.0.1/postgres?host=db.ktrader.internal",
    ])
      expect(() => testServer(url)).toThrow("TEST_POSTGRES_URL")
  })
})
