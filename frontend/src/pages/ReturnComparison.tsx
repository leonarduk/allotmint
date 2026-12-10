import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import { getOwners, getReturnComparison } from "../api";
import { useFetch } from "../hooks/useFetch";
import { percent } from "../lib/money";
import { createOwnerDisplayLookup, getOwnerDisplayName } from "../utils/owners";

const OPTIONS = [
  { label: "1Y", days: 365 },
  { label: "3Y", days: 365 * 3 },
  { label: "5Y", days: 365 * 5 },
];

export default function ReturnComparison() {
  const { t } = useTranslation();
  const [searchParams] = useSearchParams();
  const owner = searchParams.get("owner") || "";
  const [days, setDays] = useState(365);
  const [cagr, setCagr] = useState<number | null>(null);
  const [cashApy, setCashApy] = useState<number | null>(null);
  // A failed lookup leaves the heading on the owner id.
  const { data: owners } = useFetch(getOwners, []);
  const ownerName = owner
    ? getOwnerDisplayName(createOwnerDisplayLookup(owners ?? []), owner)
    : "";

  useEffect(() => {
    if (!owner) {
      setCagr(null);
      setCashApy(null);
      return;
    }

    let cancelled = false;
    getReturnComparison(owner, days)
      .then((res) => {
        if (cancelled) return;
        setCagr(res.cagr);
        setCashApy(res.cash_apy);
      })
      .catch(() => {
        if (cancelled) return;
        setCagr(null);
        setCashApy(null);
      });

    return () => {
      cancelled = true;
    };
  }, [owner, days]);

  return (
    <div className="p-4">
      <h1>{t("returnComparison.title", { owner: ownerName })}</h1>
      <label className="block mb-4">
        {t("returnComparison.timeframe")}
        <select
          className="ml-2"
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
        >
          {OPTIONS.map((o) => (
            <option key={o.days} value={o.days}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      <ul>
        <li>
          {t("returnComparison.portfolioCagr", { value: percent(cagr != null ? cagr * 100 : null) })}
          <p className="text-sm">{t("returnComparison.cagrBasis")}</p>
        </li>
        <li>{t("returnComparison.cashApy", { value: percent(cashApy != null ? cashApy * 100 : null) })}</li>
      </ul>
    </div>
  );
}
