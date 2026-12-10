// Target-allocation table shared by the page's target editor and the
// strategy editor (#9543, #9653): one row per asset class, with Split /
// Combine for classes that have sub-classes.
import { useTranslation } from 'react-i18next';
import {
  ASSET_CLASSES,
  IN_BROAD_EQUITY,
  draftTotal,
  draftTotalOk,
  splitTotal,
  toggleSplit,
  type CurrentWeights,
  type TargetDraft,
} from '../lib/allocationTargets';
import { SUB_ASSET_CLASSES } from '../lib/assetClass';

const pct = new Intl.NumberFormat('en-GB', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function CurrentCell({ value }: { value: CurrentWeights[string] | undefined }) {
  const { t } = useTranslation();
  let text = '—';
  if (value === IN_BROAD_EQUITY) text = t('targetFields.inBroadEquity');
  else if (value != null) text = `${pct.format(value)}%`;
  return <td className="px-2 py-1 text-right">{text}</td>;
}

function TargetInput({
  label,
  inputLabel,
  value,
  onChange,
}: {
  label: string;
  inputLabel: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <span className="flex items-center gap-1">
      <input
        type="number"
        step="any"
        min="0"
        max="100"
        className="w-full border p-1"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-label={t('targetFields.inputFor', { inputLabel, label })}
      />
      <span
        aria-hidden="true"
        className="text-sm text-[var(--surface-muted-color)]"
      >
        %
      </span>
    </span>
  );
}

interface RowsProps {
  assetClass: string;
  label: string;
  draft: TargetDraft;
  current: CurrentWeights;
  inputLabel: string;
  onValue: (key: string, value: string) => void;
  onToggle: (parent: string) => void;
}

/** One asset class row, plus its sub-class rows when it is split. */
function TargetRows({
  assetClass,
  label,
  draft,
  current,
  inputLabel,
  onValue,
  onToggle,
}: RowsProps) {
  const { t } = useTranslation();
  const subs = SUB_ASSET_CLASSES[assetClass];
  const isSplit = draft.split.includes(assetClass);
  return (
    <>
      <tr>
        <td className="px-2 py-1">
          {label}
          {subs && (
            <button
              type="button"
              className="ml-2 text-xs text-blue-600 underline dark:text-blue-400"
              aria-expanded={isSplit}
              aria-label={
                isSplit
                  ? t('targetFields.combineAria', { label })
                  : t('targetFields.splitAria', { label })
              }
              onClick={() => onToggle(assetClass)}
            >
              {isSplit ? t('targetFields.combine') : t('targetFields.split')}
            </button>
          )}
        </td>
        <CurrentCell value={current[assetClass]} />
        <td className="px-2 py-1">
          {isSplit ? (
            <span className="text-sm text-[var(--surface-muted-color)]">
              {t('targetFields.subClassSum', {
                value: pct.format(splitTotal(draft, assetClass)),
              })}
            </span>
          ) : (
            <TargetInput
              label={label}
              inputLabel={inputLabel}
              value={draft.values[assetClass] ?? ''}
              onChange={(value) => onValue(assetClass, value)}
            />
          )}
        </td>
      </tr>
      {isSplit &&
        subs.map((sub) => (
          <tr key={sub.key}>
            <td className="px-2 py-1 pl-6">{sub.label}</td>
            <CurrentCell value={current[sub.key]} />
            <td className="px-2 py-1">
              <TargetInput
                label={sub.label}
                inputLabel={inputLabel}
                value={draft.values[sub.key] ?? ''}
                onChange={(value) => onValue(sub.key, value)}
              />
            </td>
          </tr>
        ))}
    </>
  );
}

export default function TargetFields({
  draft,
  onChange,
  current,
  inputLabel,
}: {
  draft: TargetDraft;
  onChange: (update: (draft: TargetDraft) => TargetDraft) => void;
  current: CurrentWeights;
  /** Prefix of each input's accessible name, e.g. "Target % for Equity". */
  inputLabel?: string;
}) {
  const { t } = useTranslation();
  const resolvedInputLabel = inputLabel ?? t('targetFields.targetPct');
  const total = draftTotal(draft);
  const totalOk = draftTotalOk(draft);
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              <th className="px-2 py-1 text-left">
                {t('targetFields.assetClass')}
              </th>
              <th className="px-2 py-1 text-right">
                {t('targetFields.currentPct')}
              </th>
              <th className="px-2 py-1 text-left">
                {t('targetFields.targetPct')}
              </th>
            </tr>
          </thead>
          <tbody>
            {ASSET_CLASSES.map(({ key, label }) => (
              <TargetRows
                key={key}
                assetClass={key}
                label={label}
                draft={draft}
                current={current}
                inputLabel={resolvedInputLabel}
                onValue={(k, value) =>
                  onChange((d) => ({
                    ...d,
                    values: { ...d.values, [k]: value },
                  }))
                }
                onToggle={(parent) => onChange((d) => toggleSplit(d, parent))}
              />
            ))}
          </tbody>
        </table>
      </div>
      <p
        className={`mt-2 text-xs ${totalOk ? 'text-green-600 dark:text-green-400' : 'text-red-600 dark:text-red-400'}`}
      >
        {t('targetFields.total', { value: pct.format(total) })}{' '}
        {totalOk ? '' : t('targetFields.mustEqual100')}
      </p>
    </>
  );
}
