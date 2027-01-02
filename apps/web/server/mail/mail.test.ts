/** What the mails say, and when there is a way to send one. Nothing is sent. */
import { describe, expect, it } from "vitest"

import { mailer, siteIn } from "./send"
import { invitationMail, signInMail } from "./texts"

const SITE = "https://ktrader.test"
const TOKEN = "a-made-up-token"
const link = signInMail({
  ...{ to: "ruth@example.com", firstName: "Ruth", site: SITE },
  ...{ token: TOKEN, minutes: 15 },
})
const invitation = invitationMail({
  ...{ to: "ruth@example.com", firstName: "Ruth", from: "Max Example" },
  site: SITE,
})

describe("the mail with the link", () => {
  it("holds it once in the text and for the button, and never where a server would read it", () => {
    expect(link.text).toContain(`${SITE}/sign-in/link#${TOKEN}`)
    expect(link.html).toContain(`href="${SITE}/sign-in/link#${TOKEN}"`)
    expect(link.html).not.toMatch(new RegExp(`[?/=]${TOKEN}`))
    expect(link.subject).not.toContain(TOKEN)
  })

  it("says how long it works and what to do when nobody asked for it", () => {
    for (const body of [link.text, link.html]) {
      expect(body).toContain("Hello Ruth,")
      expect(body).toContain("works once, and for 15 minutes")
      expect(body).toContain("If you did not ask for this")
    }
  })
})

it("the invitation says who it is from and leads to the sign-in page, with nothing secret in it", () => {
  expect(invitation.subject).toBe("Max Example invited you to ktrader")
  expect(invitation.text).toContain(`${SITE}/sign-in\n`)
  expect(invitation.text).not.toContain("#")
  expect(invitation.text).toContain("ruth@example.com")
})

it("loads nothing from anywhere, so nobody learns that a mail was read", () => {
  for (const { html } of [link, invitation]) {
    expect(html).not.toMatch(/<(img|link|script|iframe)|src=|url\(/i)
    expect(
      html.match(/https?:\/\/[^"<]+/g)?.every((url) => url.startsWith(SITE))
    ).toBe(true)
  }
})

it("lets no name write HTML", () => {
  const { html } = invitationMail({
    ...{ to: "ruth@example.com", firstName: "<b>Ruth</b>" },
    ...{ from: '"><script>', site: SITE },
  })
  expect(html).not.toContain("<b>Ruth")
  expect(html).not.toContain("<script>")
})

it("has a way to send only with a sender and the address of the site", () => {
  const MAIL_FROM = "ktrader <hello@ktrader.test>"
  expect(mailer({ MAIL_FROM, SITE_URL: `${SITE}/` })?.site).toBe(SITE)
  for (const env of [
    {},
    { MAIL_FROM },
    { SITE_URL: SITE },
    { MAIL_FROM: " ", SITE_URL: SITE },
    { MAIL_FROM, SITE_URL: "http://ktrader.test" },
    { MAIL_FROM, SITE_URL: "ktrader.test" },
  ])
    expect(mailer(env)).toBeNull()
  expect(siteIn({ SITE_URL: "http://localhost:3000" })).toBe(
    "http://localhost:3000"
  )
})
