import { describe, expect, it } from "vitest"

import { COINS, FIRST_FAMILIES } from "../families"
import { readShiftSettings } from "./settings"

/** Four coins, though the server records the index of more: each one costs on Vercel. */
const INDEX_IDS = {
  BTC: "BRTI",
  ETH: "ETHUSD_RTI",
  SOL: "SOLUSD_RTI",
  XRP: "XRPUSD_RTI",
}

describe("what a shift records", () => {
  it("is the first families and coins of the recorder on a server, when nothing is set", () => {
    const settings = readShiftSettings({})
    expect(settings).toEqual({
      families: [...FIRST_FAMILIES],
      extraFamilies: [],
      coins: COINS,
      indexIds: INDEX_IDS,
      spot: [
        ...COINS.map((coin) => `kraken:${coin}`),
        ...COINS.map((coin) => `bitstamp:${coin}`),
      ],
      verifyMs: 300_000,
      listMs: 300_000,
      notifyUrl: null,
      notifyTopic: null,
      problems: [],
      forbidden: null,
    })
    // Only the two exchanges this project may use.
    expect(new Set(settings.spot.map((key) => key.split(":")[0]))).toEqual(
      new Set(["kraken", "bitstamp"])
    )
  })

  it("reads the recorder's own settings", () => {
    expect(
      readShiftSettings({
        RECORDER_FAMILIES: "KXBTC15M, KXBTCD,KXBTC15M",
        RECORDER_NIGHTLY_EXTRA_FAMILIES: "KXDOGE15M,KXBTCD",
        RECORDER_INDEX_IDS: "BTC=BRTI2,ETH=ETHUSD_RTI",
        RECORDER_VERIFY_SECONDS: "120",
        RECORDER_NOTIFY_URL: "https://hooks.example/abc",
        RECORDER_NOTIFY_TOPIC: " ktrader ",
      })
    ).toMatchObject({
      families: ["KXBTC15M", "KXBTCD"],
      // A family that is recorded live is not an extra one.
      extraFamilies: ["KXDOGE15M"],
      indexIds: { BTC: "BRTI2", ETH: "ETHUSD_RTI" },
      verifyMs: 120_000,
      notifyUrl: "https://hooks.example/abc",
      notifyTopic: "ktrader",
      problems: [],
      forbidden: null,
    })
  })

  it("takes the usual value for a setting it cannot use, and says so", () => {
    const settings = readShiftSettings({
      RECORDER_FAMILIES: "KXBTC15M,kx btc",
      RECORDER_INDEX_IDS: "BTC=BRTI,DOGE=DOGE_RTI",
      RECORDER_VERIFY_SECONDS: "often",
      RECORDER_NOTIFY_URL: "ftp://hooks.example",
    })
    expect(settings).toMatchObject({
      families: [...FIRST_FAMILIES],
      indexIds: INDEX_IDS,
      verifyMs: 300_000,
      notifyUrl: null,
      forbidden: null,
    })
    expect(settings.problems).toEqual([
      'RECORDER_FAMILIES holds "kx btc", which is not the name of a contract family. Write names such as KXBTC15M, with commas between them. The usual families are recorded until it is fixed.',
      `RECORDER_INDEX_IDS holds "DOGE=DOGE_RTI". Write it like BTC=BRTI,ETH=ETHUSD_RTI with the coins ${COINS.join(", ")}. The usual names are used until it is fixed.`,
      'RECORDER_VERIFY_SECONDS is "often". Set it to a number from 0 to 86400, or leave it out for 300.',
      "RECORDER_NOTIFY_URL is not a web address. Set it to the webhook that should get the nightly line, or leave it out.",
    ])
  })

  it.each([
    ["RECORDER_FAMILIES", "COINBASE", "coinbase"],
    ["RECORDER_NOTIFY_URL", "https://api.gemini.com/hook", "gemini"],
    ["RECORDER_INDEX_IDS", "BTC=crypto.com", "crypto.com"],
    ["RECORDER_SPOT_URL", "wss://api.exchange.bullish.com", "bullish"],
  ])(
    "records nothing while %s names an exchange it may never use",
    (name, value, source) => {
      expect(readShiftSettings({ [name]: value }).forbidden).toBe(
        `${name} names ${source}, which must never be recorded. Remove it.`
      )
    }
  )

  it("looks at the recorder's settings only", () => {
    expect(
      readShiftSettings({ HOME_PAGE: "https://coinbase.com" }).forbidden
    ).toBeNull()
  })
})
