import { expect, it } from "vitest"

import { addressesIn, publicAddress } from "./web-address"

it.each([
  ["https://docs.kraken.com/api/?a=1#part", "https://docs.kraken.com/api/?a=1"],
  ["http://example.com", "http://example.com/"],
])("takes the public page %s", (typed, address) => {
  expect(publicAddress(typed)).toBe(address)
})

it.each([
  "file:///etc/passwd",
  "ftp://example.com/",
  "javascript:alert(1)",
  "no address",
  "http://localhost/",
  "http://app.localhost/",
  "http://127.0.0.1/",
  "http://2130706433/",
  "http://0x7f.1/",
  "http://10.0.0.8/",
  "http://192.168.1.1/",
  "http://169.254.169.254/latest/meta-data/",
  "http://8.8.8.8/",
  "http://[::1]/",
  "http://[::ffff:10.0.0.1]/",
  "http://intranet/",
  "http://metadata.google.internal/",
  "http://metadata.google.internal./",
  "http://printer.local/",
  "https://example.com:8443/",
  "https://user:word@example.com/",
])("refuses %s", (typed) => {
  expect(publicAddress(typed)).toBeNull()
})

it("finds the public addresses in what a person wrote", () => {
  expect(
    addressesIn(
      "Read https://example.com/a. Not http://10.0.0.1/ (or https://b.org)!"
    )
  ).toEqual(["https://example.com/a", "https://b.org/"])
})
