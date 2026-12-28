import { signOut } from "../session"

/** Signs out: ends the session cookie and shows the sign-in page. */
export function POST(request: Request): Response {
  return signOut(request)
}
