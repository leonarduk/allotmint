import '@/setupTests';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { ReactElement } from 'react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import { AuthContext } from '@/AuthContext';
import type { PensionForecastSettings } from '@/api';
import { DEFAULT_DEATH_AGE } from '@/utils/pensionDefaults';

const api = vi.hoisted(() => ({
  getOwners: vi.fn(),
  getPensionForecast: vi.fn(),
  getPensionProfile: vi.fn(),
  getPensionSettings: vi.fn(),
  putPensionSettings: vi.fn(),
  putPensionProfile: vi.fn(),
  getPortfolio: vi.fn(),
  getAllowances: vi.fn(),
  getRetirementReadinessLatest: vi.fn(),
}));

vi.mock('@/api', async () => ({
  ...(await vi.importActual<typeof import('@/api')>('@/api')),
  ...api,
}));

vi.mock('@/RouteContext', async () => ({
  RouteContext: (
    await vi.importActual<typeof import('@/contexts/route')>('@/contexts/route')
  ).RouteContext,
  useRoute: () => ({ selectedOwner: 'alex', setSelectedOwner: () => {} }),
}));

const OWNERS = [
  { owner: 'alex', full_name: 'Alex Example', accounts: ['isa', 'sipp'] },
  { owner: 'sam', full_name: 'Sam Example', accounts: [] },
];

/** A date as the page writes it in English. */
const dateText = (year: number, month: number, day: number) =>
  new Date(year, month - 1, day).toLocaleDateString('en', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

/** Everything the setup asks about, recorded. */
const RECORDED: PensionForecastSettings = {
  retirement_age: 60,
  monthly_spending: 2400,
  current_expenses_monthly: 2100,
  state_pension_annual: 11000,
  state_pension_as_of: '2026-03-01',
  career_path: 'balanced',
};

const PROFILE = {
  dob: '1980-05-01',
  current_age: 46,
  state_pension_age: 67,
  pension_access_age: 57,
};

const rejectWith = (status: number, text = 'failed') =>
  Promise.reject(Object.assign(new Error(text), { status }));

let saved: Record<string, PensionForecastSettings>;

function renderSetup(path: string, { readOnly = false } = {}): ReactElement {
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  return (
    <MemoryRouter initialEntries={[path]}>
      <AuthContext.Provider
        value={{
          user: null,
          setUser: () => {},
          logout: null,
          setLogout: () => {},
          demoReadOnly: readOnly,
          setDemoReadOnly: () => {},
        }}
      >
        <I18nextProvider i18n={i18n}>{<PlanSetupPage />}</I18nextProvider>
      </AuthContext.Provider>
    </MemoryRouter>
  );
}

let PlanSetupPage: () => ReactElement;

async function open(path: string, options?: { readOnly?: boolean }) {
  PlanSetupPage = (await import('@/pages/PlanSetup')).default;
  render(renderSetup(path, options));
}

const heading = (name: string) =>
  screen.findByRole('heading', { level: 2, name });

const recorded = () => within(screen.getByTestId('setup-recorded'));

describe('guided plan setup (#12078)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 6));
    saved = { alex: { ...RECORDED }, sam: {} };
    api.getOwners.mockResolvedValue(OWNERS);
    api.getPensionSettings.mockImplementation(async (owner: string) => ({
      ...saved[owner],
    }));
    api.putPensionSettings.mockImplementation(
      async (owner: string, settings: PensionForecastSettings) => {
        saved[owner] = settings;
        return settings;
      }
    );
    api.getPensionProfile.mockImplementation(async (owner: string) =>
      owner === 'alex' ? PROFILE : rejectWith(400, 'missing or invalid dob')
    );
    api.putPensionProfile.mockResolvedValue(PROFILE);
    api.getPensionForecast.mockImplementation(() =>
      rejectWith(400, 'missing or invalid dob')
    );
    api.getPortfolio.mockResolvedValue({ accounts: [] });
    api.getAllowances.mockImplementation(() => rejectWith(404));
    api.getRetirementReadinessLatest.mockImplementation(() => rejectWith(404));
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.useRealTimers();
  });

  it('shows what is already recorded at each step', async () => {
    await open('/pension/setup?owner=alex&step=ages');
    await heading('Date of birth and retirement age');
    await waitFor(() =>
      expect(
        recorded().getByText(`Date of birth: ${dateText(1980, 5, 1)}.`)
      ).toBeTruthy()
    );
    expect(recorded().getByText('Planned retirement age: 60.')).toBeTruthy();
    expect(recorded().getByText('State Pension age: 67.')).toBeTruthy();
    expect(screen.getByLabelText('Date of birth')).toHaveValue('1980-05-01');

    fireEvent.click(screen.getByRole('button', { name: 'Skip this step' }));
    await heading('Household budget');
    await waitFor(() =>
      expect(
        recorded().getByText('Spending now: £2,100.00 a month.')
      ).toBeTruthy()
    );
    expect(
      recorded().getByText('Spending in retirement: £2,400.00 a month.')
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Skip this step' }));
    await heading('Pensions');
    await waitFor(() =>
      expect(
        recorded().getByText(
          `State Pension: £11,000.00 a year, from a forecast dated ${dateText(2026, 3, 1)}.`
        )
      ).toBeTruthy()
    );
    // The page's default contributions are not passed off as recorded.
    expect(
      recorded().getByText(/^No pension contributions are saved, so/)
    ).toBeTruthy();
  });

  it('saves nothing for a skipped step, whatever was typed', async () => {
    await open('/pension/setup?owner=alex&step=ages');
    const dob = await screen.findByLabelText('Date of birth');
    fireEvent.change(dob, { target: { value: '1981-02-03' } });
    fireEvent.change(screen.getByLabelText('Planned retirement age'), {
      target: { value: '62' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Skip this step' }));
    await heading('Household budget');
    expect(api.putPensionProfile).not.toHaveBeenCalled();
    expect(api.putPensionSettings).not.toHaveBeenCalled();
  });

  it('saves a confirmed step into what is saved, and only what changed', async () => {
    await open('/pension/setup?owner=alex&step=ages');
    fireEvent.change(await screen.findByLabelText('Planned retirement age'), {
      target: { value: '62' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await heading('Household budget');
    expect(api.putPensionSettings).toHaveBeenCalledWith('alex', {
      ...RECORDED,
      retirement_age: 62,
    });
    // The date of birth was not changed, so it is not written.
    expect(api.putPensionProfile).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Back' }));
    fireEvent.change(await screen.findByLabelText('Date of birth'), {
      target: { value: '1981-02-03' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await heading('Household budget');
    expect(api.putPensionProfile).toHaveBeenCalledWith('alex', '1981-02-03');
  });

  it('records the State Pension forecast with its date', async () => {
    await open('/pension/setup?owner=alex&step=pensions');
    fireEvent.change(await screen.findByLabelText('State Pension (£/year)'), {
      target: { value: '11500' },
    });
    fireEvent.change(screen.getByLabelText('Date of the forecast'), {
      target: { value: '2026-09-01' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await heading('Partner');
    expect(saved.alex).toMatchObject({
      state_pension_annual: 11500,
      state_pension_as_of: '2026-09-01',
      retirement_age: 60,
    });
  });

  it('keeps the saved State Pension forecast when its fields are left alone', async () => {
    await open('/pension/setup?owner=alex&step=pensions');
    // The fields start from what is saved, not blank.
    expect(await screen.findByLabelText('State Pension (£/year)')).toHaveValue(
      11000
    );
    expect(screen.getByLabelText('Date of the forecast')).toHaveValue(
      '2026-03-01'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await heading('Partner');
    expect(saved.alex).toEqual(RECORDED);
  });

  it('with nobody recorded, says so and offers no steps it cannot complete', async () => {
    api.getOwners.mockResolvedValue([]);
    await open('/pension/setup');
    const box = within(await screen.findByTestId('setup-no-users'));
    expect(box.getByText('No household users are recorded yet.')).toBeTruthy();
    expect(box.getByRole('link', { name: 'Open Accounts' })).toHaveAttribute(
      'href',
      '/accounts'
    );
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says the household users could not load, not that there are none', async () => {
    api.getOwners.mockRejectedValue(new Error('offline'));
    await open('/pension/setup');
    expect((await screen.findByRole('alert')).textContent).toBe(
      'What is recorded could not be loaded: offline'
    );
    expect(screen.queryByTestId('setup-no-users')).toBeNull();
  });

  it('refuses an entry it cannot save, and saves nothing', async () => {
    await open('/pension/setup?owner=alex&step=ages');
    fireEvent.change(await screen.findByLabelText('Planned retirement age'), {
      target: { value: '200' },
    });
    expect(
      screen.getByText(
        `Enter a whole-number age from 46 to ${DEFAULT_DEATH_AGE - 1}.`
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save and continue' })
    ).toBeDisabled();
    expect(api.putPensionSettings).not.toHaveBeenCalled();
  });

  it('clears a saved retirement age when its field is emptied', async () => {
    await open('/pension/setup?owner=alex&step=ages');
    fireEvent.change(await screen.findByLabelText('Planned retirement age'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await heading('Household budget');
    // As sent: a key left undefined is dropped, so the server clears it.
    const sent = JSON.parse(JSON.stringify(saved.alex));
    expect(sent).not.toHaveProperty('retirement_age');
    expect(sent).toMatchObject({ monthly_spending: 2400 });
  });

  it('refuses a State Pension forecast dated in the future', async () => {
    await open('/pension/setup?owner=alex&step=pensions');
    fireEvent.change(await screen.findByLabelText('Date of the forecast'), {
      target: { value: '2026-10-07' },
    });
    expect(
      screen.getByText('The forecast date cannot be in the future.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save and continue' })
    ).toBeDisabled();
    expect(api.putPensionSettings).not.toHaveBeenCalled();
  });

  it('refuses a State Pension forecast date with no amount', async () => {
    await open('/pension/setup?owner=alex&step=pensions');
    fireEvent.change(await screen.findByLabelText('State Pension (£/year)'), {
      target: { value: '' },
    });
    expect(
      screen.getByText(
        'Enter the amount from that forecast, or clear its date.'
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save and continue' })
    ).toBeDisabled();
    // Clearing the date too leaves nothing to date: the step saves again.
    fireEvent.change(screen.getByLabelText('Date of the forecast'), {
      target: { value: '' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await heading('Partner');
    const sent = JSON.parse(JSON.stringify(saved.alex));
    expect(sent).not.toHaveProperty('state_pension_annual');
    expect(sent).not.toHaveProperty('state_pension_as_of');
  });

  it('saves nothing on read-only data, but each step can still be read', async () => {
    await open('/pension/setup?owner=alex&step=ages', { readOnly: true });
    await screen.findByLabelText('Date of birth');
    expect(
      screen.getByText('This data is read-only, so nothing can be saved here.')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Save and continue' })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Skip this step' })
    ).toBeEnabled();
  });

  it('links a partner, and saves the shared budget on both', async () => {
    await open('/pension/setup?owner=alex&step=partner');
    fireEvent.click(await screen.findByLabelText('Sam Example'));
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await screen.findByTestId('setup-finish');
    expect(saved.alex.partner).toBe('sam');

    fireEvent.click(
      screen.getByRole('button', { name: /^4\. Household budget/ })
    );
    await heading('Household budget');
    await waitFor(() =>
      expect(
        recorded().getByText(
          'The budget is shared with Sam Example and saved for both.'
        )
      ).toBeTruthy()
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save and continue' }));
    await heading('Pensions');
    expect(saved.sam.current_expenses_monthly).toBe(2100);
  });

  it('ends on the plan status, marking as missing the same gaps it lists', async () => {
    saved.alex = { retirement_age: 60 };
    api.getPensionProfile.mockImplementation(() =>
      rejectWith(400, 'missing or invalid dob')
    );
    await open('/pension/setup?owner=alex&step=done');
    const finish = await screen.findByTestId('setup-finish');
    const gapList = await within(finish).findByTestId('plan-status-gaps');
    await waitFor(() =>
      expect(gapList.querySelectorAll('[data-gap]').length).toBeGreaterThan(0)
    );
    // The forecast cannot run without a date of birth, and says so.
    expect(within(finish).getByRole('alert')).toBeInTheDocument();

    const summary = within(finish).getByTestId('setup-summary');
    const missingSteps = Array.from(
      summary.querySelectorAll('[data-missing="true"]')
    ).map((item) => item.getAttribute('data-step'));
    expect(missingSteps).toEqual(['ages', 'budget', 'pensions']);
    // Each step marked missing is a step the plan status links to, and the
    // other way round: both come from the same check.
    const linkedSteps = Array.from(gapList.querySelectorAll('a'))
      .map((a) => new URL(a.href, 'http://x').searchParams.get('step'))
      .filter(Boolean);
    expect([...new Set(linkedSteps)]).toEqual(missingSteps);
    // Information only: nothing tells the reader what to do.
    expect(finish.textContent).not.toMatch(/\byou should\b|\bwe recommend\b/i);
  });
});
