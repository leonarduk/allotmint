import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Strategy, StrategyList } from '@/types';

vi.mock('@/api', () => ({
  applyStrategy: vi.fn(),
  createStrategy: vi.fn(),
  deleteStrategy: vi.fn(),
  duplicateStrategy: vi.fn(),
  updateStrategy: vi.fn(),
}));

import StrategyLibrary from '@/components/StrategyLibrary';

function strategy(shared_by?: string): Strategy {
  return {
    id: 's1',
    name: 'Test Mix',
    description: '',
    source: '',
    uk_mapping: '',
    targets: { equity: 60, bonds: 40 },
    builtin: false,
    shared_by,
  };
}

function renderLibrary(s: Strategy, owner: string) {
  const data: StrategyList = {
    strategies: [s],
    active: {
      id: s.id,
      name: s.name,
      builtin: false,
      exists: true,
      applied_targets: s.targets,
      applied_at: null,
      drifted: false,
    } as StrategyList['active'],
  };
  render(
    <StrategyLibrary
      owner={owner}
      data={data}
      current={{}}
      hasTargets
      onChanged={async () => {}}
    />
  );
}

const NOTE =
  /come from this shared strategy|strategyLibrary\.row\.sharedActiveNote/;

describe('StrategyLibrary shared active note', () => {
  it('explains targets when the active strategy was created by another owner', () => {
    renderLibrary(strategy('alice'), 'bob');
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('shows no note for the viewed owner’s own active strategy', () => {
    renderLibrary(strategy(undefined), 'bob');
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });

  it('shows no note when the creator is the viewed owner', () => {
    renderLibrary(strategy('bob'), 'bob');
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
  });
});
