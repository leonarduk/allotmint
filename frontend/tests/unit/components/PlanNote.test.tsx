import '@/setupTests';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { createInstance } from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PlanNote from '@/components/PlanNote';
import en from '@/locales/en/translation.json';

const api = vi.hoisted(() => ({
  getPensionPlanNote: vi.fn(),
  putPensionPlanNote: vi.fn(),
  deletePensionPlanNote: vi.fn(),
}));

vi.mock('@/api', async () => ({
  ...(await vi.importActual<typeof import('@/api')>('@/api')),
  ...api,
}));

const NOTE = {
  text: 'Leaving it as it is.',
  look_again: '2027-06',
  noted_on: '2026-12-12',
};

const i18n = createInstance();
void i18n.use(initReactI18next).init({
  lng: 'en',
  resources: { en: { translation: en } },
  interpolation: { escapeValue: false },
});

const onOuterSubmit = vi.fn();

/** Inside a form, as the card is on Pension Forecast. */
const renderNote = () =>
  render(
    <I18nextProvider i18n={i18n}>
      <form onSubmit={onOuterSubmit}>
        <PlanNote owner="alex" />
      </form>
    </I18nextProvider>
  );

const click = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));

describe('PlanNote', () => {
  beforeEach(() => {
    api.getPensionPlanNote.mockResolvedValue({ note: null });
    api.putPensionPlanNote.mockResolvedValue({ note: NOTE });
    api.deletePensionPlanNote.mockResolvedValue({ note: null });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('offers to add a note when there is none, and saves one', async () => {
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
    expect(screen.getByRole('button', { name: 'Save note' })).toBeDisabled();

    const input = screen.getByLabelText('Your note, in one sentence');
    fireEvent.change(input, { target: { value: ' Leaving it as it is. ' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(
      await screen.findByText(
        'Noted 12 December 2026: Leaving it as it is. Look again: June 2027.'
      )
    ).toBeInTheDocument();
    expect(api.putPensionPlanNote).toHaveBeenCalledWith('alex', {
      text: 'Leaving it as it is.',
    });
    expect(onOuterSubmit).not.toHaveBeenCalled();
  });

  it('shows the saved note, edits it and clears it', async () => {
    api.getPensionPlanNote.mockResolvedValue({ note: NOTE });
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Edit note' }));
    expect(screen.getByLabelText('Your note, in one sentence')).toHaveValue(
      NOTE.text
    );
    expect(screen.getByLabelText('Look again (optional)')).toHaveValue(
      NOTE.look_again
    );
    click('Cancel');
    expect(api.putPensionPlanNote).not.toHaveBeenCalled();

    click('Clear note');
    expect(
      await screen.findByRole('button', { name: 'Add a note' })
    ).toBeInTheDocument();
    expect(api.deletePensionPlanNote).toHaveBeenCalledWith('alex');
    expect(screen.queryByText(/Leaving it as it is/)).not.toBeInTheDocument();
  });

  it('says why a locked plan was not changed, keeping the text', async () => {
    api.putPensionPlanNote.mockRejectedValue(
      Object.assign(new Error('locked'), { status: 423 })
    );
    renderNote();
    fireEvent.click(await screen.findByRole('button', { name: 'Add a note' }));
    fireEvent.change(screen.getByLabelText('Your note, in one sentence'), {
      target: { value: 'Waiting.' },
    });
    click('Save note');

    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('The plan is locked')
    );
    expect(screen.getByLabelText('Your note, in one sentence')).toHaveValue(
      'Waiting.'
    );
  });
});
