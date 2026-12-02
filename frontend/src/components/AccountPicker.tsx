import { useTranslation } from 'react-i18next';

/** An empty selection means every account. */
function toggled(selected: string[], id: string, total: number): string[] {
  const next = selected.includes(id)
    ? selected.filter((a) => a !== id)
    : [...selected, id];
  // Ticking every account is the same as "all".
  // (Only once the list is known; while it is empty, keep the pick.)
  return total > 0 && next.length >= total ? [] : next;
}

function Tick({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" checked={checked} onChange={onChange} />
      {label}
    </label>
  );
}

/** "All accounts" or any subset of one owner's accounts. */
export default function AccountPicker({
  label,
  help,
  accounts,
  selected,
  onChange,
}: {
  label: string;
  help?: string;
  accounts: { id: string; label: string }[];
  selected: string[];
  onChange: (update: (current: string[]) => string[]) => void;
}) {
  const { t } = useTranslation();
  return (
    <fieldset
      className="mb-4 flex flex-wrap items-center gap-3"
      aria-label={label}
    >
      <legend className="sr-only">{label}</legend>
      <span className="text-sm font-medium">{label}</span>
      <Tick
        label={t('strategy.accounts.all')}
        checked={selected.length === 0}
        onChange={() => onChange(() => [])}
      />
      {accounts.map((a) => (
        <Tick
          key={a.id}
          label={a.label}
          checked={selected.includes(a.id)}
          onChange={() =>
            onChange((current) => toggled(current, a.id, accounts.length))
          }
        />
      ))}
      {help && (
        <span className="text-xs text-[var(--surface-muted-color)]">
          {help}
        </span>
      )}
    </fieldset>
  );
}
