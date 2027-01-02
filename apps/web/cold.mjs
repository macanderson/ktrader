import { spawn } from "node:child_process"
import { chromium, devices } from "@playwright/test"
const browser = await chromium.launch()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
for (let i = 0; i < 24; i++) {
  const port = 3900 + i
  const s = spawn("node_modules/.bin/next", ["start", "-p", String(port)], { env: { ...process.env, KTRADER_SAMPLE_RECORDS: "1", OWNER_ACCESS_KEY: "", OWNER_LOCK: "off", VERCEL: "" } })
  for (;;) { try { await fetch(`http://localhost:${port}`); break } catch { await sleep(100) } }
  const context = await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block" })
  if (i % 2) await context.tracing.start({ snapshots: true, sources: true })
  const page = await context.newPage()
  const log = []
  const t0 = Date.now()
  await page.addInitScript((isOff) => {
    const { read, cancel } = ReadableStreamDefaultReader.prototype
    const over = new WeakSet()
    ReadableStreamDefaultReader.prototype.read = async function () {
      const got = await read.call(this)
      console.log(`READ done=${got.done} ${got.value?.length} @${performance.now()}`)
      if (got.done) over.add(this)
      return got
    }
    ReadableStreamDefaultReader.prototype.cancel = function (why) {
      console.log(`CANCEL after done=${over.has(this)} @${performance.now()}`)
      return isOff && over.has(this) ? Promise.resolve() : cancel.call(this, why)
    }
    const { abort } = AbortController.prototype
    AbortController.prototype.abort = function (why) {
      console.log(`ABORT @${performance.now()} ${new Error().stack.split("\n").slice(2, 4).join(" ")}`)
      return abort.call(this, why)
    }
  }, i % 3 === 0)
  const cdp = await context.newCDPSession(page)
  await cdp.send("Network.enable")
  const ids = new Set()
  cdp.on("Network.requestWillBeSent", (e) => { if (e.request.url.includes("/agent/chat")) ids.add(e.requestId) })
  for (const e of ["responseReceived", "dataReceived", "loadingFinished", "loadingFailed"])
    cdp.on(`Network.${e}`, (p) => { if (ids.has(p.requestId)) log.push(`${e}@${Date.now() - t0}${p.dataLength ? "/" + p.dataLength : ""}${p.canceled ? " canceled" : ""}`) })
  for (const e of ["request", "requestfinished", "requestfailed"])
    page.on(e, (r) => { if (r.url().includes("/agent/chat")) log.push(`${e}@${Date.now() - t0}`) })
  page.on("console", (m) => if (/READ|CANCEL|ABORT/.test(m.text())) log.push(` ${m.text().slice(0, 220)}`))
  await page.goto(`http://localhost:${port}/?practice`)
  await page.getByRole("button", { name: "Agent" }).click()
  await page.getByText("needs the key of a model provider").waitFor()
  await sleep(3000)
  let direct = ""
  try { direct = JSON.stringify(await (await fetch(`http://localhost:${port}/api/agent/chat?`, { signal: AbortSignal.timeout(3000) })).text()) } catch (e) { direct = String(e) }
  console.log(i, i % 3 === 0 ? "NO-CANCEL-AFTER-DONE" : "as it is", log.join(" | "), "| node:", direct)
  await context.close(); s.kill()
}
await browser.close()
