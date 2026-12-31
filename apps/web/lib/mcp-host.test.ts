import { describe, expect, it } from "vitest"

import { mcpDoor } from "./mcp-host"

const HOST = "mcp.ktrader.test"

describe("the host name for MCP", () => {
  it("is every host while none is set", () => {
    for (const setting of [undefined, "", " "])
      for (const path of ["/", "/mcp", "/api/mcp", "/api/bot"])
        expect(mcpDoor(HOST, path, setting), path).toBe("pass")
  })

  it("serves MCP at three addresses and nothing else", () => {
    for (const host of [HOST, "MCP.ktrader.test", `${HOST}:443`, `${HOST}.`]) {
      for (const path of ["/", "/mcp", "/api/mcp"])
        expect(mcpDoor(host, path, HOST), `${host}${path}`).toBe("mcp")
      for (const path of [
        "/sign-in",
        "/api/session",
        "/api/capabilities",
        "/api/cron/minute",
        "/api/mcp/more",
        "/MCP",
        "/_next/static/chunk.js",
        "/icon.svg",
      ])
        expect(mcpDoor(host, path, HOST), `${host}${path}`).toBe("not_found")
    }
  })

  it("is the only host that serves MCP", () => {
    for (const host of [
      "ktrader.test",
      `x${HOST}`,
      `${HOST}.evil.test`,
      "10.0.0.7:3000",
      null,
    ]) {
      expect(mcpDoor(host, "/api/mcp", HOST), String(host)).toBe("not_found")
      expect(mcpDoor(host, "/api/bot", HOST), String(host)).toBe("pass")
    }
  })
})
