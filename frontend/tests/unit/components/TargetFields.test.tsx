import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import TargetFields from '@/components/TargetFields';
import { draftFromTargets, IN_BROAD_EQUITY } from '@/lib/allocationTargets';

describe('TargetFields current column', () => {
  it('says where a folded equity style is counted (#12011)', () => {
    render(
      <TargetFields
        draft={draftFromTargets({ broad_equity: 100 })}
        onChange={() => {}}
        current={{ broad_equity: 100, equity_value: IN_BROAD_EQUITY }}
      />
    );
    const valueRow = screen.getByRole('row', { name: /equity value/i });
    expect(within(valueRow).getByText('in Broad equity')).toBeInTheDocument();
  });
});
