import { useTranslation } from 'react-i18next';

type Props = {
  value: string | undefined;
  onChange: (value: string | undefined) => void;
};

/** When the saved contribution started, so "planned to date" does not count
 *  months before it (#12049). It does not affect the projection. */
export default function ContributionStartField({ value, onChange }: Props) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2">
      <label
        className="block text-sm font-medium text-[var(--surface-muted-color)]"
        htmlFor="contribution-start"
      >
        {t('pensionForecast.contributionStart.label')}
      </label>
      <input
        id="contribution-start"
        type="date"
        className="rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] px-3 py-2 text-sm text-[var(--surface-card-color)] shadow-sm"
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || undefined)}
        aria-describedby="contribution-start-description"
      />
      <p
        id="contribution-start-description"
        className="text-xs text-[var(--surface-muted-color)]"
      >
        {t('pensionForecast.contributionStart.helper')}
      </p>
    </div>
  );
}
