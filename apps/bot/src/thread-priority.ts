/**
 * Lets the bots with real money go first when the machine has too little processor for all.
 *
 * Each of them has a thread of its own, and so has every ten paper bots. Linux shares the
 * processors out by thread, so a thread of paper bots that says it can wait gets less of one
 * only while another thread wants it. With time to spare nothing changes. The first thread
 * never says so: it reads the list of bots and hears the stop for all of them.
 */
import { setPriority } from "node:os"

import { isPaperThread } from "./crew"

/** Steps down from the usual 0. At 5 a thread gets about a third of what one at 0 gets when both want all of a processor. */
export const PAPER_NICE = 5

type SetPriority = (pid: number, priority: number) => void

/** For a thread of bots: only one of paper bots says that it can wait. */
export const yieldToReal = (thread: string, set?: SetPriority): boolean =>
  isPaperThread(thread) && yieldThread(set)

/** Linux takes 0 for the thread that asks. Returns whether it was done. Anything else goes on as before. */
export function yieldThread(set: SetPriority = setPriority): boolean {
  if (process.platform !== "linux") return false
  try {
    set(0, PAPER_NICE)
    return true
  } catch {
    return false
  }
}
