import type { ShepherdReading } from "@/app/shepherd/load"

import { SAMPLE_NOW } from "./samples"

const HOUR = 3_600_000

/** Made-up wakes: one on an alarm with a change, one for research, one of a quiet day, one that failed and one that is damaged. */
export const sampleShepherd: ShepherdReading = {
  whyOff: null,
  limitDollars: 2,
  nextTs: SAMPLE_NOW + 18 * HOUR,
  problems: [],
  older: "sample-older",
  wakes: [
    {
      wake: "sample-1",
      startedTs: SAMPLE_NOW - 2 * HOUR,
      isOver: true,
      alarms: ["Ether's edge may have faded"],
      isResearch: false,
      report: [
        {
          name: "Money",
          text: "The bot with real money made $4.20 since the last report. That is 11 trades, too few to say much.",
        },
        {
          name: "Changes",
          text: "I moved the second paper bot from Ether to Solana.",
        },
        { name: "You", text: "Nothing today." },
      ],
      problem: null,
      changes: [
        {
          ts: SAMPLE_NOW - 2 * HOUR + 240_000,
          summary: "Give Paper 2 the strategy Solana steady.",
          state: "done",
          outcome: "Paper 2 trades Solana steady now.",
        },
        {
          ts: SAMPLE_NOW - 2 * HOUR + 300_000,
          summary: "Start Paper 3.",
          state: "failed",
          outcome: "Paper 3 did not answer.",
        },
      ],
      costDollars: 0.87,
    },
    {
      wake: "sample-5",
      startedTs: SAMPLE_NOW - 6 * HOUR,
      isOver: true,
      alarms: [],
      isResearch: true,
      report: [
        {
          name: "Research",
          text: "Does a sudden rush of buys come before the price? No: 0.2 cents a trade after fees, and chance alone does as well 4 times in 10. Next: the same for sells.",
        },
      ],
      problem: null,
      changes: [],
      costDollars: 0.62,
    },
    {
      wake: "sample-2",
      startedTs: SAMPLE_NOW - 20 * HOUR,
      isOver: true,
      alarms: [],
      isResearch: false,
      report: [{ name: "Changes", text: "I changed nothing." }],
      problem: null,
      changes: [],
      costDollars: 0.41,
    },
    {
      wake: "sample-3",
      startedTs: SAMPLE_NOW - 44 * HOUR,
      isOver: true,
      alarms: [],
      isResearch: false,
      report: [],
      problem: "No model answered. The shepherd tries again.",
      changes: [],
      costDollars: null,
    },
    {
      wake: "sample-4",
      startedTs: null,
      isOver: true,
      alarms: [],
      isResearch: false,
      report: [],
      problem: "This wake cannot be read.",
      changes: null,
      costDollars: null,
    },
  ],
}

export const shepherdNeverAwake: ShepherdReading = {
  whyOff:
    "The shepherd is switched off. To switch it on, set SHEPHERD_WAKE_LIMIT_USD to the dollars that one wake may cost, and deploy again.",
  limitDollars: null,
  nextTs: SAMPLE_NOW + 18 * HOUR,
  problems: [],
  older: null,
  wakes: [],
}
