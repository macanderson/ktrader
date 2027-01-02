import { spawn } from "node:child_process"
import { chromium, devices } from "@playwright/test"
const browser = await chromium.launch()
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
for (let i = 0; i < 16; i++) {
  const port = 3900 + i
  const s = spawn("node_modules/.bin/next", ["start", "-p", String(port)], { env: { ...process.env, KTRADER_SAMPLE_RECORDS: "1", OWNER_ACCESS_KEY: "", OWNER_LOCK: "off", VERCEL: "" } })
  for (;;) { try { await fetch(`http://localhost:${port}`); break } catch { await sleep(100) } }
  const context = await browser.newContext({ ...devices["Pixel 7"], serviceWorkers: "block" })
  if (i % 2) await context.tracing.start({ snapshots: true, sources: true })
  const page = await context.newPage()
  const log = []
  const t0 = Date.now()
  const cdp = await context.newCDPSession(page)
  await cdp.send("Network.enable")
  const ids = new Set()
  cdp.on("Network.requestWillBeSent", (e) => { if (e.request.url.includes("/agent/chat")) ids.add(e.requestId) })
  for (const e of ["responseReceived", "dataReceived", "loadingFinished", "loadingFailed"])
    cdp.on(`Network.${e}`, (p) => { if (ids.has(p.requestId)) log.push(`${e}@${Date.now() - t0}${p.dataLength ? "/" + p.dataLength : ""}${p.canceled ? " canceled" : ""}`) })
  for (const e of ["request", "requestfinished", "requestfailed"])
    page.on(e, (r) => { if (r.url().includes("/agent/chat")) log.push(`${e}@${Date.now() - t0}`) })
  page.on("console", (m) => log.push(`console ${m.text().slice(0, 80)}`))
  await page.goto(`http://localhost:${port}/?practice`)
  await page.getByRole("button", { name: "Agent" }).click()
  await page.getByText("needs the key of a model provider").waitFor()
  await sleep(3000)
  let direct = ""
  try { direct = JSON.stringify(await (await fetch(`http://localhost:${port}/api/agent/chat?`, { signal: AbortSignal.timeout(3000) })).text()) } catch (e) { direct = String(e) }
  console.log(i, log.join(" | "), "| node:", direct)
  await context.close(); s.kill()
}
await browser.close()
