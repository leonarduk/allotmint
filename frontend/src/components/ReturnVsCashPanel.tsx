import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { getReturnComparison } from "../api";
import { percent } from "../lib/money";
import { riskPeriodDays } from "../lib/performanceTabs";

interface Props {
  owner: string;
  /** The page's chosen period; the CAGR needs at least a year (see riskPeriodDays). */
  days: number;
}

/**
 * Portfolio CAGR beside the recorded cash rate for one owner. It was the
 * standalone /returns/compare page, which nothing linked to (#12205).
 */
export default function ReturnVsCashPanel({ owner, days }: Props) {
  const { t } = useTranslation();
  const [cagr, setCagr] = useState<number | null>(null);
  const [cashApy, setCashApy] = useState<number | null>(null);
  const periodDays = riskPeriodDays(days);

  useEffect(() => {
    let cancelled = false;
    getReturnComparison(owner, periodDays)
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
  }, [owner, periodDays]);

  // The CAGR window can be longer than the page's period (a year at least).
  const heading = t("returnComparison.heading", {
    period: `${Math.round(periodDays / 365)}Y`,
  });

  return (
    <section className="mt-4" aria-label={heading}>
      <h2>{heading}</h2>
      <ul>
        <li>
          {t("returnComparison.portfolioCagr", {
            value: percent(cagr != null ? cagr * 100 : null),
          })}
          <p className="text-sm">{t("returnComparison.cagrBasis")}</p>
        </li>
        {cashApy != null && (
          <li>{t("returnComparison.cashApy", { value: percent(cashApy * 100) })}</li>
        )}
      </ul>
    </section>
  );
}
