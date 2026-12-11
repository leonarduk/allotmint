import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
} from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getAllowances, getOwners, getPortfolio, harvestTax } from "../api";
import EmptyState from "../components/EmptyState";
import { ViewingOwner } from "../components/ViewingOwner";
import i18n from "../i18n";
import { useRoute } from "../RouteContext";
import type { Holding, OwnerSummary, Portfolio } from "../types";
import { rememberOwner, sanitizeOwners } from "../utils/owners";
import { useDefaultOwner } from "../hooks/useDefaultOwner";
import { isTaxShelteredAccount } from "../utils/accountTypes";
import LoadingStatus from "../components/skeletons/LoadingStatus";
import TableSkeleton from "../components/skeletons/TableSkeleton";
import { AccountLink } from "../components/AccountLink";
import AllowanceWorking from "../components/AllowanceWorking";
import HowWorkedOut from "../components/HowWorkedOut";
import { allowanceTotals, type AllowanceMap } from "../utils/allowanceTotals";

type Trade = {
  ticker: string;
  loss: number;
};

type Position = {
  ticker: string;
  basis: number;
  price: number;
};

type HarvestCandidate = {
  id: string;
  ticker: string;
  name: string;
  account: string;
  accountName?: string | null;
  units: number;
  basisPerUnit: number;
  latestPrice: number;
  costBasis: number;
  marketValue: number;
  lossValue: number;
  lossPct: number;
};

type AllowanceResponse = {
  owner: string;
  tax_year: string;
  tax_year_end?: string;
  days_left?: number;
  planned_pension?: {
    /** Where the plan comes from: a saved schedule, or the Pension Forecast settings (#11888). */
    source?: "schedule" | "forecast";
    planned_to_date_gbp?: number;
    planned_tax_year_gbp?: number;
    recorded_gbp?: number | null;
    unreadable?: boolean;
  } | null;
  allowances: AllowanceMap;
};

function useOwnersList() {
  const [owners, setOwners] = useState<OwnerSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    setLoading(true);
    setError(null);
    getOwners()
      .then((response) => {
        if (!isMounted) return;
        setOwners(sanitizeOwners(response));
      })
      .catch(() => {
        if (!isMounted) return;
        setOwners([]);
        setError(i18n.t("taxTools.loadOwnersFailed"));
      })
      .finally(() => {
        if (!isMounted) return;
        setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, []);

  return { owners, loading, error } as const;
}

function InputField({
  placeholder,
  type = "text",
  value,
  onChange,
}: {
  placeholder: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <input
      placeholder={placeholder}
      type={type}
      className="rounded border px-2 py-1"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

function useHarvestForm() {
  const [form, setForm] = useState({
    ticker: "",
    basis: "",
    price: "",
  });

  const updateField = useCallback(
    (field: keyof typeof form) => (value: string) => {
      setForm((prev) => ({ ...prev, [field]: value }));
    },
    [],
  );

  const position = useMemo<Position | null>(() => {
    const basis = parseFloat(form.basis);
    const price = parseFloat(form.price);

    if (!form.ticker || Number.isNaN(basis) || Number.isNaN(price)) {
      return null;
    }

    return {
      ticker: form.ticker,
      basis,
      price,
    };
  }, [form]);

  return {
    form,
    updateField,
    position,
  } as const;
}

function formatPercent(value: number) {
  return `${value.toFixed(2)}%`;
}

/**
 * Total cost to compare against market value. Prefer the effective cost basis,
 * which is what the backend computes gain_gbp from -- the raw cost_basis_gbp can
 * be 0 when the real cost only lives in effective_cost_basis_gbp (#10760).
 * A non-positive cost is treated as unknown.
 */
function holdingTotalCost(holding: Holding): number | null {
  const candidates = [holding.effective_cost_basis_gbp, holding.cost_basis_gbp];
  return candidates.find((cost): cost is number => cost != null && cost > 0) ?? null;
}

function buildCandidateId(account: string, holding: Holding, index: number) {
  return `${account}-${holding.ticker}-${holding.acquired_date ?? index}`;
}

/** A holding's market value, cost and gain; null when any of them is unknown. */
function holdingGain(holding: Holding) {
  if (!holding.units || holding.units <= 0) return null;
  const totalCost = holdingTotalCost(holding);
  const marketValue =
    holding.market_value_gbp ??
    (holding.current_price_gbp != null
      ? holding.current_price_gbp * holding.units
      : null);
  if (totalCost == null || marketValue == null) return null;
  const gain = holding.gain_gbp ?? marketValue - totalCost;
  return { units: holding.units, totalCost, marketValue, gain };
}

function useHarvestCandidates(owner?: string) {
  const [portfolio, setPortfolio] = useState<Portfolio | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    if (!owner) {
      setPortfolio(null);
      setLoading(false);
      setError(null);
      return () => {
        isMounted = false;
      };
    }

    setLoading(true);
    setError(null);
    getPortfolio(owner)
      .then((data) => {
        if (!isMounted) return;
        setPortfolio(data);
      })
      .catch(() => {
        if (!isMounted) return;
        setError(i18n.t("taxTools.loadPortfolioFailed"));
        setPortfolio(null);
      })
      .finally(() => {
        if (!isMounted) return;
        setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [owner]);

  // True when the owner has accounts but every one is an ISA/SIPP-style
  // wrapper, so there is nothing a CGT loss harvest could apply to.
  const allSheltered = useMemo(
    () =>
      !!portfolio &&
      portfolio.accounts.length > 0 &&
      portfolio.accounts.every((account) =>
        isTaxShelteredAccount(account.account_type),
      ),
    [portfolio],
  );

  // Losses that exist but cannot be harvested, so an empty list can say why.
  const shelteredLosses = useMemo(
    () =>
      !!portfolio &&
      portfolio.accounts.some(
        (account) =>
          isTaxShelteredAccount(account.account_type) &&
          account.holdings.some((h) => (holdingGain(h)?.gain ?? 0) < 0),
      ),
    [portfolio],
  );

  const candidates = useMemo<HarvestCandidate[]>(() => {
    if (!portfolio) return [];

    const flattened: HarvestCandidate[] = [];

    portfolio.accounts.forEach((account) => {
      if (isTaxShelteredAccount(account.account_type)) {
        return;
      }
      account.holdings.forEach((holding, index) => {
        const figures = holdingGain(holding);
        if (!figures || figures.gain >= 0) {
          return;
        }
        const { units, totalCost, marketValue, gain } = figures;

        const basisPerUnit = totalCost / units;
        const latestPrice = holding.current_price_gbp ?? marketValue / units;
        const lossValue = Math.abs(gain);
        const lossPct = (lossValue / totalCost) * 100;

        flattened.push({
          id: buildCandidateId(account.account_type, holding, index),
          ticker: holding.ticker,
          name: holding.name,
          account: account.account_type,
          accountName: account.display_name,
          units,
          basisPerUnit,
          latestPrice,
          costBasis: totalCost,
          marketValue,
          lossValue,
          lossPct,
        });
      });
    });

    return flattened.sort((a, b) => b.lossValue - a.lossValue);
  }, [portfolio]);

  return {
    candidates,
    allSheltered,
    shelteredLosses,
    loading,
    error,
  } as const;
}

function TaxHarvestSection() {
  const { t } = useTranslation();
  const { selectedOwner } = useRoute();
  const { form, updateField, position: manualPosition } = useHarvestForm();
  const {
    candidates,
    allSheltered,
    shelteredLosses,
    loading: candidatesLoading,
    error: candidateError,
  } = useHarvestCandidates(selectedOwner);
  const [trades, setTrades] = useState<Trade[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [threshold, setThreshold] = useState(0);
  const [advanced, setAdvanced] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  useEffect(() => {
    setSelectedIds([]);
    setTrades(null);
    setError(null);
  }, [selectedOwner]);

  const selectedCandidates = useMemo(
    () =>
      candidates.filter((candidate) => selectedIds.includes(candidate.id)),
    [candidates, selectedIds],
  );

  const manualPositionPayload = useMemo(() => {
    if (!advanced) return null;
    return manualPosition;
  }, [advanced, manualPosition]);

  const handleHarvest = useCallback(async () => {
    const manualPositions: Position[] = manualPositionPayload
      ? [manualPositionPayload]
      : [];
    const candidatePositions = selectedCandidates.map((candidate) => ({
      ticker: candidate.ticker,
      basis: candidate.basisPerUnit,
      price: candidate.latestPrice,
    }));

    const positions = [...candidatePositions, ...manualPositions];

    if (positions.length === 0) {
      setError(t("taxTools.selectPositionError"));
      return;
    }

    setIsLoading(true);
    try {
      const response = await harvestTax(positions, threshold);
      setTrades(response.trades);
      setError(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      setTrades(null);
    } finally {
      setIsLoading(false);
    }
  }, [manualPositionPayload, selectedCandidates, threshold, t]);

  useEffect(() => {
    if (!candidateError) return;
    setError(candidateError);
  }, [candidateError]);

  const totalLoss = useMemo(
    () =>
      trades?.reduce(
        (acc, trade) => acc + (typeof trade.loss === "number" ? trade.loss : 0),
        0,
      ) ?? 0,
    [trades],
  );

  const toggleSelection = useCallback((id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((current) => current !== id) : [...prev, id],
    );
  }, []);

  const anySelection = selectedCandidates.length > 0 || !!manualPositionPayload;

  useEffect(() => {
    if (
      error &&
      error === t("taxTools.selectPositionError") &&
      anySelection
    ) {
      setError(null);
    }
  }, [anySelection, error, t]);

  return (
    <section aria-labelledby="tax-harvest-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="tax-harvest-heading" className="text-xl md:text-2xl">
          {t("taxTools.harvest.title")}
        </h2>
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t("taxTools.harvest.description")}
        </p>
      </div>
      {!selectedOwner && (
        <EmptyState message={t("taxTools.harvest.chooseOwner")} />
      )}
      {selectedOwner && (
        <>
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-2">
              <span className="text-sm font-medium text-[var(--surface-muted-color)]">
                {t("taxTools.harvest.minLossThreshold", { threshold })}
              </span>
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                value={threshold}
                onChange={(event) => setThreshold(Number(event.target.value))}
              />
            </label>
          </div>
          {candidatesLoading ? (
            <div data-testid="candidate-loading">{t("taxTools.harvest.loadingCandidates")}</div>
          ) : candidates.length > 0 ? (
            <div className="relative overflow-x-auto">
              <table className="min-w-full border-collapse border border-[var(--surface-card-border)] text-sm">
                <thead className="bg-[var(--surface-muted-bg)]">
                  <tr>
                    <th className="border p-2 text-left">{t("taxTools.harvest.col.holding")}</th>
                    <th className="border p-2 text-right">{t("taxTools.harvest.col.units")}</th>
                    <th className="border p-2 text-right">{t("taxTools.harvest.col.basisPerUnit")}</th>
                    <th className="border p-2 text-right">{t("taxTools.harvest.col.price")}</th>
                    <th className="border p-2 text-right">{t("taxTools.harvest.col.costBasis")}</th>
                    <th className="border p-2 text-right">{t("taxTools.harvest.col.marketValue")}</th>
                    <th className="border p-2 text-right">{t("taxTools.harvest.col.loss")}</th>
                  </tr>
                </thead>
                <tbody>
                  {candidates.map((candidate) => {
                    const isChecked = selectedIds.includes(candidate.id);
                    return (
                      <tr key={candidate.id} className={isChecked ? "bg-amber-50" : undefined}>
                        <td className="border p-2 align-top">
                          <label className="flex flex-col gap-1">
                            <span className="flex items-center gap-2">
                              <input
                                type="checkbox"
                                checked={isChecked}
                                onChange={() => toggleSelection(candidate.id)}
                              />
                              <span className="font-medium">{candidate.ticker}</span>
                            </span>
                            <span className="text-xs text-[var(--surface-muted-color)]">
                              {candidate.name} ·{" "}
                              <AccountLink owner={selectedOwner} account={candidate.account}>
                                {candidate.accountName || candidate.account.toUpperCase()}
                              </AccountLink>
                            </span>
                          </label>
                        </td>
                        <td className="border p-2 text-right">{candidate.units.toLocaleString()}</td>
                        <td className="border p-2 text-right">{currencyFormatter.format(candidate.basisPerUnit)}</td>
                        <td className="border p-2 text-right">{currencyFormatter.format(candidate.latestPrice)}</td>
                        <td className="border p-2 text-right">{currencyFormatter.format(candidate.costBasis)}</td>
                        <td className="border p-2 text-right">{currencyFormatter.format(candidate.marketValue)}</td>
                        <td className="border p-2 text-right text-red-600">
                          -{currencyFormatter.format(candidate.lossValue)}
                          <div className="text-xs">-{formatPercent(candidate.lossPct)}</div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : allSheltered ? (
            <EmptyState message={t("taxTools.harvest.allSheltered")} />
          ) : (
            <EmptyState
              message={t(
                shelteredLosses
                  ? "taxTools.harvest.shelteredLossesOnly"
                  : "taxTools.harvest.noCandidates",
              )}
            />
          )}
          <div className="flex items-center gap-2">
            <input
              id="harvest-advanced-toggle"
              type="checkbox"
              checked={advanced}
              onChange={(event) => setAdvanced(event.target.checked)}
            />
            <label htmlFor="harvest-advanced-toggle" className="text-sm">
              {t("taxTools.harvest.advancedToggle")}
            </label>
          </div>
          {advanced && (
            <div className="grid max-w-xl grid-cols-1 gap-2 sm:grid-cols-2">
              <InputField
                placeholder={t("common.ticker")}
                value={form.ticker}
                onChange={updateField("ticker")}
              />
              <InputField
                placeholder={t("taxTools.harvest.basis")}
                type="number"
                value={form.basis}
                onChange={updateField("basis")}
              />
              <InputField
                placeholder={t("taxTools.harvest.col.price")}
                type="number"
                value={form.price}
                onChange={updateField("price")}
              />
            </div>
          )}
        </>
      )}
      <button
        type="button"
        className="w-fit rounded border px-4 py-2"
        onClick={handleHarvest}
        disabled={isLoading || !selectedOwner}
      >
        {t("taxTools.harvest.run")}
      </button>
      {isLoading && (
        <LoadingStatus label={t("app.loading")}>
          <div data-testid="spinner" className="h-4 w-24 bg-gray-700 rounded animate-pulse" />
        </LoadingStatus>
      )}
      {error && <p className="text-red-500">{error}</p>}
      {trades && trades.length > 0 && (
        <div className="rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-4 text-sm" data-testid="harvest-results">
          <p className="font-medium">{t("taxTools.harvest.modeledTrades")}</p>
          <ul className="mt-2 list-disc pl-5">
            {trades.map(({ ticker, loss }, index) => (
              <li key={`${ticker}-${index}`}>
                {t("taxTools.harvest.tradeLoss", { ticker, loss: currencyFormatter.format(loss) })}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[var(--surface-muted-color)]">
            {t("taxTools.harvest.totalModeledLoss", { total: currencyFormatter.format(totalLoss) })}
          </p>
        </div>
      )}
      {trades && trades.length === 0 && <p>{t("taxTools.harvest.noTrades")}</p>}
      {!anySelection && selectedOwner && !isLoading && !candidateError && (
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t("taxTools.harvest.tip")}
        </p>
      )}
    </section>
  );
}

const currencyFormatter = new Intl.NumberFormat(undefined, {
  style: "currency",
  currency: "GBP",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function formatAllowanceValue(value: number) {
  return currencyFormatter.format(value);
}

function TaxAllowancesSection() {
  const { t } = useTranslation();
  const { selectedOwner } = useRoute();
  const [data, setData] = useState<AllowanceResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let isMounted = true;
    if (!selectedOwner) {
      setData(null);
      setError(null);
      setLoading(false);
      return () => {
        isMounted = false;
      };
    }

    setLoading(true);
    getAllowances(selectedOwner)
      .then((response) => {
        if (!isMounted) return;
        setData(response);
        setError(null);
      })
      .catch(() => {
        if (!isMounted) return;
        setError(i18n.t("taxTools.loadAllowancesFailed"));
      })
      .finally(() => {
        if (!isMounted) return;
        setLoading(false);
      });

    return () => {
      isMounted = false;
    };
  }, [selectedOwner]);

  if (!selectedOwner) {
    return (
      <section aria-labelledby="tax-allowances-heading" className="flex flex-col gap-4">
        <div>
          <h2 id="tax-allowances-heading" className="text-xl md:text-2xl">
            {t("taxTools.allowances.title")}
          </h2>
          <p className="text-sm text-[var(--surface-muted-color)]">
            {t("taxTools.allowances.description")}
          </p>
        </div>
        <EmptyState message={t("taxTools.allowances.chooseOwner")} />
      </section>
    );
  }

  if (loading) return <TableSkeleton rows={4} columns={3} label={t("app.loading")} />;
  if (error) return <p className="text-red-500">{error}</p>;
  if (!data) return <EmptyState message={t("taxTools.allowances.noData")} />;

  const entries = Object.entries(data.allowances);
  const totals = allowanceTotals(data.allowances);

  const outstandingAllowances = entries
    .filter(([, info]) => info.remaining > 0)
    .map(([type, info]) => `${type.toUpperCase()} (${formatAllowanceValue(info.remaining)})`)
    .join(", ");

  const yearEnd = data.tax_year_end
    ? new Date(`${data.tax_year_end}T00:00:00`).toLocaleDateString("en-GB", {
        day: "numeric",
        month: "long",
        year: "numeric",
      })
    : null;
  const pp = data.planned_pension ?? null;
  const unreadable = pp?.unreadable === true;
  const planned = pp && !unreadable && pp.planned_to_date_gbp !== undefined ? pp : null;
  const plannedToDate = planned?.planned_to_date_gbp ?? 0;
  const plannedGap =
    planned && planned.recorded_gbp != null ? plannedToDate - planned.recorded_gbp : null;

  return (
    <section aria-labelledby="tax-allowances-heading" className="flex flex-col gap-4">
      <div>
        <h2 id="tax-allowances-heading" className="text-xl md:text-2xl">
          {t("taxTools.allowances.title")}
        </h2>
        <p className="text-sm text-[var(--surface-muted-color)]">
          {t("taxTools.allowances.description")}
        </p>
      </div>
      <div className="rounded-md border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-4 text-sm text-[var(--surface-muted-color)]">
        <div className="flex flex-wrap gap-3">
          <span>{t("taxTools.allowances.taxYear", { year: data.tax_year })}</span>
          <span>
            {t("taxTools.allowances.usedOfTotal", { used: formatAllowanceValue(totals.used), limit: formatAllowanceValue(totals.limit) })}
          </span>
          <span>
            {totals.remaining > 0
              ? t("taxTools.allowances.outstanding", {
                  value: outstandingAllowances || formatAllowanceValue(totals.remaining),
                })
              : t("taxTools.allowances.allUsed")}
          </span>
        </div>
        <div className="mt-3 flex flex-col gap-1" data-testid="allowance-context">
          {yearEnd && data.days_left !== undefined && (
            <p>
              {data.days_left === 0
                ? t("taxTools.allowances.yearEndToday", { date: yearEnd })
                : t("taxTools.allowances.yearEnd", { date: yearEnd, days: data.days_left })}
            </p>
          )}
          {planned ? (
            <p>
              {t(
                planned.source === "forecast"
                  ? "taxTools.allowances.plannedPensionForecast"
                  : "taxTools.allowances.plannedPension",
                {
                  planned: formatAllowanceValue(plannedToDate),
                  year: formatAllowanceValue(planned.planned_tax_year_gbp ?? plannedToDate),
                  recorded: planned.recorded_gbp == null ? "—" : formatAllowanceValue(planned.recorded_gbp),
                },
              )}
              {plannedGap !== null && Math.abs(plannedGap) >= 1 && (
                <>
                  {" "}
                  {t("taxTools.allowances.plannedPensionMismatch", {
                    gap: formatAllowanceValue(Math.abs(plannedGap)),
                    direction: t(plannedGap > 0 ? "taxTools.allowances.above" : "taxTools.allowances.below"),
                  })}
                </>
              )}
            </p>
          ) : (
            <>
              {unreadable && <p>{t("taxTools.allowances.plannedPensionUnreadable")}</p>}
              {data.planned_pension === null && (
                <p>
                  {t("taxTools.allowances.plannedPensionNone")}{" "}
                  <Link to="/pension/forecast" className="underline">
                    {t("taxTools.allowances.plannedPensionNoneLink")}
                  </Link>
                </p>
              )}
            </>
          )}
          <p>{t("taxTools.allowances.carryForward")}</p>
          <p>{t("taxTools.allowances.cashIsaChange")}</p>
          <HowWorkedOut
            figure={t("howWorkedOut.allowance.figure")}
            testId="allowance-working"
          >
            {() => (
              <AllowanceWorking
                owner={data.owner}
                taxYear={data.tax_year}
                allowances={data.allowances}
                totals={totals}
              />
            )}
          </HowWorkedOut>
        </div>
      </div>
      <div className="relative overflow-x-auto">
        <table className="min-w-full border-collapse border border-[var(--surface-card-border)]">
          <thead>
            <tr>
              <th className="border p-2 text-left">{t("taxTools.allowances.col.account")}</th>
              <th className="border p-2 text-right">{t("taxTools.allowances.col.limit")}</th>
              <th className="border p-2 text-right">{t("taxTools.allowances.col.used")}</th>
              <th className="border p-2 text-right">{t("taxTools.allowances.col.available")}</th>
              <th className="border p-2 text-right">{t("taxTools.allowances.col.usage")}</th>
            </tr>
          </thead>
          <tbody>
            {entries.map(([type, info]) => {
              const percentUsed = info.limit > 0 ? (info.used / info.limit) * 100 : info.used > 0 ? 100 : 0;
              const clampedPercent = Math.min(Math.max(percentUsed, 0), 100);
              const roundedPercent = Math.round(percentUsed);
              let progressColor = "bg-emerald-500";
              let textColor = "text-emerald-600";
              if (percentUsed >= 100) {
                progressColor = "bg-red-500";
                textColor = "text-red-600";
              } else if (percentUsed >= 90) {
                progressColor = "bg-amber-500";
                textColor = "text-amber-600";
              }

              return (
                <tr key={type}>
                  <td className="border p-2 capitalize">
                    {type}
                    {info.child_limit && (
                      <span className="block text-xs normal-case text-[var(--surface-muted-color)]">
                        {t("taxTools.allowances.childLimit")}
                        {info.limit_source && (
                          <>
                            {" · "}
                            <a href={info.limit_source} target="_blank" rel="noopener noreferrer" className="underline">
                              {t("taxTools.allowances.childLimitSource")}
                            </a>
                          </>
                        )}
                      </span>
                    )}
                  </td>
                  <td className="border p-2 text-right">{formatAllowanceValue(info.limit)}</td>
                  <td className="border p-2 text-right">{formatAllowanceValue(info.used)}</td>
                  <td className="border p-2 text-right">{formatAllowanceValue(info.remaining)}</td>
                  <td className="border p-2 text-right">
                    <div className="flex items-center justify-end gap-2">
                      <div className="h-2 w-24 rounded-full bg-[var(--surface-muted-bg)]" aria-hidden="true">
                        <div
                          className={`h-2 rounded-full ${progressColor}`}
                          style={{ width: `${clampedPercent}%` }}
                        />
                      </div>
                      <span className={`text-xs font-medium ${textColor}`}>{roundedPercent}%</span>
                    </div>
                    <span className="sr-only">
                      {t("taxTools.allowances.usedOfLimitPct", { used: formatAllowanceValue(info.used), limit: formatAllowanceValue(info.limit), percent: roundedPercent })}
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The Allowances or Tax Harvest tab of the Tax & Cash page (#12035). */
export default function TaxTools({
  section,
}: {
  section: "allowances" | "harvest";
}) {
  const { t } = useTranslation();
  const { selectedOwner, setSelectedOwner } = useRoute();
  const {
    owners,
    loading: ownersLoading,
    error: ownersError,
  } = useOwnersList();

  // Route owner wins when valid, else the signed-in user's owner, else
  // owners[0] (#10753). An invalid route owner is replaced by the default.
  const defaultOwner = useDefaultOwner(owners, selectedOwner);
  useEffect(() => {
    if (!defaultOwner || defaultOwner === selectedOwner) return;
    setSelectedOwner(defaultOwner);
  }, [defaultOwner, selectedOwner, setSelectedOwner]);

  const ownerSelectValue = useMemo(() => {
    if (!selectedOwner) return "";
    return owners.some((owner) => owner.owner === selectedOwner)
      ? selectedOwner
      : "";
  }, [owners, selectedOwner]);

  const handleOwnerChange = useCallback(
    (event: ChangeEvent<HTMLSelectElement>) => {
      rememberOwner(owners, event.target.value);
      setSelectedOwner(event.target.value);
    },
    [owners, setSelectedOwner],
  );

  const ownerSelectDisabled =
    ownersLoading || ownersError !== null || owners.length === 0;

  return (
    <div className="flex flex-col gap-8">
      <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
        <p className="text-[var(--surface-muted-color)]">
          {t("taxTools.subtitle")}
        </p>
        <div className="md:w-64">
          <label
            htmlFor="tax-owner-select"
            className="flex flex-col gap-1 text-sm font-medium text-[var(--surface-muted-color)]"
          >
            {t("taxTools.portfolioOwner")}
            <select
              id="tax-owner-select"
              className="rounded border border-[var(--surface-card-border)] px-3 py-2 text-base"
              value={ownerSelectValue}
              onChange={handleOwnerChange}
              disabled={ownerSelectDisabled}
            >
              {/* Placeholder only until the default owner applies (#10753). */}
              {!ownerSelectValue && (
                <option value="">{t("taxTools.selectOwner")}</option>
              )}
              {owners.map((owner) => (
                <option key={owner.owner} value={owner.owner}>
                  {owner.full_name?.trim() || owner.owner}
                </option>
              ))}
            </select>
          </label>
          {ownersLoading && (
            <p className="mt-1 text-xs text-[var(--surface-muted-color)]">{t("taxTools.loadingOwners")}</p>
          )}
          {!ownersLoading && ownersError && (
            <p className="mt-1 text-xs text-red-500">{ownersError}</p>
          )}
          {!ownersLoading && !ownersError && owners.length === 0 && (
            <p className="mt-1 text-xs text-[var(--surface-muted-color)]">{t("taxTools.noOwners")}</p>
          )}
        </div>
      </header>
      <ViewingOwner owners={owners} owner={ownerSelectValue} />
      {section === "harvest" ? <TaxHarvestSection /> : <TaxAllowancesSection />}
    </div>
  );
}
