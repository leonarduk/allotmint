import { beforeEach, describe, expect, it, vi } from 'vitest';

import { clearFetchCache } from '@/utils/fetchCache';
import { createPortfolioLoader } from '@/utils/portfolioLoader';

const getPortfolio = vi.hoisted(() => vi.fn());

vi.mock('@/api', () => ({ getPortfolio }));

describe('portfolio loader (#12122)', () => {
  beforeEach(() => {
    getPortfolio.mockReset();
    getPortfolio.mockResolvedValue({ accounts: [] });
  });

  it('asks once per owner', async () => {
    const load = createPortfolioLoader();
    await Promise.all([load('alex'), load('alex'), load('sam')]);
    await load('alex');
    expect(getPortfolio.mock.calls).toEqual([['alex'], ['sam']]);
  });

  it('asks again once the fetch cache is cleared', async () => {
    const load = createPortfolioLoader();
    await load('alex');
    clearFetchCache();
    await load('alex');
    expect(getPortfolio).toHaveBeenCalledTimes(2);
  });

  it('does not keep a failed request', async () => {
    const load = createPortfolioLoader();
    getPortfolio.mockRejectedValueOnce(new Error('offline'));
    await expect(load('alex')).rejects.toThrow('offline');
    await expect(load('alex')).resolves.toEqual({ accounts: [] });
  });
});
