import { useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { generateAccountInterest, updateAccount } from '../api';
import type { InterestGenerationResponse } from '../api';
import type { Account, IsaKind } from '../types';
import { useDemoReadOnly } from '../hooks/useDemoReadOnly';
import { accountLabel, baseAccountType } from '../utils/accountTypes';
import {
  DISPLAY_NAME_MAX_LENGTH,
  FIELD_CLASS,
  ISA_KINDS,
  accountCurrency,
  isIsaType,
  isSterling,
  nativeCash,
  offeredIsaKinds,
} from './accountFormFields';
import { CurrencyField } from './CurrencyField';
import { ProviderField } from './ProviderField';
import { notifyProvidersChanged, useProviders } from '../hooks/useProviders';
import { useProviderChoice } from '../hooks/useProviderChoice';

type FieldsProps = {
  owner: string;
  account: Account;
  onSaved: () => void;
  onCancel: () => void;
  booked: boolean;
  onBooked: () => void;
};

const storedKind = (account: Account): IsaKind | '' =>
  ISA_KINDS.find((kind) => kind === account.isa_kind) ?? '';

function errorKey(status: number | undefined, currencySent: boolean): string {
  if (status === 409 && currencySent) return 'accountCurrency.conflict';
  if (status === 422) return 'addAccountForm.nameTaken';
  if (status === 404) return 'editAccountForm.notFound';
  return 'editAccountForm.saveFailed';
}

/** The stored balance of a non-sterling account, as the box shows it. */
const storedBalance = (account: Account): string => {
  const balance = nativeCash(account);
  return balance ? String(balance) : '';
};

/**
 * The currency choice and, for a non-sterling account, its cash balance, which
 * is set here because the ledger records pounds only (#11662).
 */
function useCurrencyFields(account: Account) {
  const stored = accountCurrency(account);
  const [currency, setCurrency] = useState(stored);
  const [balance, setBalance] = useState(storedBalance(account));
  const currencyChanged = currency !== stored;
  const foreign = !isSterling(currency);
  const typed = balance.trim();
  const before = currencyChanged ? '' : storedBalance(account);
  const balanceChanged = foreign && typed !== before;
  const invalid =
    foreign && typed !== '' && !(Number.isFinite(Number(typed)) && Number(typed) >= 0);
  return {
    currency,
    balance,
    foreign,
    invalid,
    setBalance,
    setCurrency: (next: string) => {
      setCurrency(next);
      setBalance(next === stored ? storedBalance(account) : '');
    },
    changed: currencyChanged || balanceChanged,
    payload: {
      ...(currencyChanged && { currency }),
      ...(balanceChanged && { cash_balance: Number(typed || 0) }),
    },
  };
}

type CurrencySectionProps = {
  account: Account;
  fields: ReturnType<typeof useCurrencyFields>;
};

function CurrencySection({ account, fields }: CurrencySectionProps) {
  const { t } = useTranslation();
  const stored = accountCurrency(account);
  let lockedReason: string | undefined;
  if (isIsaType(account.account_type) && isSterling(stored)) {
    lockedReason = t('accountCurrency.isaSterling');
  } else if ((account.holdings ?? []).length > 0) {
    lockedReason = t('accountCurrency.notEmpty');
  }
  return (
    <>
      <CurrencyField
        id="edit-account-currency"
        value={fields.currency}
        onChange={fields.setCurrency}
        lockedReason={lockedReason}
      />
      {fields.foreign && (
        <div>
          <label htmlFor="edit-account-cash-balance" className="mb-1 block text-sm text-gray-300">
            {t('accountCurrency.balance', { currency: fields.currency })}
          </label>
          <input
            id="edit-account-cash-balance"
            type="number"
            inputMode="decimal"
            min={0}
            step="0.01"
            value={fields.balance}
            onChange={(e) => fields.setBalance(e.target.value)}
            aria-invalid={fields.invalid}
            placeholder="0.00"
            className={FIELD_CLASS}
          />
          <p className="mt-1 text-xs text-gray-400">{t('accountCurrency.balanceHint')}</p>
        </div>
      )}
    </>
  );
}

/** Why a period earned nothing, as translation keys (#11617). */
const SKIP_REASON_KEYS: Record<string, string> = {
  no_cash_balance: 'editAccountForm.interestNoBalance',
  non_sterling_account: 'accountCurrency.noInterestBooking',
  interest_already_recorded: 'editAccountForm.interestAlreadyRecorded',
  rounds_to_zero: 'editAccountForm.interestRoundsToZero',
  cash_not_in_ledger: 'editAccountForm.interestCashNotInLedger',
};

/** A rate/day box: blank means "not set", which the API takes as a clear. */
function numberOrNull(value: string): number | null {
  const text = value.trim();
  return text === '' ? null : Number(text);
}

/** One account's name, provider, currency, interest and, for an ISA, kind. Only changed fields are sent. */
function AccountFields(props: FieldsProps) {
  const { owner, account, onSaved, onCancel, booked, onBooked } = props;
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const [kind, setKind] = useState(storedKind(account));
  const [name, setName] = useState(account.display_name ?? '');
  const [rate, setRate] = useState(account.interest_rate ?? '');
  const [day, setDay] = useState(account.interest_day ?? '');
  const providerList = useProviders();
  const provider = useProviderChoice(providerList.providers, account.provider_id);
  const money = useCurrencyFields(account);
  const [error, setError] = useState<string | null>(null);
  const [interestNote, setInterestNote] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const isIsa = baseAccountType(account.account_type) === 'isa';
  const kindChanged = kind !== storedKind(account);
  const nameChanged = name.trim() !== (account.display_name ?? '').trim();
  const rateChanged = rate.trim() !== (account.interest_rate ?? '');
  const dayChanged = day.trim() !== (account.interest_day ?? '');
  // Rates are percents up to 25, days are whole days 1-28 (see backend
  // interest/accrual.py): validated here so a typo is not a round trip.
  const rateInvalid =
    rate.trim() !== '' &&
    (!Number.isFinite(Number(rate)) || Number(rate) <= 0 || Number(rate) > 25);
  const dayInvalid =
    day.trim() !== '' && (!/^\d+$/.test(day.trim()) || Number(day) < 1 || Number(day) > 28);
  const interestInvalid = rateInvalid || dayInvalid;
  const interestChanged = rateChanged || dayChanged;

  function describeGeneration(result: InterestGenerationResponse): string {
    if (result.status === 'booked') {
      return t('editAccountForm.interestBooked', {
        amount: `${account.currency ?? 'GBP'} ${(result.amount_minor / 100).toFixed(2)}`,
        period: result.period,
      });
    }
    if (result.status === 'already_booked') {
      return t('editAccountForm.interestAlreadyBooked', { period: result.period });
    }
    return t(SKIP_REASON_KEYS[result.skip_reason ?? ''] ?? 'editAccountForm.interestSkipped', {
      period: result.period,
    });
  }

  async function handleGenerate() {
    setError(null);
    setInterestNote(null);
    setGenerating(true);
    try {
      // A rate typed but not yet saved still applies to this booking, so the
      // owner can see what a new rate would earn before committing to it.
      const typedRate = numberOrNull(rate);
      const result = await generateAccountInterest(owner, account.account_type, {
        ...(typedRate !== null && { rate: typedRate }),
      });
      setInterestNote(describeGeneration(result));
      // Not onSaved: that closes the form and the result with it.
      if (result.status === 'booked') onBooked();
    } catch (err) {
      console.error('Failed to generate interest', err);
      setError(t('editAccountForm.interestFailed'));
    } finally {
      setGenerating(false);
    }
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await updateAccount(owner, account.account_type, {
        ...(kindChanged && kind && { isa_kind: kind }),
        ...(nameChanged && { display_name: name.trim() }),
        ...(rateChanged && { interest_rate: numberOrNull(rate) }),
        ...(dayChanged && { interest_day: numberOrNull(day) }),
        ...(provider.changed && { provider: provider.name }),
        ...money.payload,
      });
      if (provider.changed) notifyProvidersChanged();
      onSaved();
    } catch (err) {
      console.error('Failed to update account', err);
      const status = (err as { status?: number } | undefined)?.status;
      setError(t(errorKey(status, money.changed)));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3">
      {error && (
        <div
          role="alert"
          aria-live="assertive"
          className="text-sm text-red-500"
        >
          {error}
        </div>
      )}
      {isIsa && (
        <div>
          <label
            htmlFor="edit-account-isa-kind"
            className="mb-1 block text-sm text-gray-300"
          >
            {t('addAccountForm.isaKind')}
          </label>
          <select
            id="edit-account-isa-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as IsaKind | '')}
            disabled={offeredIsaKinds(storedKind(account)).length === 1}
            className={FIELD_CLASS}
          >
            {!storedKind(account) && (
              <option value="">{t('editAccountForm.isaKindUnset')}</option>
            )}
            {offeredIsaKinds(storedKind(account)).map((option) => (
              <option key={option} value={option}>
                {t(`addAccountForm.isaKinds.${option}`)}
              </option>
            ))}
          </select>
          {offeredIsaKinds(storedKind(account)).length === 1 && (
            <p className="mt-1 text-xs text-gray-400">
              {t('accountManagement.cashOnlyNotice')}
            </p>
          )}
        </div>
      )}
      <div>
        <label
          htmlFor="edit-account-name"
          className="mb-1 block text-sm text-gray-300"
        >
          {t('addAccountForm.displayName')}
        </label>
        <input
          id="edit-account-name"
          type="text"
          value={name}
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('addAccountForm.displayNamePlaceholder')}
          className={FIELD_CLASS}
        />
      </div>
      <ProviderField idPrefix="edit-account" list={providerList} choice={provider} />
      <CurrencySection account={account} fields={money} />
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor="edit-account-interest-rate"
            className="mb-1 block text-sm text-gray-300"
          >
            {t('editAccountForm.interestRate')}
          </label>
          <input
            id="edit-account-interest-rate"
            type="number"
            inputMode="decimal"
            min={0}
            max={25}
            step="0.01"
            value={rate}
            onChange={(e) => setRate(e.target.value)}
            aria-invalid={rateInvalid}
            placeholder="0.00"
            className={FIELD_CLASS}
          />
          <p className="mt-1 text-xs text-gray-400">
            {t('editAccountForm.interestRateHint')}
          </p>
        </div>
        <div>
          <label
            htmlFor="edit-account-interest-day"
            className="mb-1 block text-sm text-gray-300"
          >
            {t('editAccountForm.interestDay')}
          </label>
          <input
            id="edit-account-interest-day"
            type="number"
            inputMode="numeric"
            min={1}
            max={28}
            step={1}
            value={day}
            onChange={(e) => setDay(e.target.value)}
            aria-invalid={dayInvalid}
            placeholder="1"
            className={FIELD_CLASS}
          />
          <p className="mt-1 text-xs text-gray-400">
            {t('editAccountForm.interestDayHint')}
          </p>
        </div>
      </div>
      {interestInvalid && (
        <p role="alert" className="text-sm text-red-500">
          {t('editAccountForm.interestInvalid')}
        </p>
      )}
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={
            submitting ||
            demoReadOnly ||
            !(kindChanged || nameChanged || provider.changed || interestChanged || money.changed) ||
            interestInvalid ||
            money.invalid
          }
          title={reason()}
          className="rounded bg-blue-600 px-3 py-1 text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-60"
        >
          {submitting ? t('editAccountForm.saving') : t('editAccountForm.save')}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="rounded border border-gray-700 px-3 py-1 text-white hover:border-gray-500 hover:bg-gray-800"
        >
          {t(booked ? 'common.close' : 'common.cancel')}
        </button>
      </div>
      {isSterling(accountCurrency(account)) ? (
        <div className="space-y-2 border-t border-[var(--surface-card-border)] pt-3">
          <p className="text-sm text-gray-400">
            {t('editAccountForm.interestGenerateHint')}
          </p>
          <button
            type="button"
            onClick={handleGenerate}
            disabled={
              generating ||
              demoReadOnly ||
              interestInvalid ||
              !(rate.trim() !== '' || account.interest_rate)
            }
            title={reason()}
            className="rounded border border-gray-700 px-3 py-1 text-white hover:border-gray-500 hover:bg-gray-800 disabled:opacity-60"
          >
            {generating
              ? t('editAccountForm.interestGenerating')
              : t('editAccountForm.interestGenerate')}
          </button>
          {interestNote && (
            <p role="status" className="text-sm text-gray-300">
              {interestNote}
            </p>
          )}
        </div>
      ) : (
        <p className="border-t border-[var(--surface-card-border)] pt-3 text-sm text-gray-400">
          {t('accountCurrency.noInterestBooking')}
        </p>
      )}
    </form>
  );
}

type Props = {
  owner: string;
  accounts: Account[];
  defaultAccount?: string | null;
  onSaved: () => void;
  onCancel: () => void;
};

/** Set or change an existing account's name and ISA kind (#11559). */
export function EditAccountForm({
  owner,
  accounts,
  defaultAccount,
  onSaved,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState(defaultAccount ?? '');
  // A booking changed the ledger: closing the form must then refresh the page.
  const [booked, setBooked] = useState(false);
  const account =
    accounts.find((item) => item.account_type === chosen) ?? accounts[0];
  if (!account) return null;

  return (
    <div className="space-y-3 rounded-lg border border-[var(--surface-card-border)] bg-black/20 p-4">
      <div>
        <label
          htmlFor="edit-account-id"
          className="mb-1 block text-sm text-gray-300"
        >
          {t('editAccountForm.account')}
        </label>
        <select
          id="edit-account-id"
          value={account.account_type}
          onChange={(e) => setChosen(e.target.value)}
          className={FIELD_CLASS}
        >
          {accounts.map((item) => (
            <option key={item.account_type} value={item.account_type}>
              {accountLabel(item)}
            </option>
          ))}
        </select>
      </div>
      <AccountFields
        key={account.account_type}
        owner={owner}
        account={account}
        onSaved={onSaved}
        onCancel={booked ? onSaved : onCancel}
        booked={booked}
        onBooked={() => setBooked(true)}
      />
    </div>
  );
}

export default EditAccountForm;
