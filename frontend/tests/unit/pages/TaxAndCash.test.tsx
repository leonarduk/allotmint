import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import TaxAndCash from '@/pages/TaxAndCash';
import { configContext, type ConfigContextValue } from '@/ConfigContext';

vi.mock('@/pages/TaxTools', () => ({
  default: ({ section }: { section: string }) => <div>tax: {section}</div>,
}));
vi.mock('@/pages/CashDrag', () => ({ default: () => <div>cash drag</div> }));
vi.mock('@/RouteContext', () => ({
  useRoute: () => ({ selectedOwner: 'alice' }),
}));

function renderAt(path: string, tabs: Record<string, boolean> = {}) {
  const config = {
    tabs: { taxtools: true, cashdrag: true, ...tabs },
    disabledTabs: [],
  } as unknown as ConfigContextValue;
  render(
    <configContext.Provider value={config}>
      <MemoryRouter initialEntries={[path]}>
        <TaxAndCash />
      </MemoryRouter>
    </configContext.Provider>
  );
}

const tabName = (id: string) => i18n.t(`taxAndCash.tabs.${id}`);

describe('Tax & Cash page (#12035)', () => {
  it.each([
    ['/tax-tools', 'tax: allowances', 'allowances'],
    ['/tax-tools?tab=harvest', 'tax: harvest', 'harvest'],
    ['/cash-drag?owner=alice', 'cash drag', 'cashDrag'],
  ])('opens %s on its tab', async (path, content, id) => {
    renderAt(path);
    expect(await screen.findByText(content)).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: i18n.t('app.modes.taxAndCash'),
      })
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: tabName(id) })).toHaveAttribute(
      'aria-current',
      'page'
    );
  });

  it('carries the owner between all three tabs', () => {
    renderAt('/tax-tools');
    for (const [id, href] of [
      ['allowances', '/tax-tools?owner=alice'],
      ['harvest', '/tax-tools?tab=harvest&owner=alice'],
      ['cashDrag', '/cash-drag?owner=alice'],
    ]) {
      expect(screen.getByRole('link', { name: tabName(id) })).toHaveAttribute(
        'href',
        href
      );
    }
  });

  it.each(['/tax-tools', '/tax-tools?tab=harvest', '/cash-drag'])(
    'warns on %s once the tax rules year is over (#12099)',
    (path) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2027, 3, 6));
      try {
        renderAt(path);
        expect(screen.getByTestId('tax-rules-warning')).toHaveTextContent(
          '2027/28'
        );
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('hides the Cash Drag tab when that page is off', () => {
    renderAt('/tax-tools', { cashdrag: false });
    expect(
      screen.queryByRole('link', { name: tabName('cashDrag') })
    ).toBeNull();
  });

  it('is just Cash Drag when Tax Tools is off', async () => {
    renderAt('/cash-drag', { taxtools: false });
    expect(await screen.findByText('cash drag')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', {
        level: 1,
        name: i18n.t('app.modes.cashdrag'),
      })
    ).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).toBeNull();
  });
});
