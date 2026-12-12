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

// A couple with accounts, the tallest the page gets on arrival.
const PEOPLE = [
  { owner: 'demo-owner', full_name: 'Demo Owner' },
  { owner: 'demo-partner', full_name: 'Demo Partner' },
].map((person) => ({
  ...person,
  accounts: ['ISA', 'SIPP'],
  has_transactions_artifact: false,
}));

const portfolio = (owner: string) => ({
  owner,
  as_of: '2026-01-02',
  trades_this_month: 0,
  trades_remaining: 10,
  total_value_estimate_gbp: 150000,
  accounts: ['ISA', 'SIPP'].map((account_type) => ({
    owner,
    account_type,
    currency: 'GBP',
    value_estimate_gbp: 75000,
    holdings: [],
  })),
});

const settings = {
  partner: 'demo-partner',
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
  await mockPath(page, '/owners', PEOPLE);
  for (const { owner } of PEOPLE) {
    await mockPath(page, `/portfolio/${owner}`, portfolio(owner));
  }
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
  // The household snapshot is part of the height, so wait for its totals.
  await expect(
    page.getByText('Grand total (pensions and savings)')
  ).toBeVisible();
};

const section = (page: Page, title: string) =>
  page
    .locator('details')
    .filter({ has: page.locator('> summary', { hasText: title }) });

// Screen heights as #12186 counted them: 13,400px was 15 screens at 1280px
// wide, and 19,300px was 24 at 375px. The phone allowance is 5.5 screens, not
// 5: CI's font metrics render the page about 4% taller than a local run
// (4,024px in CI against 3,885px here), so a tighter cap fails on the runner
// for text wrapping alone. It is still under a quarter of the old 24 screens.
for (const { width, screen, screens } of [
  { width: 1280, screen: 900, screens: 3 },
  { width: 375, screen: 800, screens: 5.5 },
]) {
  test.describe(`Pension Forecast at ${width}px (#12186)`, () => {
    test.use({ viewport: { width, height: screen } });

    test('arrives with its sections closed and short', async ({ page }) => {
      await openForecast(page);

      for (const title of RESULT_SECTIONS) {
        await expect(section(page, title)).not.toHaveAttribute('open');
      }
      const height = await page.evaluate(
        () => document.documentElement.scrollHeight
      );
      console.log(`${width}px: page height ${height}px`);
      expect(height).toBeLessThanOrEqual(screens * screen);
    });

    for (const [anchor, title] of [
      ['retirement-timeline', 'Key dates'],
      ['retirement-readiness-heading', 'Check the numbers'],
    ]) {
      test(`opens the section a link to #${anchor} names`, async ({ page }) => {
        await openForecast(page, `#${anchor}`);

        await expect(section(page, title)).toHaveAttribute('open');
        await expect(page.locator(`#${anchor}`)).toBeVisible();
      });
    }
  });
}
