import { expect, it } from "vitest"

import { withoutTheShell } from "./servers"

it("starts no test server with a key or an address of the shell", () => {
  expect(
    withoutTheShell({
      PATH: "/bin",
      CI: "1",
      E2E_PORT: "4000",
      https_proxy: "http://localhost:1",
      NODE_EXTRA_CA_CERTS: "/ca.pem",
      DATABASE_URL: "made-up",
      BLOB_READ_WRITE_TOKEN: "made-up",
      KALSHI_PRIVATE_KEY: "made-up",
      SOMETHING_NEW: "made-up",
    })
  ).toEqual({
    DATABASE_URL: "",
    BLOB_READ_WRITE_TOKEN: "",
    KALSHI_PRIVATE_KEY: "",
    SOMETHING_NEW: "",
  })
})
