// Strategy library for the strategy page (#9653): built-in (read-only) and
// user strategies, with Apply / Duplicate / Edit / Delete. Applying a
// strategy replaces the owner's target allocation.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  applyStrategy,
  createStrategy,
  deleteStrategy,
  duplicateStrategy,
  updateStrategy,
} from '../api';
import type { ActiveStrategy, Strategy, StrategyList } from '../types';
import {
  draftFromTargets,
  draftTotalOk,
  formatStrategyTargets,
  targetsFromDraft,
  type CurrentWeights,
} from '../lib/allocationTargets';
import { getOwnerDisplayName } from '../utils/owners';
import { confirmApply } from '../lib/strategyApply';
import TargetFields from './TargetFields';

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

function Badge({ children, tone }: { children: string; tone: string }) {
  return (
    <span className={`ml-2 rounded px-1.5 py-0.5 text-xs ${tone}`}>
      {children}
    </span>
  );
}

// Coloured badge tones (blue/green/amber) are intentionally theme-independent
// status colours; the neutral builtin tone uses the surface tokens.
const TONES = {
  builtin: 'bg-[var(--surface-muted-bg)] text-[var(--surface-card-color)]',
  custom: 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-100',
  active: 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-100',
  modified: 'bg-amber-100 text-amber-800 dark:bg-amber-900 dark:text-amber-100',
};

/** Which strategy the targets came from, and whether they changed since. */
function ActiveStrategyStatus({
  active,
  hasTargets,
}: {
  active: ActiveStrategy | null;
  hasTargets: boolean;
}) {
  const { t } = useTranslation();
  if (!active) {
    return (
      <p
        className="mb-3 text-sm"
        aria-label={t('strategyLibrary.active.label')}
      >
        <span className="font-medium">
          {t('strategyLibrary.active.prefix')}
        </span>{' '}
        {hasTargets
          ? t('strategyLibrary.active.custom')
          : t('strategyLibrary.active.none')}
      </p>
    );
  }
  return (
    <div
      className="mb-3 text-sm"
      aria-label={t('strategyLibrary.active.label')}
    >
      <p>
        <span className="font-medium">
          {t('strategyLibrary.active.prefix')}
        </span>{' '}
        {active.name}
        {!active.exists && ` ${t('strategyLibrary.active.deleted')}`}
        {active.modified && (
          <Badge tone={TONES.modified}>
            {t('strategyLibrary.active.modified')}
          </Badge>
        )}
      </p>
      {active.modified && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          {t('strategyLibrary.active.modifiedHelp')}
        </p>
      )}
      {active.strategy_changed && (
        <p className="text-xs text-amber-700 dark:text-amber-300">
          {t('strategyLibrary.active.changedHelp')}
        </p>
      )}
    </div>
  );
}

function StrategyEditor({
  initial,
  current,
  onSave,
  onCancel,
}: {
  initial: Strategy | null;
  current: CurrentWeights;
  onSave: (input: {
    name: string;
    description: string;
    targets: Record<string, number>;
  }) => Promise<void>;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [draft, setDraft] = useState(() =>
    draftFromTargets(initial?.targets ?? {})
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await onSave({
        name: name.trim(),
        description: description.trim(),
        targets: targetsFromDraft(draft),
      });
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      className="mb-4 rounded border p-3"
      aria-label={
        initial
          ? t('strategyLibrary.editor.edit', { name: initial.name })
          : t('strategyLibrary.new')
      }
    >
      <h3 className="mb-2 font-medium">
        {initial
          ? t('strategyLibrary.editor.edit', { name: initial.name })
          : t('strategyLibrary.new')}
      </h3>
      <label className="mb-2 block text-sm">
        {t('strategyLibrary.editor.name')}
        <input
          className="mt-1 block w-full border p-1"
          value={name}
          maxLength={80}
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="mb-2 block text-sm">
        {t('strategyLibrary.editor.description')}
        <textarea
          className="mt-1 block w-full border p-1"
          value={description}
          maxLength={1000}
          onChange={(e) => setDescription(e.target.value)}
        />
      </label>
      <TargetFields
        draft={draft}
        onChange={setDraft}
        current={current}
        inputLabel={t('strategyLibrary.editor.inputLabel')}
      />
      <div className="mt-2 flex gap-2">
        <button
          type="submit"
          disabled={saving || !name.trim() || !draftTotalOk(draft)}
          className="rounded bg-blue-500 px-4 py-1 text-white disabled:opacity-50"
        >
          {saving
            ? t('strategyLibrary.editor.saving')
            : t('strategyLibrary.editor.save')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-[var(--surface-card-color)]"
        >
          {t('strategyLibrary.editor.cancel')}
        </button>
      </div>
      {error && (
        <p className="mt-2 break-words text-sm text-red-600">{error}</p>
      )}
    </form>
  );
}

/** Edit/Delete for the owner's own strategy; disabled with a tooltip otherwise. */
function OwnedAction({
  strategy,
  label,
  onClick,
  ownerLookup,
}: {
  strategy: Strategy;
  label: string;
  ownerLookup: Map<string, string>;
  onClick: () => void;
}) {
  const { t } = useTranslation();
  let readOnlyTip: string | undefined;
  if (strategy.builtin) readOnlyTip = t('strategyLibrary.builtinReadOnlyTip');
  else if (strategy.shared_by)
    readOnlyTip = t('strategyLibrary.sharedReadOnlyTip', {
      owner: getOwnerDisplayName(ownerLookup, strategy.shared_by),
    });
  return (
    <span title={readOnlyTip}>
      <button
        type="button"
        disabled={Boolean(readOnlyTip)}
        onClick={onClick}
        aria-label={`${label} ${strategy.name}`}
        className="rounded bg-[var(--surface-muted-bg)] px-2 py-1 text-sm text-[var(--surface-card-color)] disabled:cursor-not-allowed disabled:opacity-50"
      >
        {label}
      </button>
    </span>
  );
}

interface RowActions {
  apply: (s: Strategy) => void;
  duplicate: (s: Strategy) => void;
  edit: (s: Strategy) => void;
  remove: (s: Strategy) => void;
}

function StrategyRow({
  strategy,
  isActive,
  viewedOwner,
  busy,
  actions,
  ownerLookup,
}: {
  strategy: Strategy;
  isActive: boolean;
  viewedOwner: string;
  busy: boolean;
  actions: RowActions;
  ownerLookup: Map<string, string>;
}) {
  const { t } = useTranslation();
  return (
    <li className="border-b py-2 last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <span className="font-medium">{strategy.name}</span>
          {strategy.builtin ? (
            <Badge tone={TONES.builtin}>
              {t('strategyLibrary.row.builtin')}
            </Badge>
          ) : (
            <Badge tone={TONES.custom}>{t('strategyLibrary.row.custom')}</Badge>
          )}
          {strategy.shared_by && (
            <Badge tone={TONES.builtin}>
              {t('strategyLibrary.row.sharedBy', {
                owner: getOwnerDisplayName(ownerLookup, strategy.shared_by),
              })}
            </Badge>
          )}
          {isActive && (
            <Badge tone={TONES.active}>{t('strategyLibrary.row.active')}</Badge>
          )}
          <p className="text-xs text-[var(--surface-muted-color)]">
            {formatStrategyTargets(strategy.targets)}
          </p>
          {isActive &&
            strategy.shared_by &&
            strategy.shared_by !== viewedOwner && (
              <p className="text-xs text-[var(--surface-muted-color)]">
                {t('strategyLibrary.row.sharedActiveNote', {
                  owner: getOwnerDisplayName(ownerLookup, viewedOwner),
                })}
              </p>
            )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => actions.apply(strategy)}
            aria-label={t('strategyLibrary.row.applyAria', {
              name: strategy.name,
            })}
            className="rounded bg-blue-500 px-2 py-1 text-sm text-white disabled:opacity-50"
          >
            {t('strategyLibrary.row.apply')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => actions.duplicate(strategy)}
            aria-label={t('strategyLibrary.row.duplicateAria', {
              name: strategy.name,
            })}
            className="rounded bg-[var(--surface-muted-bg)] px-2 py-1 text-sm text-[var(--surface-card-color)] disabled:opacity-50"
          >
            {t('strategyLibrary.row.duplicate')}
          </button>
          <OwnedAction
            strategy={strategy}
            label={t('strategyLibrary.row.edit')}
            ownerLookup={ownerLookup}
            onClick={() => actions.edit(strategy)}
          />
          <OwnedAction
            strategy={strategy}
            label={t('strategyLibrary.row.delete')}
            ownerLookup={ownerLookup}
            onClick={() => actions.remove(strategy)}
          />
        </div>
      </div>
      {(strategy.description || strategy.source || strategy.uk_mapping) && (
        <details className="mt-1 text-xs text-[var(--surface-muted-color)]">
          <summary className="cursor-pointer">
            {t('strategyLibrary.row.about')}
          </summary>
          {strategy.description && (
            <p className="mt-1">{strategy.description}</p>
          )}
          {strategy.source && (
            <p className="mt-1">
              <span className="font-medium">
                {t('strategyLibrary.row.source')}
              </span>{' '}
              {strategy.source}
            </p>
          )}
          {strategy.uk_mapping && (
            <p className="mt-1">
              <span className="font-medium">
                {t('strategyLibrary.row.ukMapping')}
              </span>{' '}
              {strategy.uk_mapping}
            </p>
          )}
        </details>
      )}
    </li>
  );
}

type Editing = { strategy: Strategy | null } | null;

export default function StrategyLibrary({
  owner,
  data,
  current,
  hasTargets,
  onChanged,
  onApplied,
  ownerLookup = new Map(),
}: {
  owner: string;
  data: StrategyList;
  current: CurrentWeights;
  hasTargets: boolean;
  /** Reload strategies and the plan after anything changes. */
  onChanged: () => Promise<void>;
  /** Called after a strategy is applied and the page has reloaded. */
  onApplied?: (strategy: Strategy) => void;
  /** Owner id to display name; ids missing from it are shown as they are. */
  ownerLookup?: Map<string, string>;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<Editing>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Which owner asked to see the full list; switching owner collapses it again.
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const showAll = expandedFor === owner;
  const activeStrategy = data.strategies.find((s) => s.id === data.active?.id);
  const visible =
    activeStrategy && !showAll ? [activeStrategy] : data.strategies;

  async function run(action: () => Promise<string | void>, after?: () => void) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const message = await action();
      await onChanged();
      if (message) setNotice(message);
      after?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const actions: RowActions = {
    apply: (s) => {
      if (!confirmApply(data, hasTargets, s.name, t)) return;
      void run(
        async () => {
          await applyStrategy(owner, s.id);
          return t('strategyLibrary.applied', { name: s.name });
        },
        () => {
          setExpandedFor(null);
          onApplied?.(s);
        }
      );
    },
    duplicate: (s) =>
      void run(async () => {
        const copy = await duplicateStrategy(owner, s.id);
        setExpandedFor(owner);
        setEditing({ strategy: copy });
        return t('strategyLibrary.created', { name: copy.name });
      }),
    edit: (s) => setEditing({ strategy: s }),
    remove: (s) => {
      if (!window.confirm(t('strategyLibrary.confirmDelete', { name: s.name })))
        return;
      void run(async () => {
        await deleteStrategy(owner, s.id);
        return t('strategyLibrary.deleted', { name: s.name });
      });
    },
  };

  async function save(input: {
    name: string;
    description: string;
    targets: Record<string, number>;
  }) {
    const target = editing?.strategy;
    if (target) await updateStrategy(owner, target.id, input);
    else {
      await createStrategy(owner, input);
      setExpandedFor(owner);
    }
    setEditing(null);
    await onChanged();
  }

  return (
    <section className="mb-6" aria-label={t('strategyLibrary.title')}>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl">{t('strategyLibrary.title')}</h2>
        <button
          type="button"
          onClick={() => setEditing({ strategy: null })}
          className="rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-sm text-[var(--surface-card-color)]"
        >
          {t('strategyLibrary.new')}
        </button>
      </div>
      <ActiveStrategyStatus active={data.active} hasTargets={hasTargets} />
      <p className="mb-2 text-xs text-[var(--surface-muted-color)]">
        {t('strategyLibrary.help')}
      </p>
      {editing && (
        <StrategyEditor
          key={editing.strategy?.id ?? 'new'}
          initial={editing.strategy}
          current={current}
          onSave={save}
          onCancel={() => setEditing(null)}
        />
      )}
      {notice && (
        <p
          className="mb-2 text-sm text-green-700 dark:text-green-400"
          role="status"
        >
          {notice}
        </p>
      )}
      {error && (
        <p className="mb-2 break-words text-sm text-red-600">{error}</p>
      )}
      <ul>
        {visible.map((s) => (
          <StrategyRow
            key={s.id}
            strategy={s}
            isActive={data.active?.id === s.id}
            viewedOwner={owner}
            busy={busy}
            actions={actions}
            ownerLookup={ownerLookup}
          />
        ))}
      </ul>
      {activeStrategy && data.strategies.length > 1 && (
        <button
          type="button"
          aria-expanded={showAll}
          onClick={() => setExpandedFor(showAll ? null : owner)}
          className="mt-2 rounded bg-[var(--surface-muted-bg)] px-3 py-1 text-sm text-[var(--surface-card-color)]"
        >
          {showAll
            ? t('strategyLibrary.showActiveOnly')
            : t('strategyLibrary.showAll')}
        </button>
      )}
    </section>
  );
}
