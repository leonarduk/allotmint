import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { HoldingsFilterControls } from '../../../src/components/HoldingsFilterControls';

describe('HoldingsFilterControls Min Gain input', () => {
  it('has an accessible name', () => {
    render(
      <HoldingsFilterControls
        {...({ sparkRange: 30, onSparkRangeChange: vi.fn(), viewPresets: [], viewPreset: '', onViewPresetChange: vi.fn(), minimumGain: '', onMinimumGainChange: vi.fn() } as never)}
      />
    );
    expect(screen.getByRole('spinbutton', { name: /min gain/i })).toBeTruthy();
  });
});
