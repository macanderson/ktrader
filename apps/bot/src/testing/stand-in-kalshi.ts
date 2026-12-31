/**
 * The bot with real money as a program of its own, for the browser test that moves it
 * to another account from the Bot page. `stand-in.ts` says why it is a program, and is
 * the same for the bot on paper.
 *
 *   node --import tsx src/testing/stand-in-kalshi.ts <folder> <time>
 *
 * Kalshi is the stand-in exchange of this computer, so no order leaves it. There are
 * $500 in the main account and $100 in subaccount 3. The bot starts in the main one,
 * says "running", and goes on with its documents in the folder until its input ends.
 */
import { DOLLAR } from "@ktrader/core"
import { folderStore } from "@ktrader/db"

import { setUp, TAKE } from "./exchange-desk"

const [folder, time] = process.argv.slice(2)
const pageNow = Number(time)
if (!folder || !Number.isSafeInteger(pageNow))
  throw new Error("Say which folder and which time to use.")

const desk = await setUp("real", {
  store: folderStore(folder),
  // The page's clock stands still at `pageNow`. Its start then comes after this one.
  startTs: pageNow - 30_000,
})
const { floor } = desk.exchange
floor.open(500 * DOLLAR)
floor.openSubaccount(3, 100 * DOLLAR)
desk.trader("stand-in")
await desk.arm(TAKE, { armedUntil: null })
await desk.until(async () => {
  const status = await desk.status()
  if (status?.state !== "running")
    throw new Error(`The bot does not run. ${status?.problem ?? ""}`)
})

// Also when the test is killed: its end of the pipe closes with it.
process.stdin.on("end", () => process.exit()).resume()
process.stdout.write("running\n")
for (;;) await desk.pass(1_000)
