import '@/setupTests';
import { fireEvent, render, screen } from '@testing-library/react';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { createInstance } from 'i18next';
import { describe, expect, it, vi } from 'vitest';

import en from '@/locales/en/translation.json';
import SavingsGrowthControl from '@/components/SavingsGrowthControl';

function renderControl(value?: number) {
  const onChange = vi.fn();
  const i18n = createInstance();
  i18n.use(initReactI18next).init({
    lng: 'en',
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
  render(
    <I18nextProvider i18n={i18n}>
      <SavingsGrowthControl
        value={value}
        onChange={onChange}
        disabled={false}
      />
    </I18nextProvider>
  );
  const select = screen.getByLabelText('Growth on ISAs and other savings');
  return { select, onChange };
}

describe('SavingsGrowthControl (#12057)', () => {
  it('starts flat and says so', () => {
    const { select, onChange } = renderControl();
    expect(select).toHaveValue('');
    expect(screen.getByTestId('savings-growth-note')).toHaveTextContent(
      "held flat in today's money"
    );
    fireEvent.change(select, { target: { value: '5' } });
    expect(onChange).toHaveBeenLastCalledWith(5);
  });

  it('clears the saved rate when flat is chosen', () => {
    const { select, onChange } = renderControl(5);
    fireEvent.change(select, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });

  it('shows a rate that is not one of the choices', () => {
    expect(renderControl(4).select).toHaveValue('4');
  });
});
