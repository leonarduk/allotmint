import { useTranslation } from "react-i18next";
import type { OwnerSummary } from "../types";

/** "Viewing: name" cue so the reader can see whose figures a page shows (#11735). */
export function ViewingOwner({
  owners,
  owner,
}: {
  owners: OwnerSummary[];
  owner: string;
}) {
  const { t } = useTranslation();
  if (!owner) return null;
  const match = owners.find((o) => o.owner === owner);
  const name = match?.full_name?.trim() || owner;
  return (
    <p className="text-sm font-medium" data-testid="viewing-owner">
      {t("owner.viewing", { name })}
    </p>
  );
}
