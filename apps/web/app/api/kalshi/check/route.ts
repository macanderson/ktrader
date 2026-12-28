import { checkConnection } from "@ktrader/kalshi/check"
import { CredentialError, credentialsFrom } from "@ktrader/kalshi/sign"
import { connection } from "next/server"

export const maxDuration = 45

/** Tells the owner whether the saved Kalshi key works from this deployment. Reports facts, never values. */
export async function GET(): Promise<Response> {
  await connection()
  const where = {
    region: process.env.VERCEL_REGION ?? "local",
    environment: process.env.VERCEL_ENV ?? "local",
  }
  const names = Object.keys(process.env)
    .filter((name) => /KALSHI/i.test(name))
    .sort()
  try {
    const credentials = credentialsFrom(
      process.env.KALSHI_API_KEY_ID,
      process.env.KALSHI_PRIVATE_KEY
    )
    if (!credentials)
      return Response.json({ ...where, names, key: "missing" }, { status: 503 })
    const report = await checkConnection(credentials)
    return Response.json({
      ...where,
      names,
      key: credentials.privateKey.asymmetricKeyType,
      ...report,
    })
  } catch (error) {
    // Anything but our own error could carry details that do not belong in a response.
    const problem =
      error instanceof CredentialError
        ? error.message
        : "The check could not be completed."
    return Response.json(
      { ...where, names, key: "unreadable", problem },
      { status: 500 }
    )
  }
}
