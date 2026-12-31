/** One question of the shepherd to a capability, and the answer as a model reads it. */
import { type Asker, forModel, invoke } from "../capabilities/invoke"
import { logError } from "../log"

export interface Told {
  ok: boolean
  text: string
  /** The input was wrong, so another one may work. */
  misused: boolean
}

/** Never fails: what went wrong is the answer. */
export async function askCapability(
  name: string,
  input: unknown,
  asker: Asker
): Promise<Told> {
  try {
    const answer = await invoke(name, input, asker)
    return answer.ok
      ? { ok: true, text: forModel(name, answer.value), misused: false }
      : {
          ok: false,
          text: answer.refusal.error,
          misused: answer.refusal.reason === "bad_input",
        }
  } catch (error) {
    logError(`answering the shepherd's ${name}`, error)
    return {
      ok: false,
      text: "The storage or Kalshi did not answer.",
      misused: false,
    }
  }
}
