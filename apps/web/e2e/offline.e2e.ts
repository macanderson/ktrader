import { expect, test } from "@playwright/test"

test.use({ serviceWorkers: "allow" })

test("without a connection a page says so, and shows no old price", async ({
  page,
  context,
}) => {
  await page.goto("/levels?practice")
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await context.setOffline(true)
  await page.goto("/journal")
  await expect(
    page.getByRole("heading", { name: "You're offline" })
  ).toBeVisible()
  await expect(page.getByText(/\$\d/)).toHaveCount(0)
  await context.setOffline(false)
  await page.getByRole("button", { name: "Try again" }).click()
  await expect(
    page.getByRole("heading", { name: "Journal", exact: true })
  ).toBeVisible()
})
