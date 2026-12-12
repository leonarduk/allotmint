import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockUseIsAdmin = vi.fn();
vi.mock('@/hooks/useIsAdmin', () => ({ useIsAdmin: () => mockUseIsAdmin() }));

import DisabledFeature from '@/components/DisabledFeature';

function renderIt() {
  return render(
    <MemoryRouter>
      <DisabledFeature />
    </MemoryRouter>,
  );
}

describe('DisabledFeature', () => {
  beforeEach(() => mockUseIsAdmin.mockReset());

  it('offers the Pages and features link to admins', () => {
    mockUseIsAdmin.mockReturnValue(true);
    renderIt();
    expect(screen.getByRole('button', { name: 'Open Pages and features' })).toBeInTheDocument();
  });

  it('hides the Pages and features link from non-admins', () => {
    mockUseIsAdmin.mockReturnValue(false);
    renderIt();
    expect(screen.getByRole('button', { name: 'Return home' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open Pages and features' })).toBeNull();
  });
});
