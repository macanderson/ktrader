/**
 * The mails that ktrader writes to a person: the link that signs them in, and the invitation.
 *
 * A reader may never have used anything like this, so each says who it is from, the one thing to
 * press, and what to do when nobody asked for it. One source for the plain text and the HTML. The styles stand in
 * the tags, because mail programs drop the rest, and nothing is fetched, so a mail tells nobody that it was read.
 */
import { SIGN_IN_LINK_PATH, SIGN_IN_PATH } from "../../lib/owner/gate"

import type { Mail } from "./send"

interface Content {
  subject: string
  /** The line that a list of mails shows below the subject. */
  preview: string
  title: string
  before: readonly string[]
  button: { words: string; address: string }
  after: readonly string[]
}

const ENTITIES: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
}
const escape = (text: string): string =>
  text.replace(/[&<>"']/g, (sign) => ENTITIES[sign] ?? sign)

const FONT =
  "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"
/** From `docs/brand/source/brand.py`. */
const INK = "#05080B"
const SOFT = "#33434E"
const QUIET = "#5F727E"
const MINT = "#3DFFC9"
const GROUND = "#F1F7F7"

const line = (text: string, colour = SOFT, size = 17): string =>
  `<p style="margin:0 0 16px;font-size:${size}px;line-height:1.5;color:${colour};">${escape(text)}</p>`

function htmlOf({
  subject,
  preview,
  title,
  before,
  button,
  after,
}: Content): string {
  const address = escape(button.address)
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light">
<title>${escape(subject)}</title>
</head>
<body style="margin:0;padding:0;background:${GROUND};${FONT};">
<div style="display:none;max-height:0;overflow:hidden;">${escape(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${GROUND};"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border-radius:14px;overflow:hidden;">
<tr><td style="background:${INK};padding:22px 28px;${FONT};font-size:24px;font-weight:700;letter-spacing:-0.5px;color:#ffffff;">k<span style="color:${MINT};">trader</span></td></tr>
<tr><td style="padding:32px 28px 20px;${FONT};">
<h1 style="margin:0 0 18px;font-size:26px;line-height:1.2;color:${INK};">${escape(title)}</h1>
${before.map((text) => line(text)).join("\n")}
<table role="presentation" cellpadding="0" cellspacing="0" style="margin:26px 0;"><tr><td style="background:${MINT};border-radius:10px;"><a href="${address}" style="display:inline-block;padding:15px 30px;${FONT};font-size:18px;font-weight:700;color:${INK};text-decoration:none;">${escape(button.words)}</a></td></tr></table>
${after.map((text) => line(text, SOFT, 15)).join("\n")}
<p style="margin:22px 0 4px;font-size:13px;line-height:1.5;color:${QUIET};">If the button does nothing, copy this address into your browser:</p>
<p style="margin:0 0 12px;font-size:13px;line-height:1.5;color:${QUIET};word-break:break-all;">${address}</p>
</td></tr>
</table>
</td></tr></table>
</body>
</html>
`
}

const textOf = ({ title, before, button, after }: Content): string =>
  [
    title,
    ...before,
    `${button.words}:\n${button.address}`,
    ...after,
    "ktrader",
  ].join("\n\n") + "\n"

const mailOf = (to: string, content: Content): Mail => ({
  to,
  subject: content.subject,
  text: textOf(content),
  html: htmlOf(content),
})

/** "Hello Ada," or "Hello," to somebody whose name nobody gave. */
const hello = (firstName: string): string =>
  firstName.trim() === "" ? "Hello," : `Hello ${firstName.trim()},`

/**
 * The link that signs somebody in. The secret stands behind `#`: a browser never sends that part, so no
 * server, log or mail scanner that fetches the page sees it.
 */
export const signInMail = ({
  to,
  firstName,
  site,
  token,
  minutes,
}: {
  to: string
  firstName: string
  site: string
  token: string
  minutes: number
}): Mail =>
  mailOf(to, {
    subject: "Your link to sign in to ktrader",
    preview: `It works once, and for ${minutes} minutes.`,
    title: "Sign in to ktrader",
    before: [
      hello(firstName),
      "You asked to sign in. Press the button, and then press Sign in on the page that opens.",
    ],
    button: {
      words: "Sign in to ktrader",
      address: `${site}${SIGN_IN_LINK_PATH}#${token}`,
    },
    after: [
      `The link works once, and for ${minutes} minutes. After that, ask for a new one on the sign-in page.`,
      "If you did not ask for this, you need not do anything. Do not pass this mail on to anybody: the link opens your account.",
    ],
  })

/**
 * Tells somebody that they were added. It holds no secret, so it may lie in a mailbox for weeks and works every time:
 * it leads to the sign-in page, which sends the link.
 */
export const invitationMail = ({
  to,
  firstName,
  from,
  site,
}: {
  to: string
  firstName: string
  /** Who added them. */
  from: string
  site: string
}): Mail =>
  mailOf(to, {
    subject: `${from} invited you to ktrader`,
    preview: "You can sign in with your email address. There is no password.",
    title: "You are invited to ktrader",
    before: [
      hello(firstName),
      `${from} has made an account for you on ktrader, an app that follows markets and trades in them with small programs called bots.`,
      `You need no password. Press the button and type your email address, ${to}. We then send you a second mail with a link that signs you in.`,
    ],
    button: { words: "Open ktrader", address: `${site}${SIGN_IN_PATH}` },
    after: [
      "Your account is empty to begin with. Nothing is bought, and no money moves, until you set something up yourself.",
      `If you do not know ${from}, you need not do anything.`,
    ],
  })
