import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import BudgetCsvTransfer from '@/components/BudgetCsvTransfer';
import * as budgetCsv from '@/lib/budgetCsv';

vi.mock('@/lib/budgetCsv', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/budgetCsv')>();
  return { ...actual, downloadBudgetCsv: vi.fn() };
});

const BUDGET = { current_expenses_monthly: 1000, expense_items: null };

const renderInForm = (update = vi.fn()) => {
  const onSubmit = vi.fn((event: { preventDefault: () => void }) =>
    event.preventDefault()
  );
  render(
    <form onSubmit={onSubmit} aria-label="forecast">
      <BudgetCsvTransfer
        budget={BUDGET}
        name="Smith"
        update={update}
        disabled={false}
      />
    </form>
  );
  return { onSubmit, update };
};

describe('BudgetCsvTransfer', () => {
  beforeEach(() => {
    vi.mocked(budgetCsv.downloadBudgetCsv).mockClear();
  });

  it('does not submit the surrounding forecast form', async () => {
    const { onSubmit } = renderInForm();
    const exportButton = screen.getByRole('button', { name: 'Export budget' });
    const importButton = screen.getByRole('button', { name: 'Import budget' });

    expect(exportButton).toHaveAttribute('type', 'button');
    expect(importButton).toHaveAttribute('type', 'button');

    // Prove the spy is wired: a real submit control does fire it.
    const probe = document.createElement('button');
    probe.type = 'submit';
    screen.getByRole('form').appendChild(probe);
    fireEvent.click(probe);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    probe.remove();
    onSubmit.mockClear();

    await userEvent.click(exportButton);
    await userEvent.click(importButton);

    expect(budgetCsv.downloadBudgetCsv).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('parses the same file again after a failed import', async () => {
    const { update } = renderInForm();
    const input = screen.getByLabelText('Import budget', {
      selector: 'input',
    }) as HTMLInputElement;
    const file = new File(['not,a,budget\r\n'], 'budget.csv', {
      type: 'text/csv',
    });
    const text = vi.spyOn(file, 'text');
    // user-event ignores a repeat upload of the file already in the input,
    // exactly as a browser suppresses `change`, unless the value was reset.
    const user = userEvent.setup();

    await user.upload(input, file);
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(text).toHaveBeenCalledTimes(1);
    expect(input.value).toBe('');
    const firstMessage = screen.getByRole('alert').textContent;

    await user.upload(input, file);
    await waitFor(() => expect(text).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('alert').textContent).toBe(firstMessage);
    expect(update).not.toHaveBeenCalled();
  });
});
