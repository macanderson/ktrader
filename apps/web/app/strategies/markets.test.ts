import { describe, expect, it } from "vitest"

import { marketName } from "./markets"

describe("the name of the contracts of a series", () => {
  it("is the coin", () => {
    expect(marketName("KXBTC15M")).toBe("Bitcoin")
    expect(marketName("KXETH15M")).toBe("Ethereum")
    expect(marketName("KXSOL15M")).toBe("Solana")
    expect(marketName("KXXRP15M")).toBe("XRP")
    expect(marketName("KXDOGE15M")).toBe("Dogecoin")
    expect(marketName("KXNEAR15M")).toBe("NEAR")
  })

  it("is Bitcoin for its hourly levels and ranges", () => {
    expect(marketName("KXBTCD")).toBe("Bitcoin")
    expect(marketName("KXBTC")).toBe("Bitcoin")
  })

  it("stays the ticker of a series that is not followed, so no coin is named for it", () => {
    expect(marketName("KXABC15M")).toBe("KXABC15M")
    expect(marketName("TEST")).toBe("TEST")
  })
})
