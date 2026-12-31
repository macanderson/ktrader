/**
 * `BACKEND_URL`: the address of the instance of this app that holds the data.
 *
 * Set, this deployment is a frontend: it has no database, no store and no jobs,
 * passes /api on (`next.config.ts`) and asks for what its pages show
 * (`server/pages/ask.ts`). Not set, it does everything itself. The build, the start
 * of the server and every request ask here, so a wrong value never goes unnoticed.
 */
type Settings = Readonly<Record<string, string | undefined>>

export const BACKEND_NAME = "BACKEND_URL"

/** The names that Vercel gives this very deployment, without "https://". */
const OWN_NAMES = [
  "VERCEL_URL",
  "VERCEL_BRANCH_URL",
  "VERCEL_PROJECT_PRODUCTION_URL",
] as const

/** Only the tests and a developer's own machine have a backend without https. */
const isThisMachine = (hostname: string): boolean =>
  hostname === "localhost" || hostname === "127.0.0.1"

export const POINTS_AT_ITSELF = `${BACKEND_NAME} is the address of this deployment itself. Set it to the address of the backend, or remove it when this deployment is to do everything itself. Then deploy again.`

const wrong = (what: string): Error =>
  new Error(
    `${BACKEND_NAME} ${what}. Set it to the https address of the backend and nothing behind it, such as https://backend.example.com, then deploy again.`
  )

/** The origin of the backend, without a slash at its end. Null when this deployment does everything itself. Throws when the setting is wrong. */
export function backendAddress(
  settings: Settings = process.env
): string | null {
  const said = settings[BACKEND_NAME]?.trim() ?? ""
  if (said === "") return null
  const url = URL.parse(said)
  if (!url) throw wrong("is not an address")
  // The value could hold a password, so no message repeats it.
  if (url.username !== "" || url.password !== "")
    throw wrong("has a name or a password in it")
  if (
    url.protocol !== "https:" &&
    !(url.protocol === "http:" && isThisMachine(url.hostname))
  )
    throw wrong("does not begin with https://")
  if (url.pathname !== "/" || url.search !== "" || url.hash !== "")
    throw wrong("has something behind the name of the server")
  if (OWN_NAMES.some((name) => settings[name]?.trim() === url.host))
    throw new Error(POINTS_AT_ITSELF)
  return url.origin
}

/**
 * Whether a request came to the address of the backend itself. A frontend that
 * gets one would pass it on to itself, over and over.
 */
export const isBackendItself = (backend: string, headers: Headers): boolean =>
  [headers.get("host"), headers.get("x-forwarded-host")].includes(
    new URL(backend).host
  )
