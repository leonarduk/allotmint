import { useTranslation } from 'react-i18next';
import { FIELD_CLASS } from './accountFormFields';
import { interestValidity } from './interestValidation';

type Props = {
  idPrefix: string;
  rate: string;
  day: string;
  onRateChange: (value: string) => void;
  onDayChange: (value: string) => void;
};

/** The "Interest rate (% AER)" and "Interest day" inputs, shared by the add and edit forms. */
export function InterestFields({ idPrefix, rate, day, onRateChange, onDayChange }: Props) {
  const { t } = useTranslation();
  const { rateInvalid, dayInvalid, invalid } = interestValidity(rate, day);
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor={`${idPrefix}-interest-rate`} className="mb-1 block text-sm text-gray-300">
            {t('editAccountForm.interestRate')}
          </label>
          <input
            id={`${idPrefix}-interest-rate`}
            type="number"
            inputMode="decimal"
            min={0}
            max={25}
            step="0.01"
            value={rate}
            onChange={(e) => onRateChange(e.target.value)}
            aria-invalid={rateInvalid}
            placeholder="0.00"
            className={FIELD_CLASS}
          />
          <p className="mt-1 text-xs text-gray-400">{t('editAccountForm.interestRateHint')}</p>
        </div>
        <div>
          <label htmlFor={`${idPrefix}-interest-day`} className="mb-1 block text-sm text-gray-300">
            {t('editAccountForm.interestDay')}
          </label>
          <input
            id={`${idPrefix}-interest-day`}
            type="number"
            inputMode="numeric"
            min={1}
            max={28}
            step={1}
            value={day}
            onChange={(e) => onDayChange(e.target.value)}
            aria-invalid={dayInvalid}
            placeholder="1"
            className={FIELD_CLASS}
          />
          <p className="mt-1 text-xs text-gray-400">{t('editAccountForm.interestDayHint')}</p>
        </div>
      </div>
      {invalid && (
        <p role="alert" className="text-sm text-red-500">
          {t('editAccountForm.interestInvalid')}
        </p>
      )}
    </>
  );
}
