import { describe, expect, it } from "vitest"

import { backendAddress, isBackendItself } from "./address"

const of = (BACKEND_URL: string, more: Record<string, string> = {}) =>
  backendAddress({ BACKEND_URL, ...more })

describe("the address of the backend", () => {
  it("is null without the setting: this deployment then does everything itself", () => {
    expect(backendAddress({})).toBeNull()
    expect(of("  ")).toBeNull()
  })

  it("comes without a slash at its end", () => {
    expect(of("https://backend.example.com/")).toBe(
      "https://backend.example.com"
    )
    expect(of(" https://backend.example.com:8443 ")).toBe(
      "https://backend.example.com:8443"
    )
  })

  it("may do without https on this machine only", () => {
    expect(of("http://localhost:3211")).toBe("http://localhost:3211")
    for (const address of [
      "http://backend.example.com",
      "http://localhost.example.com",
      "ftp://backend.example.com",
    ])
      expect(() => of(address), address).toThrow(
        /^BACKEND_URL does not begin with https:\/\/\. Set it to the https address/
      )
  })

  it("names what else is wrong, and never repeats the value", () => {
    expect(() => of("backend.example.com")).toThrow(/is not an address/)
    expect(() => of("https://backend.example.com/api")).toThrow(
      /has something behind the name/
    )
    const withPassword = () => of("https://me:made-up@backend.example.com")
    expect(withPassword).toThrow(/has a name or a password in it/)
    expect(withPassword).not.toThrow(/made-up/)
  })

  it("is refused when it is this deployment's own", () => {
    for (const name of [
      "VERCEL_URL",
      "VERCEL_BRANCH_URL",
      "VERCEL_PROJECT_PRODUCTION_URL",
    ])
      expect(
        () =>
          of("https://ktrader.example.com", { [name]: "ktrader.example.com" }),
        name
      ).toThrow(/^BACKEND_URL is the address of this deployment itself/)
  })

  it("is known by the name a request came to", () => {
    const backend = "https://ktrader.example.com"
    const came = (headers: Record<string, string>) =>
      isBackendItself(backend, new Headers(headers))
    expect(came({ host: "ktrader.example.com" })).toBe(true)
    expect(
      came({ host: "other.example", "x-forwarded-host": "ktrader.example.com" })
    ).toBe(true)
    expect(came({ host: "app.example.com" })).toBe(false)
  })
})
