import { describe, expect, it } from 'vitest';
import type { TabsConfig } from '@/ConfigContext';
import { getMenuEntries } from '@/pageManifest';
import { buildChatPages } from '@/utils/chatPages';

const label = (mode: string) => `label:${mode}`;

describe('buildChatPages', () => {
  it('offers only enabled menu pages', () => {
    const tabs = { market: true, movers: false } as unknown as TabsConfig;
    const paths = buildChatPages(tabs, [], label).map((page) => page.path);
    expect(paths).toContain('/market');
    expect(paths).not.toContain('/movers');
  });

  it('respects disabledTabs', () => {
    const tabs = { market: true } as unknown as TabsConfig;
    expect(buildChatPages(tabs, ['market'], label)).toEqual([]);
  });

  it('opens the transactions list itself and offers /input separately', () => {
    const tabs = { transactions: true } as unknown as TabsConfig;
    expect(buildChatPages(tabs, [], label)).toEqual([
      expect.objectContaining({
        path: '/transactions',
        label: 'label:transactions',
      }),
      expect.objectContaining({
        path: '/input',
        label: 'Account + holdings input',
      }),
    ]);
  });

  it('sends each page its registry purpose and params', () => {
    const tabs = { performance: true, market: true } as unknown as TabsConfig;
    const pages = buildChatPages(tabs, [], label);
    const performance = pages.find((page) => page.path === '/performance');
    expect(performance?.purpose).toMatch(/\S/);
    expect(performance?.params).toEqual(['owner', 'group']);
    const market = pages.find((page) => page.path === '/market');
    expect(market?.purpose).toMatch(/\S/);
    expect(market).not.toHaveProperty('params');
  });

  it('gives every chat-visible page a purpose', () => {
    const tabs = Object.fromEntries(
      [...getMenuEntries('user'), ...getMenuEntries('support')].map((entry) => [
        entry.mode,
        true,
      ])
    ) as unknown as TabsConfig;
    const pages = buildChatPages(tabs, [], label);
    expect(pages.length).toBeGreaterThan(10);
    const missing = pages
      .filter((page) => !page.purpose?.trim())
      .map((page) => page.path);
    expect(missing).toEqual([]);
  });
});
