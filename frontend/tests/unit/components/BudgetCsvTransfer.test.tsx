import '@/setupTests';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import BudgetCsvTransfer from '@/components/BudgetCsvTransfer';
import { buildBudgetCsv } from '@/lib/budgetCsv';

const renderTransfer = (
  props: Partial<Parameters<typeof BudgetCsvTransfer>[0]> = {}
) => {
  const update = vi.fn();
  render(
    <BudgetCsvTransfer
      budget={{
        expense_items: [{ label: 'Rent', amount: 1200, frequency: 'monthly' }],
      }}
      name="alex"
      update={update}
      disabled={false}
      {...props}
    />
  );
  return { update };
};

const chooseFile = (content: string) => {
  const input = document.querySelector(
    'input[type="file"]'
  ) as HTMLInputElement;
  fireEvent.change(input, {
    target: {
      files: [new File([content], 'budget.csv', { type: 'text/csv' })],
    },
  });
};

describe('BudgetCsvTransfer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('downloads the budget as a CSV named after the household', async () => {
    const createObjectURL = vi.fn(() => 'blob:budget');
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURL);
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const { update } = renderTransfer();

    fireEvent.click(screen.getByRole('button', { name: 'Export budget' }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(await blob.text()).toBe(
      buildBudgetCsv({
        expense_items: [{ label: 'Rent', amount: 1200, frequency: 'monthly' }],
      })
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('replaces the budget with the lines in an imported file', async () => {
    const { update } = renderTransfer();

    chooseFile(
      'label,amount,frequency,start_year,end_year\r\n"Council tax","180","monthly","",""\r\n'
    );

    await waitFor(() =>
      expect(update).toHaveBeenCalledWith({
        expense_items: [
          {
            label: 'Council tax',
            amount: 180,
            frequency: 'monthly',
            start_year: null,
            end_year: null,
          },
        ],
      })
    );
    expect(screen.getByRole('status')).toHaveTextContent('Budget imported.');
  });

  it('says which row it could not read and leaves the budget alone', async () => {
    const { update } = renderTransfer();

    chooseFile('Rent,1200,monthly\nGas,lots,monthly\n');

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Row 2: "lots" is not an amount.'
      )
    );
    expect(update).not.toHaveBeenCalled();
  });

  it('cannot import until the saved budget has arrived', () => {
    renderTransfer({ disabled: true });

    expect(
      screen.getByRole('button', { name: 'Export budget' })
    ).toBeDisabled();
    expect(
      screen.getByRole('button', { name: 'Import budget' })
    ).toBeDisabled();
  });
});
