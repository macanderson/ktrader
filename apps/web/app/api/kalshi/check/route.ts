import { route } from "../../../../server/http"

import { deployedCheck } from "./check"

export const maxDuration = 45

/** Tells the owner whether the saved Kalshi key works from this deployment. Reports facts, never values. */
export const GET = route({ feature: "system" }, () => deployedCheck())
