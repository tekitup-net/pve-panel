import { test, expect } from '@playwright/test';

const signIn = async (page) => {
  await page.goto(process.env.E2E_ADMIN_URL);
  await page.locator('#login-form [name=email]').fill('admin@example.com');
  await page.locator('#login-form [name=password]').fill('correct-horse-battery');
  await page.locator('#login-form button[type=submit]').click();
  await expect(page.locator('#vm-rows tr').first()).toBeVisible();
};

test('lists servers with the customer assignment, and a line opens the page of the server', async ({ page }) => {
  await signIn(page);
  const row = page.locator('tr[data-vmid="101"]');
  await expect(row).toContainText('lena@example.com');
  await row.locator('a').click();
  const server = page.locator('[data-server="101"]');
  await expect(server.locator('select')).toHaveValue(/\d+/);
  await expect(server.locator('[data-server-action="start"]')).toBeVisible();
});

test('customers page shows the customer', async ({ page }) => {
  await signIn(page);
  await page.locator('#nav-customers').click();
  await expect(page.locator('tr[data-user]', { hasText: 'lena@example.com' })).toBeVisible();
});

test('about page shows the running version', async ({ page }) => {
  await signIn(page);
  await page.locator('#nav-about').click();
  await expect(page.locator('.about-version')).toContainText(/^v\d+\.\d+\.\d+/);
});
