import { test, expect } from '@playwright/test';

const signIn = async (page) => {
  await page.goto(process.env.E2E_CUSTOMER_URL);
  await page.locator('#login-form [name=email]').fill('lena@example.com');
  await page.locator('#login-form [name=password]').fill('another-long-password');
  await page.locator('#login-form button[type=submit]').click();
  await expect(page.locator('#app-view')).toBeVisible();
};

test('signs in and sees only her server', async ({ page }) => {
  await signIn(page);
  await expect(page.locator('.server-row')).toHaveCount(1);
  await expect(page.locator('.server-row[data-vmid="101"]')).toContainText('Lena web');
});

test('opens the server page with specs and power actions', async ({ page }) => {
  await signIn(page);
  await page.locator('.server-row[data-vmid="101"]').click();
  await expect(page.locator('#detail h1')).toContainText('Lena web');
  await expect(page.locator('.specs').first()).toContainText('Server ID');
  await expect(page.locator('[data-power="start"]')).toBeVisible();
});

test('wrong password shows an error and stays on the sign-in page', async ({ page }) => {
  await page.goto(process.env.E2E_CUSTOMER_URL);
  await page.locator('#login-form [name=email]').fill('lena@example.com');
  await page.locator('#login-form [name=password]').fill('not-the-password');
  await page.locator('#login-form button[type=submit]').click();
  await expect(page.locator('#login-error')).toContainText('incorrect');
  await expect(page.locator('#app-view')).toBeHidden();
});
