/**
 * Whether the shepherd is on, and what a wake may cost. One setting says both. It lives on
 * the server, where no capability reaches: an agent does not turn itself on or off (the
 * owner's word of 30 December 2026).
 */

export type ShepherdSwitch =
  | {
      isOn: true
      /** The most that one wake may spend on models, in dollars. */
      limitUsd: number
    }
  | {
      isOn: false
      /** What is wrong with the setting. Null when it is not set. */
      problem: string | null
    }

export function shepherdSwitch(
  env: Readonly<Record<string, string | undefined>>
): ShepherdSwitch {
  const written = env.SHEPHERD_WAKE_LIMIT_USD?.trim()
  if (!written) return { isOn: false, problem: null }
  const limitUsd = Number(written)
  return limitUsd > 0 && Number.isFinite(limitUsd)
    ? { isOn: true, limitUsd }
    : {
        isOn: false,
        problem:
          "SHEPHERD_WAKE_LIMIT_USD has to be a number of dollars above 0, like 2. Correct it on Vercel and deploy again.",
      }
}
