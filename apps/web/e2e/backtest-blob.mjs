/**
 * Loaded into the app's server by the browser test of the Backtest page, before
 * the app itself (`node --import`). It sends what the server asks of Vercel's
 * Blob service to a stand-in that the test runs, so that the page reads a
 * sample dataset through its real routes and its real storage code.
 *
 * Nothing in the app knows this file, and it does nothing unless the test has
 * said where its stand-in listens.
 */
import process from "node:process"

const standIn = process.env.BLOB_TEST_SERVICE
const send = globalThis.fetch

const isBlobService = (host) =>
  host === "vercel.com" || host.endsWith(".blob.vercel-storage.com")

if (standIn)
  globalThis.fetch = async (input, init) => {
    const request = new Request(input, init)
    const { host, pathname, search } = new URL(request.url)
    if (!isBlobService(host)) return send(input, init)
    // "https://vercel.com/api/blob?x" is asked for as "/vercel.com/api/blob?x".
    return send(`${standIn}/${host}${pathname}${search}`, {
      method: request.method,
      headers: request.headers,
      body: request.body ? await request.arrayBuffer() : undefined,
    })
  }
