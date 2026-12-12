import '@/setupTests';
import {
  render,
  screen,
  fireEvent,
  cleanup,
  waitFor,
  act,
} from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { MemoryRouter } from 'react-router-dom';
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import en from '@/locales/en/translation.json';
import { NARROW_QUERY } from '@/hooks/useFormSections';

const mockGetPensionForecast = vi.hoisted(() => vi.fn());
const mockGetPensionSettings = vi.hoisted(() => vi.fn());

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return {
    ...actual,
    getOwners: vi.fn(async () => [
      { owner: 'alex', full_name: 'Alex Example', accounts: [] },
      { owner: 'sam', full_name: 'Sam Example', accounts: [] },
    ]),
    getPensionForecast: mockGetPensionForecast,
    getPortfolio: vi.fn(async (owner: string) => ({
      owner,
      as_of: '',
      trades_this_month: 0,
      trades_remaining: 0,
      total_value_estimate_gbp: 0,
      accounts: [],
    })),
    getPensionProfile: vi.fn(async () => {
      throw Object.assign(new Error('missing or invalid dob'), { status: 400 });
    }),
    getPensionSettings: mockGetPensionSettings,
    putPensionSettings: vi.fn(async () => ({})),
    getAllowances: vi.fn(async () => ({ planned_pension: null })),
  };
});

const route = {
  mode: 'owner',
  setMode: vi.fn(),
  selectedOwner: 'alex',
  setSelectedOwner: vi.fn(),
  selectedGroup: '',
  setSelectedGroup: vi.fn(),
};
vi.mock('@/RouteContext', () => ({ useRoute: () => route }));

const realMatchMedia = window.matchMedia;

function setScreen(narrow: boolean) {
  window.matchMedia = ((query: string) => ({
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    matches: narrow && query === NARROW_QUERY,
  })) as typeof window.matchMedia;
}

const ALEX = {
  partner: 'sam',
  retirement_age: 61,
  monthly_savings: 400,
  employer_contribution_monthly: 100,
  monthly_spending: 2500,
  current_salary_annual: 50000,
};

async function renderPage(alex: object = ALEX, sam: object = {}) {
  mockGetPensionSettings.mockImplementation(async (owner: string) =>
    owner === 'alex' ? alex : sam
  );
  return mountPage();
}

/** Draws the page with whatever the mocks now answer. */
async function mountPage() {
  const i18n = createInstance();
  await i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  const { default: PensionForecast } = await import('@/pages/PensionForecast');
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryRouter>
        <PensionForecast />
      </MemoryRouter>
    </I18nextProvider>
  );
}

const section = (title: string) =>
  screen.getByText(title, { selector: 'summary span' }).closest('details')!;
const summary = (title: string) => section(title).querySelector('summary')!;

const TITLES = [
  'You',
  'Pensions and lump sums',
  'Partner: Sam Example',
  'How you take your pension',
  'Household budget',
];

describe('PensionForecast sections', () => {
  beforeEach(() => {
    setScreen(true);
    mockGetPensionForecast.mockReset().mockReturnValue(new Promise(() => {}));
  });

  afterEach(() => {
    cleanup();
    window.matchMedia = realMatchMedia;
  });

  it('starts with every section closed on a narrow screen', async () => {
    await renderPage();
    await screen.findByText('Partner: Sam Example');

    for (const title of TITLES) expect(section(title).open).toBe(false);
    expect(screen.getByLabelText(/^retirement age$/i)).not.toBeVisible();
  });

  it('summarises what each section holds', async () => {
    await renderPage();
    await screen.findByText('Partner: Sam Example');

    await waitFor(() =>
      expect(summary('You')).toHaveTextContent(
        'Retiring at 61 · £500 a month into pension · £2,500 a month spending in retirement'
      )
    );
    expect(summary('Pensions and lump sums')).toHaveTextContent(
      'Salary £50,000'
    );
    expect(summary('Household budget')).toHaveTextContent(
      'Nothing entered yet'
    );
    expect(summary('How you take your pension')).toHaveTextContent(
      '25% of each withdrawal is tax-free'
    );
  });

  it('opens one section at a time', async () => {
    await renderPage();
    await screen.findByText('Partner: Sam Example');

    fireEvent.click(summary('You'));
    expect(section('You').open).toBe(true);
    expect(screen.getByLabelText(/^retirement age$/i)).toBeVisible();

    fireEvent.click(summary('Household budget'));
    expect(section('Household budget').open).toBe(true);
    expect(section('You').open).toBe(false);

    fireEvent.click(summary('Household budget'));
    expect(section('Household budget').open).toBe(false);
  });

  it('opens the section holding the first invalid field', async () => {
    await renderPage({ ...ALEX, death_age: 200 });
    await screen.findByText('Partner: Sam Example');
    await screen.findByDisplayValue('200');

    act(() => {
      document.querySelector('form')!.checkValidity();
    });

    expect(section('You').open).toBe(true);
  });

  it('opens the pensions section when a salary is needed', async () => {
    await renderPage({ savings_basis: 'percent', savings_percent: 5 });

    await waitFor(() =>
      expect(section('Pensions and lump sums').open).toBe(true)
    );
    expect(summary('You')).toHaveTextContent('Salary needed');
  });

  it('leaves the section closed once the user closes it', async () => {
    await renderPage({ savings_basis: 'percent', savings_percent: 5 });
    await waitFor(() =>
      expect(section('Pensions and lump sums').open).toBe(true)
    );

    fireEvent.click(summary('Pensions and lump sums'));

    expect(section('Pensions and lump sums').open).toBe(false);
  });

  it("opens the partner's section when their age is rejected", async () => {
    mockGetPensionForecast.mockImplementation(
      async (request: { owner: string }) => {
        if (request.owner !== 'sam') return new Promise(() => {});
        throw Object.assign(new Error('death_age must exceed retirement_age'), {
          status: 400,
        });
      }
    );
    await renderPage();

    await waitFor(() =>
      expect(section('Partner: Sam Example').open).toBe(true)
    );
  });

  it('leaves the form open, with no headers, on a wide screen with no saved plan', async () => {
    setScreen(false);
    await renderPage({});

    const age = await screen.findByLabelText(/^retirement age$/i);
    expect(age).toBeVisible();
    expect(screen.queryByText('Pensions and lump sums')).toBeNull();
  });

  it('folds the form on a wide screen once a plan is saved (#12186)', async () => {
    setScreen(false);
    await renderPage();

    await waitFor(() => expect(section('You').open).toBe(false));
    expect(screen.getByLabelText(/^retirement age$/i)).not.toBeVisible();
  });

  it('folds the form once a retry reads the saved plan (#12186)', async () => {
    setScreen(false);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await renderPage();
    cleanup();
    mockGetPensionSettings.mockReset().mockRejectedValueOnce(new Error('down'));
    mockGetPensionSettings.mockResolvedValue(ALEX);
    await mountPage();

    fireEvent.click(
      await screen.findByRole('button', { name: /try again|retry/i })
    );

    await waitFor(() => expect(section('You').open).toBe(false));
  });

  describe('result sections (#12186)', () => {
    const RESULTS = [
      "What you'd live on",
      'What could go wrong',
      'Key dates',
      'Check the numbers',
    ];

    beforeEach(() => {
      setScreen(false);
      mockGetPensionForecast.mockResolvedValue({
        forecast: [{ age: 70, income: 10000 }],
        projected_pot_gbp: 300000,
        pension_pot_gbp: 100000,
        current_age: 50,
        retirement_age: 61,
        dob: '1976-03-01',
        earliest_retirement_age: null,
      });
    });

    afterEach(() => {
      window.history.replaceState(null, '', '/');
    });

    /** The forecast behind the sections can take a while on a slow machine. */
    const resultsShown = () =>
      screen.findByText(
        'Key dates',
        { selector: 'summary span' },
        { timeout: 10000 }
      );

    it('are all closed on arrival', async () => {
      await renderPage();
      await resultsShown();

      for (const title of RESULTS) expect(section(title).open).toBe(false);
    });

    it.each([
      ['retirement-readiness-heading', 'Check the numbers'],
      ['retirement-timeline', 'Key dates'],
    ])('opens for a link that arrives at #%s', async (id, title) => {
      window.history.replaceState(null, '', `/#${id}`);
      await renderPage();
      await resultsShown();

      await waitFor(() => expect(section(title).open).toBe(true));
      expect(section("What you'd live on").open).toBe(false);
    });

    it('opens for a link clicked on the page', async () => {
      await renderPage();
      await resultsShown();

      fireEvent.click(screen.getByRole('link', { name: 'See key dates' }));

      expect(section('Key dates').open).toBe(true);
    });
  });
});
