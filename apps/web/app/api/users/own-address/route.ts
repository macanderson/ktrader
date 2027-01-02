import { isText, shape } from "@ktrader/db/check"

import { route } from "../../../../server/http"
import {
  readUsers,
  saveOwnAddress,
  userTools,
} from "../../../../server/users/service"

/** The address that signs the super user in by mail. `saveUserProfile` notes the change in the audit log. */
export const POST = route(
  {
    feature: "system",
    changes: true,
    body: shape<{ email: string }>({ email: isText }),
  },
  async ({ viewer, body: { email } }) => {
    const tools = userTools(viewer)
    const done = await saveOwnAddress(tools, email)
    return done.ok
      ? { ok: true, value: { ...done.value, list: await readUsers(tools) } }
      : done
  }
)
