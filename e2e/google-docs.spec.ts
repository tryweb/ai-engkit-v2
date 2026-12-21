import { expect, test, type Page } from "@playwright/test";

test.describe.configure({ mode: "serial" });

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByRole("textbox", { name: "Password" }).fill(process.env.ADMIN_PASSWORD ?? "testadmin123");
  await page.getByRole("button", { name: "Sign In" }).click();
  await expect(page).not.toHaveURL(/\/login$/);
}

test("Google Docs page walks not-configured to configured with a masked secret", async ({ page }) => {
  await signIn(page);
  await page.goto("/google-docs");

  await expect(page.getByRole("heading", { name: "Google Docs & Sheets" })).toBeVisible();
  await expect(page.locator("code", { hasText: "/api/auth/google/callback" }).first()).toBeVisible();
  await expect(page.getByText("Google Sheets API")).toBeVisible();

  await page.locator("#google-client-id").fill("e2e-client-id");
  await page.locator("#google-client-secret").fill("e2e-secret-value");
  await page.getByRole("button", { name: "Save client" }).click();

  // Save reloads the page; the secret must only ever appear masked.
  await expect(page.locator("#google-client-id")).toHaveValue("e2e-client-id");
  const placeholder = await page.locator("#google-client-secret").getAttribute("placeholder");
  expect(placeholder).toContain("leave blank to keep");
  expect(await page.content()).not.toContain("e2e-secret-value");

  const client = await page.request.get("/api/google/client");
  expect(client.ok()).toBe(true);
  const body = await client.json();
  expect(body).toMatchObject({ configured: true, clientId: "e2e-client-id", hasSecret: true });
  expect(JSON.stringify(body)).not.toContain("e2e-secret-value");

  await expect(page.getByRole("button", { name: "Connect Google" })).toBeEnabled();
});
