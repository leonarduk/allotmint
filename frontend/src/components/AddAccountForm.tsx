import { useState } from "react";
import type { FormEvent } from "react";
import { useTranslation } from "react-i18next";
import { createAccount } from "../api";
import type { IsaKind } from "../types";
import { useDemoReadOnly } from "../hooks/useDemoReadOnly";
import { DISPLAY_NAME_MAX_LENGTH, FIELD_CLASS, ISA_KINDS, isIsaType } from "./accountFormFields";
import { CurrencyField } from "./CurrencyField";
import { InterestFields } from "./InterestFields";
import { interestValidity, numberOrNull } from "./interestValidation";
import { ProviderField } from "./ProviderField";
import { notifyProvidersChanged, useProviders } from "../hooks/useProviders";
import { useProviderChoice } from "../hooks/useProviderChoice";

const ACCOUNT_TYPES = ["isa", "sipp", "brokerage", "savings"] as const;
const ACCOUNT_TYPE_PATTERN = /^[a-z0-9_-]+$/;

type IsaFieldsProps = {
  kind: IsaKind;
  name: string;
  onKindChange: (kind: IsaKind) => void;
  onNameChange: (name: string) => void;
};

/** Which sort of ISA this is, and what to call it. An owner may hold several. */
function IsaFields({ kind, name, onKindChange, onNameChange }: IsaFieldsProps) {
  const { t } = useTranslation();
  return (
    <>
      <div>
        <label htmlFor="add-account-isa-kind" className="mb-1 block text-sm text-gray-300">
          {t("addAccountForm.isaKind")}
        </label>
        <select
          id="add-account-isa-kind"
          value={kind}
          onChange={(e) => onKindChange(e.target.value as IsaKind)}
          className={FIELD_CLASS}
        >
          {ISA_KINDS.map((option) => (
            <option key={option} value={option}>
              {t(`addAccountForm.isaKinds.${option}`)}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="add-account-name" className="mb-1 block text-sm text-gray-300">
          {t("addAccountForm.displayName")}
        </label>
        <input
          id="add-account-name"
          type="text"
          value={name}
          maxLength={DISPLAY_NAME_MAX_LENGTH}
          onChange={(e) => onNameChange(e.target.value)}
          placeholder={t("addAccountForm.displayNamePlaceholder")}
          className={FIELD_CLASS}
        />
      </div>
    </>
  );
}

type Props = {
  owner: string;
  onCreated: (accountType: string) => void;
  onCancel?: () => void;
};

export function AddAccountForm({ owner, onCreated, onCancel }: Props) {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const [accountType, setAccountType] = useState<string>(ACCOUNT_TYPES[0]);
  const [customType, setCustomType] = useState("");
  const [currency, setCurrency] = useState("GBP");
  const [isaKind, setIsaKind] = useState<IsaKind>(ISA_KINDS[0]);
  const [displayName, setDisplayName] = useState("");
  const providerList = useProviders();
  const provider = useProviderChoice(providerList.providers);
  const [rate, setRate] = useState("");
  const [day, setDay] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const isCustom = accountType === "other";
  const resolvedType = (isCustom ? customType : accountType).trim().toLowerCase();
  const isIsa = resolvedType === "isa";
  const sterlingOnly = isIsaType(resolvedType);
  const interestInvalid = interestValidity(rate, day).invalid;

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Enter in a field can submit even with the button disabled; NaN would serialise as null.
    if (interestInvalid) return;

    if (!resolvedType) {
      setError(t("addAccountForm.typeRequired"));
      return;
    }
    if (!ACCOUNT_TYPE_PATTERN.test(resolvedType)) {
      setError(t("addAccountForm.typeInvalidChars"));
      return;
    }

    setError(null);
    setSubmitting(true);
    try {
      const result = await createAccount({
        owner,
        account_type: resolvedType,
        currency: sterlingOnly ? "GBP" : currency,
        ...(isIsa && { isa_kind: isaKind, display_name: displayName.trim() || undefined }),
        ...(provider.name && { provider: provider.name }),
        ...(rate.trim() !== "" && { interest_rate: numberOrNull(rate) }),
        ...(day.trim() !== "" && { interest_day: numberOrNull(day) }),
      });
      if (provider.name) notifyProvidersChanged();
      onCreated(result.account);
    } catch (err) {
      const status = (err as { status?: number } | undefined)?.status;
      if (status === 409) {
        setError(t("addAccountForm.alreadyExists", { type: resolvedType }));
      } else if (status === 422 && isIsa) {
        setError(t("addAccountForm.nameTaken"));
      } else if (status === 400) {
        setError(t("addAccountForm.typeNotValid"));
      } else {
        setError(t("addAccountForm.createFailed"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-3 rounded-lg border border-[var(--surface-card-border)] bg-black/20 p-4">
      {error && (
        <div role="alert" aria-live="assertive" className="text-sm text-red-500">
          {error}
        </div>
      )}
      <div>
        <label htmlFor="add-account-type" className="mb-1 block text-sm text-gray-300">
          {t("addAccountForm.accountType")}
        </label>
        <select
          id="add-account-type"
          value={accountType}
          onChange={(e) => setAccountType(e.target.value)}
          className="w-full rounded border border-gray-700 bg-gray-800 p-2 text-white"
        >
          {ACCOUNT_TYPES.map((type) => (
            <option key={type} value={type}>
              {type.toUpperCase()}
            </option>
          ))}
          <option value="other">{t("addAccountForm.other")}</option>
        </select>
      </div>
      {isCustom && (
        <div>
          <label htmlFor="add-account-custom-type" className="mb-1 block text-sm text-gray-300">
            {t("addAccountForm.customType")}
          </label>
          <input
            id="add-account-custom-type"
            type="text"
            value={customType}
            onChange={(e) => setCustomType(e.target.value)}
            placeholder={t("addAccountForm.customTypePlaceholder")}
            className="w-full rounded border border-gray-700 bg-gray-800 p-2 text-white"
          />
        </div>
      )}
      {isIsa && (
        <IsaFields kind={isaKind} name={displayName} onKindChange={setIsaKind} onNameChange={setDisplayName} />
      )}
      <ProviderField idPrefix="add-account" list={providerList} choice={provider} />
      <CurrencyField
        id="add-account-currency"
        value={sterlingOnly ? "GBP" : currency}
        onChange={setCurrency}
        lockedReason={sterlingOnly ? t("accountCurrency.isaSterling") : undefined}
      />
      <InterestFields idPrefix="add-account" rate={rate} day={day} onRateChange={setRate} onDayChange={setDay} />
      <div className="flex gap-2">
        <button
          type="submit"
          disabled={submitting || demoReadOnly || interestInvalid}
          title={reason()}
          className="rounded bg-blue-600 px-3 py-1 text-white hover:bg-blue-500 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-60"
        >
          {submitting ? t("addAccountForm.creating") : t("addAccountForm.addAccount")}
        </button>
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            className="rounded border border-gray-700 px-3 py-1 text-white hover:border-gray-500 hover:bg-gray-800"
          >
            {t("common.cancel")}
          </button>
        )}
      </div>
    </form>
  );
}

export default AddAccountForm;
