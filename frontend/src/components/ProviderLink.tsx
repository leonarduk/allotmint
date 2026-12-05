import { useTranslation } from "react-i18next";

import { useProviders } from "../hooks/useProviders";
import { ProviderName } from "./ProviderName";

type Props = { providerId?: string | null; className?: string };

/** "Provider: name" for an account; nothing for one without a known provider (#11643). */
export function ProviderLink({ providerId, className }: Props) {
  const { t } = useTranslation();
  const { providers } = useProviders(Boolean(providerId));
  const provider = providers.find((entry) => entry.id === providerId);
  if (!provider) return null;
  return (
    <span className={className}>
      {t("providers.label")}: <ProviderName provider={provider} />
    </span>
  );
}
