/**
 * How ktrader sends a mail to one person: with Amazon SES, as the role of the server, so there is no key.
 * `docs/architecture.md`, "Signing in by mail", says what has to be set up.
 *
 * Without `MAIL_FROM` and `SITE_URL` there is no mailer, and whoever asks says so. Nothing here writes an
 * address, a link or the text of a mail into the log.
 */
import { SendEmailCommand, SESv2Client } from "@aws-sdk/client-sesv2"

export interface Mail {
  to: string
  subject: string
  text: string
  html: string
}

export interface Mailer {
  /** The address of the site that people open, such as https://ktrader.example. Links in mails begin with it. */
  readonly site: string
  /** Rejects when the mail was not taken. The message names no address. */
  send(mail: Mail): Promise<void>
}

/** Where the links of a mail lead. Never taken from a request: whoever sends one could name a site of their own. */
export function siteIn(
  env: Readonly<Record<string, string | undefined>>
): string | null {
  const url = URL.parse(env.SITE_URL?.trim() ?? "")
  const isOwnMachine = url?.hostname === "localhost"
  return url && (url.protocol === "https:" || isOwnMachine) ? url.origin : null
}

const LONGEST_MS = 15_000

export function mailer(
  env: Readonly<Record<string, string | undefined>> = process.env
): Mailer | null {
  const from = env.MAIL_FROM?.trim()
  const site = siteIn(env)
  if (!from || !site) return null
  return {
    site,
    async send({ to, subject, text, html }) {
      const utf8 = (Data: string) => ({ Data, Charset: "UTF-8" })
      const client = new SESv2Client({ region: env.AWS_REGION })
      // What SES says can name the address, so only the kind of the failure goes on.
      const failure = await client
        .send(
          new SendEmailCommand({
            FromEmailAddress: from,
            Destination: { ToAddresses: [to] },
            Content: {
              Simple: {
                Subject: utf8(subject),
                Body: { Text: utf8(text), Html: utf8(html) },
              },
            },
          }),
          { abortSignal: AbortSignal.timeout(LONGEST_MS) }
        )
        .then(
          () => null,
          (error: unknown) => (error instanceof Error ? error.name : "unknown")
        )
        .finally(() => client.destroy())
      if (failure !== null)
        throw new Error(`Amazon SES did not take the mail: ${failure}.`)
    },
  }
}
