import { expect, test, type Page } from '@playwright/test';
import en from '../src/locales/en/translation.json' with { type: 'json' };
import { DEFAULT_CONFIG_BODY, setupCoreMocks } from './support/smokeFixtures';

/**
 * The Support page has no horizontal overflow at 375px in any view (#11625).
 * Opening the build-variables card used to widen the layout to 496px.
 */

const GROUPS = [
  'signin',
  'pages',
  'market',
  'bots',
  'trading',
  'chat',
  'notifications',
  'appearance',
  'advanced',
] as const;

// Long unbroken values are what pushed the layout wide.
const LONG = 'x'.repeat(300);

const json = (body: unknown) => ({
  status: 200,
  contentType: 'application/json',
  body: JSON.stringify(body),
});

async function mockBackend(page: Page) {
  // No backend runs alongside the preview server: refuse anything unmocked.
  await page.route('**://localhost:6468/**', (route) => route.abort());
  await setupCoreMocks(page);
  await page.route('**/config', (route) =>
    route.fulfill(
      json({
        ...DEFAULT_CONFIG_BODY,
        data_root: `/data/${LONG}`,
        cors_origins: [`https://${LONG}.example`],
      })
    )
  );
  await page.route('**/logs', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/plain',
      body: `2026-12-06 10:00:00,000 - backend - ERROR - ${LONG}`,
    })
  );
  await page.route('**/mcp/tools', (route) =>
    route.fulfill(json({ tools: [], mcp_error: null }))
  );
}

async function expectNoOverflow(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      )
  );
  const { scrollWidth, clientWidth, culprits } = await page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    // Elements past the right edge that no scrolling ancestor contains.
    const clipped = (el: Element) => {
      for (let p = el.parentElement; p; p = p.parentElement) {
        if (
          ['auto', 'scroll', 'hidden'].includes(getComputedStyle(p).overflowX)
        )
          return true;
      }
      return false;
    };
    const culprits = Array.from(document.querySelectorAll('body *'))
      .filter((el) => el.getBoundingClientRect().right > width + 0.5)
      .filter((el) => !clipped(el))
      .slice(-5)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const label = el.getAttribute('aria-label') ?? el.textContent ?? '';
        return `${el.tagName.toLowerCase()}[${label.trim().slice(0, 40)}] ${Math.round(r.left)}-${Math.round(r.right)}`;
      });
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: width,
      culprits,
    };
  });
  expect(
    scrollWidth,
    `page is wider than the viewport; widest elements: ${culprits.join('; ')}`
  ).toBeLessThanOrEqual(clientWidth);
}

test.describe('Support page at 375px', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    await mockBackend(page);
  });

  test('status view', async ({ page }) => {
    await page.goto('/support');
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expectNoOverflow(page);
  });

  for (const group of GROUPS) {
    test(`settings group ${group}`, async ({ page }) => {
      await page.goto(`/support?view=settings&group=${group}`);
      await expect(page.getByRole('button', { name: /^Save / })).toBeVisible();
      await expectNoOverflow(page);
    });
  }

  test('diagnostics with logs and build variables open', async ({ page }) => {
    await page.goto('/support?view=diagnostics');
    await expect(page.locator('pre')).toContainText('ERROR');
    await page.getByRole('button', { name: en.support.environment }).click();
    await expect(page.locator('table')).toBeVisible();
    await expectNoOverflow(page);
  });
});
