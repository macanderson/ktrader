import type { WholeExperiment } from "@/server/capabilities/experiments-read"

/** What can still be done with an experiment, by how it stands. The capabilities refuse the rest. */
export interface Controls {
  /** An agent or its study can work on it. */
  work: boolean
  /** The first reading fixes the plan. */
  plan: boolean
  steps: boolean
  reading: boolean
  /** Its state, its verdict and its result. */
  end: boolean
}

export function controlsOf({
  status,
  readings = [],
  imported,
}: Pick<WholeExperiment, "status" | "readings" | "imported">): Controls {
  const isOpen = status === "planned" || status === "running"
  // The old record is a record: what it says was written down before there was a Lab.
  const isOurs = imported === null
  return {
    work: isOurs && isOpen,
    plan: isOurs && isOpen && readings.length === 0,
    steps: isOurs && isOpen,
    reading: isOurs && status !== "abandoned",
    end: isOurs,
  }
}
