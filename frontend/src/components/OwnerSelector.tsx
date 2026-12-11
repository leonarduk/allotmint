import type { OwnerSummary } from "../types";
import { rememberOwner } from "../utils/owners";
import { Selector } from "./Selector";
import { useTranslation } from "react-i18next";
import { useCallback, memo } from "react";
import type { ChangeEventHandler } from "react";

type Props = {
  owners: OwnerSummary[];
  selected: string;
  onSelect: (owner: string) => void;
  /** Adds an "All owners" choice with this value, for pages that can total them. */
  allValue?: string;
};

export const OwnerSelector = memo(function OwnerSelector({
  owners,
  selected,
  onSelect,
  allValue,
}: Props) {
  const { t } = useTranslation();
  const handleChange = useCallback<ChangeEventHandler<HTMLSelectElement>>(
    (e) => {
      rememberOwner(owners, e.target.value);
      onSelect(e.target.value);
    },
    [owners, onSelect],
  );

  return (
    <Selector
      label={t("owner.label")}
      value={selected}
      onChange={handleChange}
      options={[
        ...(allValue === undefined ? [] : [{ value: allValue, label: t("owner.all") }]),
        ...owners.map((o) => ({
          value: o.owner,
          label: o.full_name?.trim() ? o.full_name : o.owner,
        })),
      ]}
    />
  );
});

