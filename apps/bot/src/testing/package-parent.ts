/**
 * A bot in a process of its own, for the test that kills it. It starts what
 * `package-stand-in.ts` does, and says so once that has answered a question.
 */
import { fileURLToPath } from "node:url"
import { BroadcastChannel } from "node:worker_threads"

import { startPackageProcess } from "../package-bridge"
import { PACKAGE_WIRE } from "../package-odds"
import type { PackageNews } from "../package-odds"
import { market } from "./bench"

const { PATH = "", CONTRACT_PACKAGES = "" } = process.env
startPackageProcess(
  "odds",
  fileURLToPath(new URL("package-stand-in.ts", import.meta.url)),
  { PATH, CONTRACT_PACKAGES }
)
// The open channel keeps this process going until it is killed.
const channel = new BroadcastChannel(PACKAGE_WIRE)
channel.onmessage = (event) => {
  const { data } = event as { data: PackageNews }
  if (data.kind === "answer") process.stdout.write("answered\n")
}
channel.postMessage({
  ...{ kind: "ask", from: "test", now: 0, minuteTs: null },
  ...{ spec: market(), quote: null, index: [] },
} satisfies PackageNews)
