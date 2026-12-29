import { tmpdir } from "node:os"

import { blobStore } from "@ktrader/db"
import { bulkRest } from "@ktrader/live/jobs/kalshi"
import { runPack } from "@ktrader/live/jobs/record/pack"
import { readSecondCopy } from "@ktrader/live/jobs/record/second"
import { recorderSecrets } from "@ktrader/live/jobs/record/settings"
import { sleep } from "@ktrader/live/jobs/report"
import {
  nightlyOnStores,
  PACK_AFTER,
  packHours,
  readShiftSettings,
} from "recorder/shift"

import { cronJob } from "../cron"

/** An hour of every stream takes seconds. The nightly check reads a day of every family from Kalshi. */
export const maxDuration = 800

/** For the nightly check, which reads in bulk and waits for its turn like the other jobs that do. */
const rest = bulkRest()

/** `cronJob` logs one line per run with the report, and what went wrong is in that. */
const quiet = (): void => undefined

/**
 * Ten minutes past every hour: joins what the shifts recorded into the hour's
 * files, in two stores, and deletes the parts once both copies read back
 * right. From 06:10 UTC it also runs the recorder's nightly check for the day
 * before. See `docs/recorder-on-vercel.md`.
 */
export const GET = cronJob("pack", maxDuration, (tools) => {
  const settings = readShiftSettings(process.env)
  const copy = readSecondCopy(process.env)
  const now = (): number => tools.clock.now()
  return runPack({
    ...tools,
    second: copy.token === null ? null : blobStore(copy.token),
    oneCopyWhy: copy.why,
    packAfterMs: PACK_AFTER,
    pack: ({ primary, second, deadline }) =>
      packHours({ primary, second, now, log: quiet, deadline }),
    nightly: ({ primary, second, waiting, turn, signal }) =>
      nightlyOnStores({
        primary,
        second,
        families: settings.families,
        extraFamilies: settings.extraFamilies,
        coins: settings.coins,
        spot: settings.spot,
        rest,
        tmpDir: tmpdir(),
        waiting,
        notify: {
          url: settings.notifyUrl,
          topic: settings.notifyTopic,
          secrets: recorderSecrets(process.env),
          fetch: (input, init) => fetch(input, init),
          sleep: (ms) => sleep(tools.clock, ms),
        },
        turn,
        now,
        log: quiet,
        signal,
      }),
  })
})
