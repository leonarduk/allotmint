import { useTranslation } from "react-i18next";

import { NEW_PROVIDER, type ProviderChoice } from "../hooks/useProviderChoice";
import type { ProviderList } from "../hooks/useProviders";
import { FIELD_CLASS, PROVIDER_NAME_MAX_LENGTH } from "./accountFormFields";

type Props = { idPrefix: string; list: ProviderList; choice: ProviderChoice };

/** Choose one of the shared providers for an account, or name a new one (#11643). */
export function ProviderField({ idPrefix, list, choice }: Props) {
  const { t } = useTranslation();
  return (
    <>
      <div>
        <label htmlFor={`${idPrefix}-provider`} className="mb-1 block text-sm text-gray-300">
          {t("providers.field")}
        </label>
        <select
          id={`${idPrefix}-provider`}
          value={choice.selected}
          onChange={(event) => choice.select(event.target.value)}
          className={FIELD_CLASS}
        >
          <option value="">{t("providers.none")}</option>
          {list.providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name}
            </option>
          ))}
          <option value={NEW_PROVIDER}>{t("providers.new")}</option>
        </select>
        {list.failed && <p className="mt-1 text-xs text-red-400">{t("providers.loadFailed")}</p>}
      </div>
      {choice.selected === NEW_PROVIDER && (
        <div>
          <label htmlFor={`${idPrefix}-new-provider`} className="mb-1 block text-sm text-gray-300">
            {t("providers.name")}
          </label>
          <input
            id={`${idPrefix}-new-provider`}
            type="text"
            value={choice.newName}
            maxLength={PROVIDER_NAME_MAX_LENGTH}
            onChange={(event) => choice.typeName(event.target.value)}
            className={FIELD_CLASS}
          />
        </div>
      )}
    </>
  );
}
