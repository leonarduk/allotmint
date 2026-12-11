import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useRequestedReconcile } from "../hooks/useRequestedReconcile";
import { useTranslation } from "react-i18next";
import type { Account } from "../types";
import { complianceForOwner } from "../api";
import { useConfig } from "../ConfigContext";
import { downloadPortfolioCsv, printPortfolioPdf } from "../lib/portfolioExport";
import { accountDisplayNames } from "../utils/accountTypes";
import { AddPositionForm } from "./AddPositionForm";
import { CsvImportForm } from "./CsvImportForm";
import { EditAccountForm } from "./EditAccountForm";
import { StatementReconcilePanel } from "./StatementReconcilePanel";
import { ValueAtRisk } from "./ValueAtRisk";
import { useDemoReadOnly } from "../hooks/useDemoReadOnly";

const FORM_ID = "group-add-position-form";
const scrollIntoPanel = (node: HTMLDivElement | null) => node?.scrollIntoView?.({ behavior: "smooth", block: "start" });
type Props = { owner: string; asOf: string; accounts: Account[]; activeAccountType: string | null; onDateChange: (date: string | null) => void; onMutated: () => void; portfolioValue?: number | null };

export function OwnerPortfolioActions({ owner, asOf, accounts, activeAccountType, onDateChange, onMutated, portfolioValue }: Props) {
  const { t } = useTranslation();
  const { demoReadOnly, reason } = useDemoReadOnly();
  const { familyMvpEnabled, enableAdvancedAnalytics = true, tabs, disabledTabs } = useConfig();
  const complianceEnabled = tabs["trade-compliance"] && !(disabledTabs ?? []).includes("trade-compliance");
  const [hasWarnings, setHasWarnings] = useState(false);
  const [complianceError, setComplianceError] = useState(false);
  const [showEdit, setShowEdit] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [showReconcile, setShowReconcile] = useState(false);
  const [reconcileAccount, setReconcileAccount] = useState<string | null>(null);
  const [showPosition, setShowPosition] = useState(false);
  const positionRef = useRef<HTMLDivElement>(null);
  const portfolio = { owner, as_of: asOf, accounts };
  const accountTypes = Array.from(new Set(accounts.map((account) => account.account_type)));
  const accountNames = accountDisplayNames(accounts);

  const collapsePosition = useCallback(() => setShowPosition(false), []);
  useEffect(() => {
    if (!showPosition) return;
    const listener = (event: KeyboardEvent) => { if (event.key === "Escape") collapsePosition(); };
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [showPosition, collapsePosition]);
  useEffect(() => {
    setHasWarnings(false);
    setComplianceError(false);
    if (!complianceEnabled) return;
    let cancelled = false;
    complianceForOwner(owner).then((result) => { if (!cancelled) setHasWarnings(result.warnings.length > 0); }).catch(() => {
      if (!cancelled) {
        setHasWarnings(false);
        setComplianceError(true);
      }
    });
    return () => { cancelled = true; };
  }, [owner, complianceEnabled]);

  useRequestedReconcile(useCallback((account: string) => {
    setReconcileAccount(account);
    setShowReconcile(true);
  }, []));

  const finishMutation = () => { setShowEdit(false); setShowImport(false); collapsePosition(); onMutated(); };
  const openPosition = () => { setShowPosition(true); positionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); };
  const buttonClass = "rounded btn-outline px-3 py-1.5 text-sm disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent";

  return <section className="mb-6 rounded-lg border border-[var(--surface-card-border)] bg-[var(--surface-card-bg)] p-4">
    {accounts.length > 0 && <div className="mb-4 flex flex-wrap items-center gap-2">
      {!familyMvpEnabled && <>
        <button type="button" onClick={() => downloadPortfolioCsv(portfolio)} aria-label={t("ownerPortfolioActions.exportCsvAria")} className={buttonClass}>{t("ownerPortfolioActions.exportCsv")}</button>
        <button type="button" onClick={() => printPortfolioPdf(portfolio)} aria-label={t("ownerPortfolioActions.exportPdfAria")} className={buttonClass}>{t("ownerPortfolioActions.exportPdf")}</button>
      </>}
      {!showPosition && <button type="button" onClick={openPosition} aria-expanded="false" aria-controls={FORM_ID} disabled={demoReadOnly} title={reason()} className={buttonClass}>+ {t("addPosition.title")}</button>}
      {!showImport && <button type="button" onClick={() => setShowImport(true)} disabled={demoReadOnly} title={reason()} className={buttonClass}>+ {t("ownerPortfolioActions.importCsv")}</button>}
      {!showReconcile && <button type="button" onClick={() => setShowReconcile(true)} className={buttonClass}>{t("ownerPortfolioActions.reconcileStatement")}</button>}
      {!showEdit && <button type="button" onClick={() => setShowEdit(true)} disabled={demoReadOnly} title={reason()} className={buttonClass}>{t("ownerPortfolioActions.editAccount")}</button>}
    </div>}
    <div ref={positionRef}>{showPosition && <AddPositionForm owner={owner} accounts={accountTypes} accountNames={accountNames} defaultAccount={activeAccountType && accountTypes.includes(activeAccountType) ? activeAccountType : undefined} onAdded={finishMutation} onCollapse={collapsePosition} controlsId={FORM_ID} />}</div>
    {showImport && accounts.length > 0 && <div className="mb-6"><CsvImportForm owner={owner} accountTypes={accountTypes} accountNames={accountNames} onImported={finishMutation} /><button type="button" onClick={() => setShowImport(false)} className="mt-2 text-xs text-gray-400 underline">{t("ownerPortfolioActions.cancelImport")}</button></div>}
    {/* Keyed by account so a "Reconcile" link for another account resets an open panel. */}
    {showReconcile && accounts.length > 0 && <div key={`${owner}:${reconcileAccount ?? ""}`} ref={reconcileAccount ? scrollIntoPanel : undefined} className="mb-6"><StatementReconcilePanel owner={owner} accountTypes={accountTypes} accountNames={accountNames} defaultAccount={reconcileAccount ?? undefined} onApplied={onMutated} /><button type="button" onClick={() => { setShowReconcile(false); setReconcileAccount(null); }} className="mt-2 text-xs text-gray-400 underline">{t("ownerPortfolioActions.closeReconcile")}</button></div>}
    {showEdit && accounts.length > 0 && <div className="mb-6"><EditAccountForm key={`${owner}:${activeAccountType}`} owner={owner} accounts={accounts} defaultAccount={activeAccountType} onSaved={finishMutation} onCancel={() => setShowEdit(false)} /></div>}
    {hasWarnings && <div className="mb-4"><Link to={`/trade-compliance/${owner}`} className="text-blue-400 hover:text-blue-300">{t("ownerPortfolioActions.viewCompliance")}</Link></div>}
    {complianceError && <p role="alert" className="mb-4 text-sm text-red-400">{t("ownerPortfolioActions.complianceError")}</p>}
    {enableAdvancedAnalytics && <div className="rounded-lg border border-[var(--surface-card-border)] bg-black/30 p-4"><ValueAtRisk owner={owner} onDateChange={onDateChange} portfolioValue={portfolioValue} /></div>}
  </section>;
}
