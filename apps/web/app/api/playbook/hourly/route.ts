import { PLAYBOOKS } from "@ktrader/live/playbook"

import { answerPlaybook } from "../playbook"

/** Which rule for the hourly price levels is on duty, since when, and how each one did on paper. */
export const GET = (): Promise<Response> => answerPlaybook(PLAYBOOKS.KXBTCD)
