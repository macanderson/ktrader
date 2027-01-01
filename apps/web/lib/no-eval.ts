/**
 * Import this before anything that uses zod, in every bundle of the browser that has it: each
 * schema asks once, when it is made, whether it may build code out of text, and the content policy
 * (`server/headers.ts`) does not allow that. `no-eval.test.ts` names the bundles.
 */
import { config } from "zod/v4/core"

config({ jitless: true })
