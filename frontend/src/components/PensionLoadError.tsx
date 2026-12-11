import { useTranslation } from 'react-i18next';
import type { OwnerSummary } from '../types';

type Props = {
  /** The technical message, kept behind "Details". */
  detail: string;
  onRetry: () => void;
  owners: OwnerSummary[];
  owner: string;
  onSelectOwner: (owner: string) => void;
  /** Offered when it is the partner's saved inputs that cannot be read. */
  onPlanAlone?: () => void;
};

const BUTTON_CLASS =
  'rounded-full border border-blue-600 px-5 py-2 text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-blue-400 focus:ring-offset-2';

/** Shown instead of Pension Forecast when the saved figures cannot be read. */
export default function PensionLoadError({
  detail,
  onRetry,
  owners,
  owner,
  onSelectOwner,
  onPlanAlone,
}: Props) {
  const { t } = useTranslation();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl md:text-4xl">{t('pensionForecast.title')}</h1>
      {owners.length > 1 && (
        <label className="block text-sm">
          {t('owner.label')}
          <select
            value={owner}
            onChange={(event) => onSelectOwner(event.target.value)}
            className="ml-2 rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] px-3 py-2 text-sm text-[var(--surface-card-color)]"
          >
            {owners.map((o) => (
              <option key={o.owner} value={o.owner}>
                {o.full_name?.trim() || o.owner}
              </option>
            ))}
          </select>
        </label>
      )}
      <div
        role="alert"
        className="space-y-3 rounded-2xl border border-yellow-300 bg-yellow-50 px-4 py-4 text-sm text-yellow-900"
      >
        <h2 className="text-lg font-semibold">
          {t('pensionForecast.loadError.heading')}
        </h2>
        <p>{t('pensionForecast.loadError.body')}</p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={onRetry}
            className={`${BUTTON_CLASS} bg-blue-600 text-white`}
          >
            {t('common.retry')}
          </button>
          {onPlanAlone && (
            <button
              type="button"
              onClick={onPlanAlone}
              className={`${BUTTON_CLASS} text-blue-700`}
            >
              {t('pensionForecast.loadError.planAlone')}
            </button>
          )}
        </div>
        <details className="text-xs">
          <summary>{t('pensionForecast.loadError.details')}</summary>
          <p className="mt-1 break-words">{detail}</p>
        </details>
      </div>
    </div>
  );
}
