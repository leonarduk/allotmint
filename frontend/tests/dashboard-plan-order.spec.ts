import { expect, test, type Page, type Route } from '@playwright/test';
import { applyAuth, setupCoreMocks } from './support/smokeFixtures';

/**
 * #12190: on a phone, in the simple view, plan status is the first card and
 * stays where it was painted while the later cards arrive.
 */

const authToken =
  process.env.SMOKE_AUTH_TOKEN ?? process.env.TEST_ID_TOKEN ?? null;

const json = (body: unknown) => (route: Route) =>
  route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });

const preparePage = async (page: Page, released: Promise<void>) => {
  await applyAuth(page, authToken);
  await page.addInitScript(() => {
    window.localStorage.setItem('allotmint.menuView', 'simple');
  });
  // Registered first, so every route below takes precedence over it: nothing
  // here may depend on a running backend.
  await page.route('**/*', (route) =>
    route.request().resourceType() === 'fetch'
      ? route.fulfill({
          status: 404,
          contentType: 'application/json',
          body: '{}',
        })
      : route.continue()
  );
  await setupCoreMocks(page);
  // An invented saver, so the card has a verdict to show.
  await page.route(
    '**/pension/settings?*',
    json({ retirement_age: 60, death_age: 90, current_salary_annual: 40000 })
  );
  await page.route(
    '**/pension/forecast?*',
    json({
      dob: '1976-06-15',
      current_age: 50,
      retirement_age: 60,
      state_pension_age: 67,
      projected_pot_gbp: 100000,
      pension_pot_gbp: 80000,
      earliest_retirement_age: null,
      retirement_income_breakdown: { defined_contribution_annual: 4000 },
      forecast: Array.from({ length: 40 }, (_, i) => ({
        age: 50 + i,
        income: 50 + i >= 67 ? 10000 : 0,
      })),
    })
  );
  await page.route('**/portfolio/demo-owner*', json({ accounts: [] }));
  // The cards that load after plan status: held until it has been measured.
  await page.route('**/portfolio-group/all*', async (route) => {
    await released;
    await json({
      slug: 'all',
      name: 'All portfolios',
      as_of: '2026-01-02',
      total_value_estimate_gbp: 0,
      members: ['demo-owner'],
      accounts: [],
    })(route);
  });
  await page.route('**/compliance/demo-owner*', async (route) => {
    await released;
    await json({ owner: 'demo-owner', warnings: ['Example warning'] })(route);
  });
};

test.use({ viewport: { width: 375, height: 812 } });

test('plan status is first on a phone and does not move', async ({ page }) => {
  let release = () => {};
  await preparePage(
    page,
    new Promise<void>((resolve) => {
      release = resolve;
    })
  );
  await page.goto('/');

  const heading = page.getByTestId('plan-status').getByRole('heading');
  await expect(heading).toBeInViewport();
  const painted = await heading.boundingBox();
  // The verdict's first sentence shares that first screen.
  await expect(page.getByTestId('plan-status-verdict')).toBeInViewport();

  release();
  const warnings = page.getByRole('region', { name: /compliance/i });
  await expect(warnings).toBeAttached();
  await expect(page.locator('h1')).toContainText(/\S/);

  await expect(heading).toBeInViewport();
  expect((await heading.boundingBox())?.y).toBe(painted?.y);
  expect((await warnings.boundingBox())?.y).toBeGreaterThan(painted?.y ?? 0);
  // A plan is saved, so the new-user card is not shown.
  await expect(page.getByText('New to AllotMint?')).toHaveCount(0);
});
