import { describe, expect, it } from "vitest"

import { senderOf } from "./sender"

const from = (headers: Record<string, string>) => senderOf(new Headers(headers))

describe("senderOf", () => {
  it("believes a browser that says the request comes from this app's own page", () => {
    expect(from({ "sec-fetch-site": "same-origin" })).toBe("this_site")
    // Typed into the address bar, or sent by an installed app.
    expect(from({ "sec-fetch-site": "none" })).toBe("this_site")
  })

  it("turns away another site, also one on a neighbouring address", () => {
    expect(from({ "sec-fetch-site": "cross-site" })).toBe("other_site")
    expect(from({ "sec-fetch-site": "same-site" })).toBe("other_site")
    expect(from({ "sec-fetch-site": "" })).toBe("other_site")
  })

  it("goes by what the browser says first, whatever the origin claims", () => {
    expect(
      from({
        "sec-fetch-site": "cross-site",
        origin: "https://ktrader.test",
        host: "ktrader.test",
      })
    ).toBe("other_site")
  })

  it("compares the origin with the host for a browser that says no more", () => {
    expect(from({ origin: "https://ktrader.test", host: "ktrader.test" })).toBe(
      "this_site"
    )
    expect(
      from({ origin: "http://localhost:3000", host: "localhost:3000" })
    ).toBe("this_site")
    expect(
      from({
        origin: "https://ktrader.test",
        "x-forwarded-host": "ktrader.test",
        host: "internal",
      })
    ).toBe("this_site")
    expect(
      from({ origin: "https://elsewhere.test", host: "ktrader.test" })
    ).toBe("other_site")
    expect(
      from({ origin: "https://ktrader.test:8443", host: "ktrader.test" })
    ).toBe("other_site")
    expect(
      from({
        origin: "https://ktrader.test",
        "x-forwarded-host": "elsewhere.test",
        host: "ktrader.test",
      })
    ).toBe("other_site")
  })

  it("turns away a page that hides where it is, and an origin that is no address", () => {
    expect(from({ origin: "null", host: "ktrader.test" })).toBe("other_site")
    expect(from({ origin: "", host: "ktrader.test" })).toBe("other_site")
    expect(from({ origin: "https://ktrader.test" })).toBe("other_site")
  })

  it("tells a terminal or a script, which sends neither header", () => {
    expect(from({})).toBe("no_browser")
    expect(from({ host: "ktrader.test", "user-agent": "curl/8" })).toBe(
      "no_browser"
    )
    expect(from({ referer: "https://ktrader.test/bot" })).toBe("no_browser")
  })
})
