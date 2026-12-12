import type { ChangeEventHandler } from "react";
import { useTranslation } from "react-i18next";
import type { OwnerSummary } from "@/types";
import { Selector } from "@/components/Selector";
import { getOwnerDisplayName } from "@/utils/owners";
import type { TradeSideFilter } from "./transactionTable";

interface TransactionsFiltersProps {
  owner: string;
  account: string;
  start: string;
  end: string;
  owners: OwnerSummary[];
  ownerLookup: Map<string, string>;
  accountOptions: { value: string; label: string }[];
  ownerLabel: string;
  startLabel: string;
  endLabel: string;
  onOwnerChange: ChangeEventHandler<HTMLSelectElement>;
  onAccountChange: ChangeEventHandler<HTMLSelectElement>;
  onStartChange: ChangeEventHandler<HTMLInputElement>;
  onEndChange: ChangeEventHandler<HTMLInputElement>;
  side: TradeSideFilter;
  /** Every type in the loaded rows, as filter values. */
  typeOptions: string[];
  onSideChange: ChangeEventHandler<HTMLSelectElement>;
  ticker: string;
  onTickerChange: ChangeEventHandler<HTMLInputElement>;
  text: string;
  onTextChange: ChangeEventHandler<HTMLInputElement>;
}

export function TransactionsFilters({
  owner,
  account,
  start,
  end,
  owners,
  ownerLookup,
  accountOptions,
  ownerLabel,
  startLabel,
  endLabel,
  onOwnerChange,
  onAccountChange,
  onStartChange,
  onEndChange,
  side,
  typeOptions,
  onSideChange,
  ticker,
  onTickerChange,
  text,
  onTextChange,
}: TransactionsFiltersProps) {
  const { t } = useTranslation();
  return (
    <div style={{ marginBottom: "1rem" }}>
      <Selector
        label={ownerLabel}
        value={owner}
        onChange={onOwnerChange}
        options={[
          { value: "", label: t("owner.all") },
          ...owners.map((entry) => ({
            value: entry.owner,
            label: getOwnerDisplayName(ownerLookup, entry.owner, entry.owner),
          })),
        ]}
      />
      <Selector
        label={t("transactionsFilters.account")}
        value={account}
        onChange={onAccountChange}
        options={[
          { value: "", label: t("transactionsFilters.all") },
          ...accountOptions,
        ]}
      />
      <Selector
        label={t("transactionsFilters.side")}
        value={side}
        onChange={onSideChange}
        options={[
          { value: "", label: t("transactionsFilters.all") },
          ...typeOptions.map((type) => ({
            value: type,
            label:
              type === "BUY"
                ? t("transactionsFilters.buy")
                : type === "SELL"
                  ? t("transactionsFilters.sell")
                  : type,
          })),
        ]}
      />
      <label style={{ marginLeft: "0.5rem" }}>
        {t("transactionsFilters.ticker")}:{" "}
        <input type="search" value={ticker} onChange={onTickerChange} />
      </label>
      <label style={{ marginLeft: "0.5rem" }}>
        {t("transactionsFilters.text")}:{" "}
        <input type="search" value={text} onChange={onTextChange} />
      </label>
      <label style={{ marginLeft: "0.5rem" }}>
        {startLabel}: <input type="date" value={start} onChange={onStartChange} />
      </label>
      <label style={{ marginLeft: "0.5rem" }}>
        {endLabel}: <input type="date" value={end} onChange={onEndChange} />
      </label>
    </div>
  );
}
