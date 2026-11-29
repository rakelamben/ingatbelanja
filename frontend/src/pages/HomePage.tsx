import { useEffect, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { SiAddCircle, SiRemove } from "@sargamicons/react/fill";
import { useLedger } from "../context/LedgerContext";
import { useLedgerSelection } from "../context/LedgerSelectionContext";
import { api, type RecentExpenseItem, type Summary } from "../lib/api";
import { ledgerPath, scanReturnState } from "../lib/routes";
import { EmptyState, ErrorState, LoadingState } from "../components/ui";
import { LedgerSwitcher } from "../components/LedgerSwitcher";
import { RecentExpenses } from "../components/RecentExpenses";
import { formatCurrency as formatMoney } from "../lib/money";

const currentMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
};

const formatMonthLabel = (period: string) =>
  new Intl.DateTimeFormat("id-ID", {
    month: "long",
    year: "numeric",
  }).format(new Date(`${period}-01T00:00:00`));

type HomeBudgetGlance = {
  limit_minor: number;
  spent_minor: number;
  ratio_bp: number | null;
  level: string;
};

export function HomePage() {
  const location = useLocation();
  const { ledger, loading: ledgerLoading, error: ledgerError } = useLedger();
  const { setHomeLedgerId } = useLedgerSelection();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [items, setItems] = useState<RecentExpenseItem[]>([]);
  const [budget, setBudget] = useState<HomeBudgetGlance | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTrigger, setReloadTrigger] = useState(0);
  const period = currentMonth();

  useEffect(() => {
    if (!ledger) return;
    let cancelled = false;
    setLoading(true);
    setError("");

    const budgetPromise =
      ledger.type === "tracker" && typeof api.budgetStatus === "function"
        ? api.budgetStatus(ledger.id).catch(() => null)
        : Promise.resolve(null);

    Promise.all([
      api.summary(ledger.id, period),
      api.recentExpenseItems(ledger.id),
      budgetPromise,
    ])
      .then(([summaryData, itemData, budgetData]) => {
        if (cancelled) return;
        setSummary(summaryData);
        setItems(itemData.items);
        if (budgetData && budgetData.limit_minor != null) {
          setBudget({
            limit_minor: budgetData.limit_minor,
            spent_minor: budgetData.spent_minor,
            ratio_bp: budgetData.ratio_bp,
            level: budgetData.level,
          });
        } else {
          setBudget(null);
        }
      })
      .catch(() => {
        if (!cancelled) setError("Tidak dapat memuat ringkasan dan riwayat pengeluaran.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ledger, period, reloadTrigger]);

  if (ledgerLoading) {
    return <LoadingState label="Memuat buku…" />;
  }

  if (ledgerError || !ledger) {
    return (
      <EmptyState
        title="Buku tidak tersedia"
        icon="alert"
        action={
          <Link className="small-button" to="/app/books">
            Lihat daftar buku
          </Link>
        }
      >
        {ledgerError || "Buku aktif tidak dapat dimuat."}
      </EmptyState>
    );
  }

  const latestItem = items[0];
  const latestAmount = latestItem?.amount_ledger_minor ?? latestItem?.amount_minor ?? null;
  const latestCurrency =
    latestItem?.amount_ledger_minor != null
      ? ledger.currency
      : (latestItem?.currency ?? ledger.currency);

  const monthLabel = formatMonthLabel(period);
  const pctBp = summary?.compare.pct_bp;
  const compareText =
    pctBp == null || pctBp === 0
      ? null
      : pctBp > 0
        ? `+${Math.round(pctBp / 100)}% vs bulan lalu`
        : `${Math.round(pctBp / 100)}% lebih hemat`;

  const showInitialHeroSkeleton = loading && !summary;
  const isRefreshing = loading && Boolean(summary);
  const budgetRatio = budget ? Math.min(budget.ratio_bp ?? 0, 10000) : 0;

  return (
    <div className="pt-3 flex flex-col gap-3">
      <section className="text-sm bg-(--color-primary) overflow-hidden rounded-xl flex flex-col shadow-xs">
        <div className="px-1 bg-(--color-accent) py-1 text-white">
          <LedgerSwitcher
            activeId={ledger.id}
            variant="home"
            onChange={setHomeLedgerId}
          />
        </div>

        <div
          className={`px-5 mt-4 mb-5 transition-opacity duration-150 motion-reduce:transition-none ${
            isRefreshing ? "opacity-70" : "opacity-100"
          }`}
        >
          <div className="flex items-center justify-between gap-2 mb-1">
            <span className="text-xs text-white/75 capitalize">{monthLabel}</span>
            {compareText && !showInitialHeroSkeleton && (
              <span
                className={`text-xs font-medium px-2 py-0.5 rounded-full tabular-nums ${
                  (pctBp ?? 0) > 0
                    ? "bg-amber-300/20 text-amber-100"
                    : "bg-emerald-300/20 text-emerald-100"
                }`}
              >
                {compareText}
              </span>
            )}
          </div>

          {showInitialHeroSkeleton ? (
            <div
              className="h-10 w-44 rounded-md bg-white/15 animate-pulse motion-reduce:animate-none"
              aria-label="Memuat total pengeluaran"
            />
          ) : (
            <h1 className="text-white font-bold text-4xl tabular-nums" aria-live="polite">
              {formatMoney(summary?.total_minor ?? null, summary?.currency ?? ledger.currency)}
            </h1>
          )}

          <div className="flex flex-row mt-2.5 items-center justify-between gap-2 flex-wrap">
            <p className="text-sm text-white/90">Total Pengeluaran</p>
            <div className="bg-white/10 py-1 pl-2.5 pr-1 rounded-full text-xs flex flex-row text-white items-center gap-1.5">
              <span className="text-xs text-white/80">Terakhir</span>
              <span className="bg-white/15 py-1 px-2 rounded-full text-xs flex flex-row items-center gap-1 tabular-nums font-medium">
                <SiRemove aria-hidden="true" />
                <span>
                  {showInitialHeroSkeleton ? "…" : formatMoney(latestAmount, latestCurrency)}
                </span>
              </span>
            </div>
          </div>

          {budget && (
            <div className="mt-4 pt-3 border-t border-white/15">
              <div className="flex items-center justify-between text-xs text-white/85 mb-1.5 tabular-nums">
                <span>Target anggaran</span>
                <strong>
                  {formatMoney(budget.spent_minor, ledger.currency)} /{" "}
                  {formatMoney(budget.limit_minor, ledger.currency)}
                </strong>
              </div>
              <div
                className="h-2 rounded-full bg-white/15 overflow-hidden"
                role="progressbar"
                aria-valuenow={budgetRatio / 100}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Progres target anggaran"
              >
                <span
                  className={`block h-full rounded-full transition-all duration-300 motion-reduce:transition-none ${
                    budget.level === "over"
                      ? "bg-red-400"
                      : budget.level === "warning"
                        ? "bg-amber-300"
                        : "bg-lime-300"
                  }`}
                  style={{ width: `${budgetRatio / 100}%` }}
                />
              </div>
            </div>
          )}
        </div>
      </section>

      <div className="w-full">
        <Link
          to={ledgerPath(ledger.id, "scan")}
          state={scanReturnState(`${location.pathname}${location.search}`)}
          className="flex min-h-12 rounded-full flex-row gap-2.5 items-center bg-olive-200 hover:bg-olive-300/80 px-4 py-3 w-full active:scale-[0.98] transition-transform duration-100"
        >
          <SiAddCircle className="text-2xl text-(--color-accent)" aria-hidden="true" />
          <span className="font-bold text-sm">Tambah Pengeluaran</span>
        </Link>
      </div>

      {error ? (
        <ErrorState
          title="Gagal memuat Beranda"
          message={error}
          onRetry={() => setReloadTrigger((previous) => previous + 1)}
        />
      ) : (
        <>
          <div className="flex flex-row mt-1 justify-between items-center w-full">
            <h2 className="font-bold text-base">Riwayat Pengeluaran</h2>
            <Link
              to={ledgerPath(ledger.id, "history")}
              className="font-bold text-sm underline decoration-(--color-accent) py-2 px-2 -mr-2 rounded-md active:opacity-70"
            >
              Lihat semua
            </Link>
          </div>

          <RecentExpenses
            ledgerId={ledger.id}
            items={items}
            loading={loading}
            formatAmount={formatMoney}
          />
        </>
      )}
    </div>
  );
}
