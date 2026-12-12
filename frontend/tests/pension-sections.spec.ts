import { expect, test, type Page } from '@playwright/test';
import { applyAuth, setupCoreMocks } from './support/smokeFixtures';

const baseUrl = process.env.SMOKE_URL ?? 'http://localhost:2568';
const authToken =
  process.env.SMOKE_AUTH_TOKEN ?? process.env.TEST_ID_TOKEN ?? null;

const RESULT_SECTIONS = [
  "What you'd live on",
  'What could go wrong',
  'Key dates',
  'Check the numbers',
];

const forecast = {
  forecast: Array.from({ length: 25 }, (_, i) => ({
    age: 65 + i,
    income: 20000,
  })),
  projected_pot_gbp: 500000,
  pension_pot_gbp: 200000,
  current_age: 50,
  retirement_age: 65,
  state_pension_age: 67,
  dob: '1976-01-01',
  earliest_retirement_age: 62,
};

const settings = {
  retirement_age: 65,
  monthly_savings: 500,
  monthly_spending: 2500,
  current_expenses_monthly: 2500,
};

/** Answers a GET of exactly this path, whatever its query. */
const mockPath = (page: Page, path: string, body: unknown) =>
  page.route(
    (url) => url.pathname === path,
    (route) =>
      // The page itself lives at /pension/forecast too.
      route.request().resourceType() === 'document'
        ? route.fallback()
        : route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(body),
          })
  );

const openForecast = async (page: Page, hash = '') => {
  await applyAuth(page, authToken);
  await setupCoreMocks(page);
  await mockPath(page, '/pension/forecast', forecast);
  await mockPath(page, '/pension/settings', settings);
  await mockPath(page, '/pension/profile', {
    owner: 'demo-owner',
    dob: forecast.dob,
    current_age: 50,
    state_pension_age: 67,
  });
  await page.goto(new URL(`/pension/forecast${hash}`, baseUrl).toString());
  await expect(page.getByText('Key dates', { exact: true })).toBeVisible();
};

const section = (page: Page, title: string) =>
  page
    .locator('details')
    .filter({ has: page.locator('> summary', { hasText: title }) });

for (const { width, screens } of [
  { width: 1280, screens: 3 },
  { width: 375, screens: 5 },
]) {
  test.describe(`Pension Forecast at ${width}px (#12186)`, () => {
    test.use({ viewport: { width, height: 800 } });

    test('arrives with its sections closed and short', async ({ page }) => {
      await openForecast(page);

      for (const title of RESULT_SECTIONS) {
        await expect(section(page, title)).not.toHaveAttribute('open');
      }
      const height = await page.evaluate(
        () => document.documentElement.scrollHeight
      );
      expect(height).toBeLessThanOrEqual(screens * 800);
    });

    test('opens the section a link names', async ({ page }) => {
      await openForecast(page, '#retirement-timeline');

      await expect(section(page, 'Key dates')).toHaveAttribute('open');
      await expect(page.locator('#retirement-timeline')).toBeInViewport();
    });
  });
}
