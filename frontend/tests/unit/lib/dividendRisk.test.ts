import { describe, expect, it } from 'vitest';
import { risksFromPayload, riskTickers } from '@/lib/dividendRisk';
import type { ScreenerRiskReturn } from '@/types';

const payload = (
  rows: { ticker: string; lastDate: string; basis?: string }[]
) =>
  ({
    as_of: '2026-10-30',
    rows: rows.map(({ ticker, lastDate, basis = 'total' }) => ({
      ticker,
      requested: ticker,
      return_basis: basis,
      last_date: lastDate,
      windows: { '1': { gbp: { volatility: 0.2, sharpe: null } } },
    })),
  }) as unknown as ScreenerRiskReturn;

describe('risksFromPayload', () => {
  it('drops a series that ended more than 10 days before the newest', () => {
    const risks = risksFromPayload(
      payload([
        { ticker: 'EDGE.L', lastDate: '2026-10-20' },
        { ticker: 'OLD.L', lastDate: '2026-10-19' },
      ])
    );

    expect([...risks.keys()]).toEqual(['EDGE.L']);
  });

  it('keeps the dividend basis and an unknown Sharpe', () => {
    const risks = risksFromPayload(
      payload([{ ticker: 'A.L', lastDate: '2026-10-30', basis: 'partial' }])
    );

    expect(risks.get('A.L')).toEqual({
      volatilityPct: 20,
      sharpe: null,
      basis: 'partial',
    });
  });
});

describe('riskTickers', () => {
  it('leaves out symbols the engine would reject', () => {
    expect(riskTickers(['B.L', '^FTSE', '.L', 'A.', 'A.L'])).toEqual([
      'A.L',
      'B.L',
    ]);
  });
});
