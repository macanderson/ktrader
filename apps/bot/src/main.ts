/**
 * Where the bot starts. The program is `process.ts`.
 *
 * The image has it as one file, which `deploy/bundle.mjs` makes. Read from its many
 * TypeScript files, each thread of the process needs three times the memory, and every bot
 * with real money has a thread. The server names this file here, so it stays the way in.
 */
import { existsSync } from "node:fs"

const isBundled = existsSync(new URL("../bundle/process.mjs", import.meta.url))
await (isBundled ? import("../bundle/process.mjs") : import("./process"))
