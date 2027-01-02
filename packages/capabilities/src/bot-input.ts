/** How an agent names a bot. */
import { z } from "zod"

/** Any bot of `bots_list`. The first two have names, `isBotId` of `@ktrader/core/bots/list` knows the others. */
export const bot = z
  .string()
  .regex(/^(?:real|paper|b[0-9a-z]{5})$/)
  .describe(
    'A bot by its id in bots_list. "real" and "paper" are the first bot with real money and the first on paper.'
  )
