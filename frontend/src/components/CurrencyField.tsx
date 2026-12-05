import { useTranslation } from 'react-i18next';
import { ACCOUNT_CURRENCIES, FIELD_CLASS } from './accountFormFields';

type Props = {
  id: string;
  value: string;
  onChange: (currency: string) => void;
  /** Why the currency cannot be chosen, shown under the disabled field. */
  lockedReason?: string;
};

/** The currency an account is held in (#11662). */
export function CurrencyField({ id, value, onChange, lockedReason }: Props) {
  const { t } = useTranslation();
  // A file written before the list existed keeps showing what it says.
  const options = ACCOUNT_CURRENCIES.includes(value)
    ? ACCOUNT_CURRENCIES
    : [...ACCOUNT_CURRENCIES, value];
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-sm text-gray-300">
        {t('accountCurrency.label')}
      </label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={lockedReason !== undefined}
        aria-describedby={lockedReason ? `${id}-hint` : undefined}
        className={FIELD_CLASS}
      >
        {options.map((code) => (
          <option key={code} value={code}>
            {code}
          </option>
        ))}
      </select>
      {lockedReason && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-gray-400">
          {lockedReason}
        </p>
      )}
    </div>
  );
}
