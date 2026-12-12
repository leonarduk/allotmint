import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RetirementReadinessReport } from '@/api';
import i18n from '@/i18n';

const mockLatest = vi.hoisted(() => vi.fn());
const mockHistory = vi.hoisted(() => vi.fn());
const mockRun = vi.hoisted(() => vi.fn());
const mockSettings = vi.hoisted(() => vi.fn());

vi.mock('@/api', async () => {
  const actual = await vi.importActual<typeof import('@/api')>('@/api');
  return {
    ...actual,
    getRetirementReadinessLatest: mockLatest,
    getRetirementReadinessHistory: mockHistory,
    runRetirementReadiness: mockRun,
    getPensionSettings: mockSettings,
  };
});

import RetirementReadinessCard from '@/components/RetirementReadinessCard';

// Synthetic figures only.
const report: RetirementReadinessReport = {
  owner: 'alex',
  run_date: '2030-04-15',
  headline: { survival_pct: 95, income_gbp: 9100.55 },
  inputs: { pot_gbp: 110000, retirement_age: 60, death_age: 90 },
  results: {
    projection: {
      projected_pot_nominal_gbp: 250000,
      start_pot_real_gbp: 200000,
      years_to_retirement: 6,
    },
    simulation: {
      horizon_years: 30,
      windows: { count: 4 },
      sustainable_income: [
        { survival_pct: 95, income_gbp: 9100.55 },
        { survival_pct: 100, income_gbp: 8700.25 },
      ],
      worst: {
        start_year: 1992,
        end_year: 2021,
        sustainable_income_gbp: 8700.25,
      },
      median: {
        start_year: 1993,
        end_year: 2022,
        sustainable_income_gbp: 9400,
      },
      best: { start_year: 1994, end_year: 2023, sustainable_income_gbp: 9900 },
      floor: null,
    },
    mapping: { proxy_share_pct: 60 },
    data_notes: [
      'No gold_gbp data for 1871-1927; windows touching those years are excluded.',
      "The saved plan includes a partner; this test covers only alex's own pot and income.",
    ],
  },
  attribution: {
    previous_run_date: '2030-01-15',
    change_gbp: 400.3,
    parts_gbp: {
      contributions: 400.3,
      markets: 0,
      assumptions: 0,
      data_revision: 0,
    },
  },
  assumption_changes: [{ label: 'retirement age' }],
  market: { flags: ['UK CPI inflation was 4% in 2029.'] },
  caveats: [
    'Past sequences of returns are not a forecast.',
    'Information only, not advice.',
  ],
  narrative: { text: 'Template text', source: 'template', note: null },
};

const trend = [
  {
    run_date: '2030-01-15',
    survival_pct: 95,
    sustainable_income_gbp: 8700.25,
    pot_gbp: 100000,
  },
  {
    run_date: '2030-04-15',
    survival_pct: 95,
    sustainable_income_gbp: 9100.55,
    pot_gbp: 110000,
  },
];

describe('RetirementReadinessCard', () => {
  beforeEach(() => {
    mockLatest.mockReset();
    mockHistory.mockReset();
    mockRun.mockReset();
    mockSettings.mockReset();
    mockSettings.mockResolvedValue(null);
  });

  it('renders the stored figures, trend, attribution, flags and caveats', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    render(<RetirementReadinessCard owner="alex" />);

    expect(await screen.findByText('95%')).toBeInTheDocument();
    expect(mockLatest).toHaveBeenCalledWith('alex');
    expect(
      screen.queryByTestId('retirement-readiness-empty-explain')
    ).not.toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByText(/1992–2021/)).toBeInTheDocument();
    expect(
      screen.getByTestId('retirement-readiness-trend')
    ).toBeInTheDocument();
    expect(screen.getByText(/^Across \d+ test runs from/)).toBeInTheDocument();
    expect(screen.getByText('View as table')).toBeInTheDocument();
    expect(
      screen.getByTestId('retirement-readiness-attribution')
    ).toHaveTextContent('2030-01-15');
    expect(
      screen.getByText('UK CPI inflation was 4% in 2029.')
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Changed since the last run: retirement age/)
    ).toBeInTheDocument();
    expect(
      screen.getByText('Information only, not advice.')
    ).toBeInTheDocument();
    expect(screen.getByText(/No gold_gbp data/)).toBeInTheDocument();
    // The template narrative duplicates the figures above, so it is not shown.
    expect(
      screen.queryByTestId('retirement-readiness-narrative')
    ).not.toBeInTheDocument();
  });

  it('folds the data notes away and names the holder (#12186)', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    render(<RetirementReadinessCard owner="alex" ownerName="Alex Example" />);
    const notes = await screen.findByText(/No gold_gbp data/);
    expect(notes.closest('details')!.open).toBe(false);
    expect(notes.closest('details')).toHaveTextContent('Data notes');
    expect(
      screen.getByText(/covers only Alex Example's own pot/)
    ).toBeInTheDocument();
  });

  it('lists the inputs the run used and the window years replayed (#11566)', async () => {
    mockLatest.mockResolvedValue({
      ...report,
      inputs: {
        pot_gbp: 110000,
        retirement_age: 62,
        death_age: 90,
        state_pension_age: 68,
        state_pension_annual: 7000,
        contribution_annual: 6000,
        investment_growth_pct: 7,
        fee_pct: null,
        db_pensions: [
          { name: 'Example scheme', annual_income_gbp: 2500, from_age: 60 },
        ],
        sources: {
          retirement_age: 'saved',
          death_age: 'default',
          contribution_annual: 'schedule',
          state_pension_annual: 'previous_run',
          db_pensions: 'saved',
        },
      },
      results: {
        ...report.results,
        simulation: {
          ...report.results.simulation,
          windows: { count: 3, start_years: [1928, 1929, 1990] },
        },
      },
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    render(<RetirementReadinessCard owner="alex" />);

    const row = async (key: string) =>
      screen.findByTestId(`retirement-readiness-input-${key}`);
    expect(await row('retirementAge')).toHaveTextContent(
      '62saved on this page'
    );
    expect(await row('deathAge')).toHaveTextContent('90default');
    expect(await row('contributions')).toHaveTextContent(
      '£6,000.00 a yearfrom the contribution schedule'
    );
    expect(await row('statePension')).toHaveTextContent(
      '£7,000.00 a year from age 68from an earlier run'
    );
    // A pension payable before retirement counts from retirement.
    expect(await row('definedBenefit')).toHaveTextContent(
      'Example scheme: £2,500.00 a year from age 62'
    );
    expect(await row('growth')).toHaveTextContent('7% a year');
    expect(await row('fees')).toHaveTextContent('Not modelled');
    expect(
      screen.getByText(/30-year window .* starting 1928 to 1990/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/1871 to/)).not.toBeInTheDocument();
  });

  it('does not call a changed saved input "saved on this page" and lists it as changed (#11887)', async () => {
    mockLatest.mockResolvedValue({
      ...report,
      inputs: {
        pot_gbp: 110000,
        retirement_age: 56,
        death_age: 86,
        sources: { retirement_age: 'saved', death_age: 'saved' },
      },
      assumption_changes: [],
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({ retirement_age: 57, death_age: 90 });
    render(<RetirementReadinessCard owner="alex" />);

    const age = await screen.findByTestId(
      'retirement-readiness-input-retirementAge'
    );
    expect(age).toHaveTextContent('56');
    expect(age).not.toHaveTextContent('saved on this page');
    expect(age).toHaveTextContent('used in this run');
    expect(
      screen.getByTestId('retirement-readiness-input-deathAge')
    ).not.toHaveTextContent('saved on this page');
    expect(
      screen.getByText('Changed since the last run: retirement age')
    ).toBeInTheDocument();
    expect(
      screen.getByText('Changed since the last run: plan until age')
    ).toBeInTheDocument();
  });

  it('does not duplicate a change the run already named, and keeps the saved label when the page matches (#11887)', async () => {
    mockLatest.mockResolvedValue({
      ...report,
      inputs: {
        pot_gbp: 110000,
        retirement_age: 56,
        death_age: 90,
        state_pension_annual: 7000,
        sources: {
          retirement_age: 'saved',
          death_age: 'saved',
          state_pension_annual: 'saved',
        },
      },
      assumption_changes: [
        { label: 'retirement age', input: 'retirement_age' },
      ],
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({
      retirement_age: 57,
      death_age: 90,
      state_pension_annual: 9000,
    });
    render(<RetirementReadinessCard owner="alex" />);

    expect(
      await screen.findAllByText('Changed since the last run: retirement age')
    ).toHaveLength(1);
    expect(
      screen.getByText('Changed since the last run: State Pension')
    ).toBeInTheDocument();
    expect(
      screen.getByTestId('retirement-readiness-input-statePension')
    ).toHaveTextContent('used in this run');
    expect(
      screen.getByTestId('retirement-readiness-input-deathAge')
    ).toHaveTextContent('saved on this page');
  });

  it.each([
    [
      5,
      'dealing and account charges only; fund charges unknown for all pension holdings',
    ],
    [
      2,
      'from recorded costs; fund charges unknown for 2 of 5 pension holdings',
    ],
    [0, 'from recorded costs'],
  ])(
    'says on the fee row when %i of 5 holdings have no fund charge (#12012)',
    async (unknownCount, wording) => {
      mockLatest.mockResolvedValue({
        ...report,
        inputs: {
          ...report.inputs,
          fee_pct: 0.3,
          sources: { fee_pct: 'all_in_cost' },
          fee_coverage: { holding_count: 5, unknown_count: unknownCount },
        },
      });
      mockHistory.mockResolvedValue({ owner: 'alex', trend });
      render(<RetirementReadinessCard owner="alex" />);

      const row = await screen.findByTestId('retirement-readiness-input-fees');
      expect(within(row).getByText(wording)).toBeInTheDocument();
    }
  );

  it('copes with a report stored before inputs had sources', async () => {
    mockLatest.mockResolvedValue({
      ...report,
      inputs: {
        pot_gbp: 110000,
        retirement_age: 60,
        death_age: 90,
        state_pension_annual: 0,
      },
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    render(<RetirementReadinessCard owner="alex" />);
    expect(
      await screen.findByTestId('retirement-readiness-input-statePension')
    ).toHaveTextContent('Not included');
    expect(
      screen.getByTestId('retirement-readiness-input-definedBenefit')
    ).toHaveTextContent('None included');
    expect(screen.queryByText(/saved on this page/)).not.toBeInTheDocument();
  });

  it('states the scope and out-of-date state with the headline figure (#11958)', async () => {
    mockLatest.mockResolvedValue({
      ...report,
      inputs: {
        pot_gbp: 110000,
        retirement_age: 60,
        death_age: 90,
        state_pension_annual: 7000,
      },
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({ retirement_age: 62 });
    render(<RetirementReadinessCard owner="alex" />);

    const headline = await screen.findByTestId('retirement-readiness-headline');
    await waitFor(() =>
      expect(headline).toHaveTextContent(
        "Out of date: not run on the page's current inputs"
      )
    );
    expect(headline).toHaveTextContent('£8,700.25 a year');
    expect(headline).toHaveTextContent(
      'This figure counts only: your pension pot and State Pension. It is before tax.'
    );
  });

  it("scopes the headline from the run's inputs, not the page's (#11958)", async () => {
    mockLatest.mockResolvedValue({
      ...report,
      inputs: {
        pot_gbp: 110000,
        retirement_age: 60,
        death_age: 90,
        state_pension_annual: 7000,
        db_pensions: [
          { name: 'Example scheme', annual_income_gbp: 2500, from_age: 60 },
        ],
      },
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({ state_pension_annual: 0 });
    render(<RetirementReadinessCard owner="alex" />);

    const headline = await screen.findByTestId('retirement-readiness-headline');
    await waitFor(() => expect(headline).toHaveTextContent('Out of date'));
    expect(headline).toHaveTextContent(
      'This figure counts only: your pension pot, State Pension, and defined benefit pensions. It is before tax.'
    );
  });

  it('does not mark a current headline figure as out of date (#11958)', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({ retirement_age: 60, death_age: 90 });
    render(<RetirementReadinessCard owner="alex" />);

    const headline = await screen.findByTestId('retirement-readiness-headline');
    expect(headline).toHaveTextContent(
      'This figure counts only: your pension pot. It is before tax.'
    );
    expect(headline).not.toHaveTextContent('Out of date');
  });

  it('links the adviser caveat to the matching official services (#12133)', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    render(<RetirementReadinessCard owner="alex" />);

    expect(
      await screen.findByRole('link', { name: /FCA register/ })
    ).toHaveAttribute('href', '#official-fcaRegister');
    expect(
      screen.getByRole('link', { name: /Pension Wise/ })
    ).toHaveAttribute('href', '#official-pensionWise');
  });

  it('shows a model narrative when there is one', async () => {
    mockLatest.mockResolvedValue({
      ...report,
      narrative: { text: 'Model summary', source: 'llm', note: null },
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    render(<RetirementReadinessCard owner="alex" />);
    expect(
      await screen.findByTestId('retirement-readiness-narrative')
    ).toHaveTextContent('Model summary');
  });

  it('offers a run when no report is stored, then shows the result', async () => {
    mockLatest.mockRejectedValueOnce(
      Object.assign(new Error('not found'), { status: 404 })
    );
    mockHistory.mockResolvedValueOnce({ owner: 'alex', trend: [] });
    render(<RetirementReadinessCard owner="alex" />);
    expect(
      await screen.findByText(/No readiness report yet/)
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The empty state says what running does and that it saves a report (#11931).
    expect(
      screen.getByTestId('retirement-readiness-empty-explain')
    ).toHaveTextContent(
      "Running replays your projected pot through past market periods in today's money and saves the result as this card's report. It does not change your plan or settings."
    );

    mockRun.mockResolvedValue(report);
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend: trend.slice(1) });
    await userEvent.click(screen.getByRole('button', { name: 'Run now' }));
    await waitFor(() => expect(mockRun).toHaveBeenCalledWith('alex'));
    expect(await screen.findByText('95%')).toBeInTheDocument();
    // A single run has no trend line yet.
    expect(
      screen.queryByTestId('retirement-readiness-trend')
    ).not.toBeInTheDocument();
  });

  it('surfaces a failed run', async () => {
    mockLatest.mockRejectedValue(
      Object.assign(new Error('not found'), { status: 404 })
    );
    mockHistory.mockResolvedValue({ owner: 'alex', trend: [] });
    mockRun.mockRejectedValue(new Error('no investment plan saved for alex'));
    render(<RetirementReadinessCard owner="alex" />);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Run now' })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'no investment plan'
    );
  });

  it('renders its copy in the active language (#10835)', async () => {
    mockLatest.mockRejectedValueOnce(
      Object.assign(new Error('not found'), { status: 404 })
    );
    await i18n.changeLanguage('de');
    try {
      render(<RetirementReadinessCard owner="alex" />);
      expect(
        await screen.findByText(/Noch kein Bereitschaftsbericht/)
      ).toBeInTheDocument();
      expect(
        screen.getByText(/durch historische Renditefolgen durchgespielt/)
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('keeps the English out-of-date message wording (#11998)', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({ retirement_age: 57, death_age: 95 });
    render(<RetirementReadinessCard owner="alex" />);
    expect(
      await screen.findByTestId('retirement-readiness-stale')
    ).toHaveTextContent(
      'This run is out of date. The page now has retirement age 57 (run used 60), plan until age 95 (run used 90). Run now to test the current values.'
    );
  });

  it('formats a changed State Pension as money in the out-of-date message (#11998)', async () => {
    mockLatest.mockResolvedValue({
      ...report,
      inputs: { ...report.inputs, state_pension_annual: 11000 },
    });
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({ state_pension_annual: 12000 });
    render(<RetirementReadinessCard owner="alex" />);
    expect(
      await screen.findByTestId('retirement-readiness-stale')
    ).toHaveTextContent('State Pension £12,000.00 (run used £11,000.00)');
  });

  it('translates each changed input in the out-of-date message (#11998)', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    mockSettings.mockResolvedValue({ retirement_age: 57, death_age: 95 });
    await i18n.changeLanguage('de');
    try {
      render(<RetirementReadinessCard owner="alex" />);
      const stale = await screen.findByTestId('retirement-readiness-stale');
      expect(stale).toHaveTextContent(
        'Rentenalter 57 (im Lauf verwendet: 60), Planung bis Alter 95 (im Lauf verwendet: 90)'
      );
      expect(stale).not.toHaveTextContent('run used');
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('translates the items in the scope sentence (#11885)', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    await i18n.changeLanguage('de');
    try {
      render(<RetirementReadinessCard owner="alex" />);
      const scope = await screen.findByTestId('retirement-readiness-scope');
      expect(scope).toHaveTextContent('Folgendes: Ihr Rententopf.');
      expect(scope).toHaveTextContent(
        'leistungsorientierte Renten, Staatsrente, Ersparnisse und ISAs, Einmalzahlungen, Ihr Partner und Steuern'
      );
      expect(scope).not.toHaveTextContent(
        /your|State Pension|defined benefit|savings|lump sums|\btax\b|\band\b/
      );
    } finally {
      await i18n.changeLanguage('en');
    }
  });

  it('keeps the English scope sentence unchanged (#11885)', async () => {
    mockLatest.mockResolvedValue(report);
    mockHistory.mockResolvedValue({ owner: 'alex', trend });
    render(<RetirementReadinessCard owner="alex" />);
    expect(
      await screen.findByTestId('retirement-readiness-scope')
    ).toHaveTextContent(
      'This test counts your pension pot. It leaves out defined benefit pensions, State Pension, savings and ISAs, lump sums, your partner and tax, so it is not comparable with the forecast above.'
    );
  });
});
