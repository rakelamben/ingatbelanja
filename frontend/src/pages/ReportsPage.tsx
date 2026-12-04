import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type ApexCharts from "apexcharts";
import { Link } from "react-router-dom";
import {
  SiChevronLeftAlt,
  SiChevronRightAlt,
  SiFilterList,
} from "@sargamicons/react/fill";
import { useLedger } from "../context/LedgerContext";
import { useLedgerSelection } from "../context/LedgerSelectionContext";
import { api, type RecentExpenseItem, type Summary } from "../lib/api";
import { formatCurrency } from "../lib/money";
import { ErrorState, EmptyState, LoadingState } from "../components/ui";
import { LedgerSwitcher } from "../components/LedgerSwitcher";
import { RecentExpenses } from "../components/RecentExpenses";
import { AnalyticsSkeleton } from "../components/AnalyticsSkeleton";

type CategorySlice = {
  name: string;
  amount_minor: number;
  share_bp: number;
};

type RankedEntry = {
  name: string;
  amount_minor: number;
  count: number;
};

const categoryColors = ["#4c721d", "#18352a", "#b98b3c", "#8b9b84"];

const getCurrentPeriod = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
};

const shiftPeriod = (period: string, deltaMonths: number) => {
  const [year, month] = period.split("-").map(Number);
  const next = new Date(year, month - 1 + deltaMonths, 1);
  return `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
};

const formatPeriod = (period: string) =>
  new Intl.DateTimeFormat("id-ID", {
    month: "long",
    year: "numeric",
  }).format(new Date(`${period}-01T00:00:00`));

const prefersReducedMotion = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

function ApexChart({
  options,
  className,
  label,
  chartType,
}: {
  options: ApexCharts.ApexOptions;
  className: string;
  label: string;
  chartType: "donut" | "line";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [chartError, setChartError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let chart: ApexCharts | null = null;
    setChartError(false);

    // ApexCharts exposes one browser module. The chart type is selected through
    // the options, not through separate subpath entry points.
    const chartModule = import("apexcharts");

    chartModule
      .then(({ default: ApexChartsLibrary }) => {
        if (cancelled || !containerRef.current) return;
        chart = new ApexChartsLibrary(containerRef.current, options);
        return chart.render();
      })
      .catch(() => {
        if (!cancelled) setChartError(true);
      });

    return () => {
      cancelled = true;
      chart?.destroy();
    };
  }, [chartType, options]);

  if (chartError) {
    return (
      <p className="text-sm text-center opacity-70 py-6" role="alert">
        Grafik tidak dapat dimuat.
      </p>
    );
  }

  return <div ref={containerRef} className={className} role="img" aria-label={label} />;
}

function RankedBarList({
  title,
  emptyLabel,
  items,
  currency,
  countSuffix,
}: {
  title: string;
  emptyLabel: string;
  items: RankedEntry[];
  currency: string;
  countSuffix: string;
}) {
  const visible = items.slice(0, 5);
  const maxAmount = visible[0]?.amount_minor ?? 0;

  return (
    <section className="bg-white rounded-xl p-4 border border-black/5">
      <h2 className="text-base font-bold mb-3">{title}</h2>
      {visible.length === 0 ? (
        <p className="text-sm opacity-65 py-2">{emptyLabel}</p>
      ) : (
        <ul className="space-y-3">
          {visible.map((entry, idx) => {
            const pct = maxAmount > 0 ? Math.max(6, Math.round((entry.amount_minor / maxAmount) * 100)) : 0;
            return (
              <li key={`${entry.name}-${idx}`} className="space-y-1">
                <div className="flex items-baseline justify-between gap-2 text-sm">
                  <span className="font-medium truncate">
                    {entry.name}
                    <small className="ml-1.5 text-xs opacity-60 font-normal">
                      ({entry.count} {countSuffix})
                    </small>
                  </span>
                  <strong className="tabular-nums shrink-0">
                    {formatCurrency(entry.amount_minor, currency)}
                  </strong>
                </div>
                <div className="h-1.5 rounded-full bg-olive-100 overflow-hidden" aria-hidden="true">
                  <div
                    className="h-full rounded-full bg-(--color-accent) transition-all duration-300 motion-reduce:transition-none"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

export function ReportsPage() {
  const { ledger, loading: ledgerLoading, error: ledgerError } = useLedger();
  const { setAnalyticLedgerId } = useLedgerSelection();
  const [period, setPeriod] = useState(getCurrentPeriod);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTrigger, setReloadTrigger] = useState(0);
  const [showAllCategories, setShowAllCategories] = useState(false);

  const [periodItems, setPeriodItems] = useState<RecentExpenseItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsLoadingMore, setItemsLoadingMore] = useState(false);
  const [itemsError, setItemsError] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [itemsReloadTrigger, setItemsReloadTrigger] = useState(0);
  const itemsLoadingMoreRef = useRef(false);
  const activeKeyRef = useRef("");
  const monthInputRef = useRef<HTMLInputElement>(null);

  const currentPeriod = getCurrentPeriod();
  const canGoNext = period < currentPeriod;
  activeKeyRef.current = `${ledger?.id ?? ""}:${period}`;

  useEffect(() => {
    setShowAllCategories(false);
  }, [ledger?.id, period]);

  useEffect(() => {
    if (!ledger) return;
    let cancelled = false;
    setLoading(true);
    setError("");

    api
      .summary(ledger.id, period)
      .then((data) => {
        if (!cancelled) setSummary(data);
      })
      .catch(() => {
        if (!cancelled) setError("Tidak dapat memuat ringkasan laporan bulanan.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ledger, period, reloadTrigger]);

  useEffect(() => {
    if (!ledger) return;
    let cancelled = false;
    itemsLoadingMoreRef.current = false;
    setItemsLoadingMore(false);
    setPeriodItems([]);
    setNextCursor(null);
    setItemsLoading(true);
    setItemsError("");

    api
      .recentExpenseItems(ledger.id, 20, undefined, undefined, period)
      .then((data) => {
        if (cancelled) return;
        setPeriodItems(data.items);
        setNextCursor(data.next_cursor);
      })
      .catch(() => {
        if (!cancelled) setItemsError("Tidak dapat memuat riwayat pengeluaran pada periode ini.");
      })
      .finally(() => {
        if (!cancelled) setItemsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ledger, period, itemsReloadTrigger]);

  const loadNextPeriodItems = useCallback(async () => {
    if (!ledger?.id || !nextCursor || itemsLoadingMoreRef.current) return;
    const expectedKey = `${ledger.id}:${period}`;
    itemsLoadingMoreRef.current = true;
    setItemsLoadingMore(true);
    setItemsError("");
    try {
      const data = await api.recentExpenseItems(ledger.id, 20, nextCursor, undefined, period);
      if (activeKeyRef.current !== expectedKey) return;
      setPeriodItems((current) => {
        const seen = new Set(current.map((item) => item.id));
        return [...current, ...data.items.filter((item) => !seen.has(item.id))];
      });
      setNextCursor(data.next_cursor);
    } catch {
      if (activeKeyRef.current === expectedKey) {
        setItemsError("Tidak dapat memuat riwayat tambahan.");
      }
    } finally {
      if (activeKeyRef.current === expectedKey) {
        itemsLoadingMoreRef.current = false;
        setItemsLoadingMore(false);
      }
    }
  }, [ledger?.id, nextCursor, period]);

  const sortedCategories = useMemo<CategorySlice[]>(() => {
    if (!summary) return [];
    return [...summary.by_category]
      .filter((category) => category.amount_minor > 0)
      .sort((a, b) => b.amount_minor - a.amount_minor);
  }, [summary]);

  const chartCategories = useMemo<CategorySlice[]>(() => {
    if (sortedCategories.length <= 3) return sortedCategories;
    const remaining = sortedCategories.slice(3);
    return [
      ...sortedCategories.slice(0, 3),
      {
        name: "Lainnya",
        amount_minor: remaining.reduce((total, category) => total + category.amount_minor, 0),
        share_bp: remaining.reduce((total, category) => total + category.share_bp, 0),
      },
    ];
  }, [sortedCategories]);

  const legendCategories = showAllCategories ? sortedCategories : chartCategories;
  const reducedMotion = prefersReducedMotion();

  const donutOptions = useMemo<ApexCharts.ApexOptions>(
    () => ({
      chart: {
        type: "donut",
        height: 260,
        toolbar: { show: false },
        fontFamily: "inherit",
        animations: { enabled: !reducedMotion, speed: 240 },
      },
      series: chartCategories.map((category) => category.amount_minor),
      labels: chartCategories.map((category) => category.name),
      colors: categoryColors,
      dataLabels: { enabled: false },
      legend: { show: false },
      stroke: { width: 4, colors: ["#ffffff"] },
      plotOptions: {
        pie: {
          expandOnClick: false,
          borderRadius: 8,
          donut: {
            size: "72%",
            labels: { show: false },
          },
        },
      },
      tooltip: {
        y: {
          formatter: (value) =>
            value == null ? "—" : formatCurrency(value, summary?.currency ?? "IDR"),
        },
      },
    }),
    [chartCategories, reducedMotion, summary?.currency],
  );

  const trendData = useMemo(
    () => summary?.by_day.filter((item) => item.amount_minor > 0) ?? [],
    [summary],
  );

  const trendOptions = useMemo<ApexCharts.ApexOptions>(
    () => ({
      chart: {
        type: "line",
        height: 160,
        toolbar: { show: false },
        zoom: { enabled: false },
        fontFamily: "inherit",
        animations: { enabled: !reducedMotion, speed: 240 },
      },
      series: [
        {
          name: "Pengeluaran",
          data:
            summary?.by_day.map((item) => ({
              x: new Date(`${item.date}T00:00:00`).getTime(),
              y: item.amount_minor,
            })) ?? [],
        },
      ],
      colors: [categoryColors[0]],
      stroke: { curve: "smooth", width: 2.5 },
      markers: { size: trendData.length === 1 ? 5 : 3, hover: { size: 6 } },
      dataLabels: { enabled: false },
      grid: {
        show: true,
        borderColor: "rgba(0,0,0,0.06)",
        strokeDashArray: 4,
        xaxis: { lines: { show: false } },
        padding: { left: 8, right: 8 },
      },
      legend: { show: false },
      xaxis: {
        type: "datetime",
        tickAmount: 4,
        labels: { datetimeUTC: false, format: "dd MMM" },
        axisBorder: { show: false },
        axisTicks: { show: false },
      },
      yaxis: { show: false },
      tooltip: {
        x: { format: "dd MMM" },
        y: {
          formatter: (value) =>
            value == null ? "—" : formatCurrency(value, summary?.currency ?? "IDR"),
        },
      },
    }),
    [reducedMotion, summary, trendData.length],
  );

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
        {ledgerError || "Pilih buku untuk melihat laporan."}
      </EmptyState>
    );
  }

  const openMonthPicker = () => {
    const input = monthInputRef.current;
    if (!input) return;
    if (typeof input.showPicker === "function") input.showPicker();
    else input.click();
  };

  const periodLabel = formatPeriod(period);
  const currency = summary?.currency ?? ledger.currency;
  const hasCategoryData = chartCategories.length > 0;
  const averagePerTransaction =
    summary && summary.count > 0
      ? formatCurrency(Math.round(summary.total_minor / summary.count), currency)
      : "—";
  const monthlyChange = summary?.compare.pct_bp;
  const monthlyChangeLabel =
    monthlyChange == null
      ? "—"
      : `${monthlyChange > 0 ? "+" : ""}${(monthlyChange / 100).toFixed(1)}%`;
  const monthlyChangeDirection =
    monthlyChange == null
      ? "Belum ada data bulan lalu"
      : `${monthlyChange > 0 ? "Naik" : monthlyChange < 0 ? "Turun" : "Stabil"} ${formatCurrency(
          Math.abs(summary?.compare.diff_minor ?? 0),
          currency,
        )} dari bulan lalu`;

  const changeToneClass =
    monthlyChange == null || monthlyChange === 0
      ? "text-neutral-700 bg-olive-100"
      : monthlyChange > 0
        ? "text-red-700 bg-red-50"
        : "text-emerald-700 bg-emerald-50";

  const showInitialSkeleton = loading && !summary;
  const isRefreshing = loading && Boolean(summary);

  return (
    <section className="flex flex-col gap-4 pb-6">
      <div className="rounded-xl overflow-hidden border border-black/5">
        <LedgerSwitcher
          activeId={ledger.id}
          variant="analytics"
          onChange={setAnalyticLedgerId}
          className="bg-olive-300"
        />

        <div className="flex items-center justify-between gap-2 px-3 py-2 bg-olive-200">
          <button
            type="button"
            aria-label="Bulan sebelumnya"
            onClick={() => setPeriod((current) => shiftPeriod(current, -1))}
            className="min-h-11 min-w-11 rounded-lg grid place-items-center hover:bg-black/5 active:scale-[0.98] transition-transform duration-100"
          >
            <SiChevronLeftAlt className="text-xl" aria-hidden="true" />
          </button>

          <p className="text-sm sm:text-base font-bold text-center flex-1">{periodLabel}</p>

          <div className="flex items-center gap-1">
            <button
              type="button"
              aria-label="Bulan berikutnya"
              disabled={!canGoNext}
              onClick={() => setPeriod((current) => shiftPeriod(current, 1))}
              className="min-h-11 min-w-11 rounded-lg grid place-items-center hover:bg-black/5 disabled:opacity-35 active:scale-[0.98] transition-transform duration-100"
            >
              <SiChevronRightAlt className="text-xl" aria-hidden="true" />
            </button>
            <button
              type="button"
              aria-label="Buka filter tanggal"
              title="Pilih bulan laporan"
              onClick={openMonthPicker}
              className="min-h-11 min-w-11 rounded-lg grid place-items-center hover:bg-black/5 active:scale-[0.98] transition-transform duration-100"
            >
              <SiFilterList className="text-lg" aria-hidden="true" />
            </button>
          </div>

          <input
            ref={monthInputRef}
            className="sr-only"
            type="month"
            value={period}
            max={currentPeriod}
            onChange={(event) => event.target.value && setPeriod(event.target.value)}
            aria-label="Pilih bulan laporan"
            tabIndex={-1}
          />
        </div>
      </div>

      {error ? (
        <ErrorState
          title="Gagal memuat laporan"
          message={error}
          onRetry={() => setReloadTrigger((previous) => previous + 1)}
        />
      ) : showInitialSkeleton ? (
        <AnalyticsSkeleton />
      ) : summary ? (
        <div
          className={`flex flex-col gap-4 transition-opacity duration-150 motion-reduce:transition-none ${
            isRefreshing ? "opacity-60 pointer-events-none" : "opacity-100"
          }`}
        >
          <section className="bg-white rounded-xl p-4 border border-black/5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-lg font-bold">Pengeluaranmu</h2>
              <a
                href={api.exportCsvUrl(ledger.id, period)}
                download
                className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-olive-200 hover:bg-olive-300 active:scale-[0.98] transition-transform duration-100"
              >
                Ekspor CSV
              </a>
            </div>

            {hasCategoryData ? (
              <div className="mx-auto">
                <div className="relative flex items-center justify-center min-h-[260px]">
                  <ApexChart
                    options={donutOptions}
                    className="w-full max-w-[280px]"
                    label={`Diagram donat pengeluaran berdasarkan kategori. Total ${formatCurrency(
                      summary.total_minor,
                      currency,
                    )}`}
                    chartType="donut"
                  />
                  <div
                    className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center"
                    aria-hidden="true"
                  >
                    <span className="text-xs opacity-65">Total</span>
                    <strong className="text-lg font-bold tabular-nums">
                      {formatCurrency(summary.total_minor, currency)}
                    </strong>
                  </div>
                </div>

                <ul className="mt-4 divide-y divide-black/5" aria-label="Kategori pengeluaran">
                  {legendCategories.map((category, index) => (
                    <li
                      key={category.name}
                      className="py-2 flex items-center justify-between gap-3 text-sm"
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <span
                          className="w-3 h-3 rounded-full shrink-0"
                          style={{
                            backgroundColor: categoryColors[index % categoryColors.length],
                          }}
                          aria-hidden="true"
                        />
                        <span className="truncate font-medium">{category.name}</span>
                      </span>
                      <span className="flex items-center gap-2 shrink-0 tabular-nums">
                        <strong className="text-sm">
                          {formatCurrency(category.amount_minor, currency)}
                        </strong>
                        <span className="text-xs opacity-65 w-9 text-right">
                          {Math.round(category.share_bp / 100)}%
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>

                {sortedCategories.length > 3 && (
                  <button
                    type="button"
                    onClick={() => setShowAllCategories((current) => !current)}
                    className="mt-2 w-full py-2 text-xs font-semibold text-(--color-accent) rounded-lg bg-olive-100 hover:bg-olive-200"
                  >
                    {showAllCategories
                      ? "Ringkas kategori"
                      : `Lihat semua kategori (${sortedCategories.length})`}
                  </button>
                )}
              </div>
            ) : (
              <p className="text-sm text-center opacity-70 py-8">
                Belum ada kategori pengeluaran pada {periodLabel}.
              </p>
            )}
          </section>

          <section
            className="grid grid-cols-1 sm:grid-cols-3 gap-3"
            aria-label="Ringkasan transaksi"
          >
            <article className="bg-white rounded-xl p-4 border border-black/5 flex flex-col gap-1">
              <small className="text-xs opacity-70">Jumlah transaksi</small>
              <strong className="text-xl font-bold tabular-nums">{summary.count}</strong>
              <span className="text-xs opacity-65">pada {periodLabel}</span>
            </article>
            <article className="bg-white rounded-xl p-4 border border-black/5 flex flex-col gap-1">
              <small className="text-xs opacity-70">Rata-rata per transaksi</small>
              <strong className="text-xl font-bold tabular-nums">{averagePerTransaction}</strong>
              <span className="text-xs opacity-65">per struk</span>
            </article>
            <article className="bg-white rounded-xl p-4 border border-black/5 flex flex-col gap-1">
              <small className="text-xs opacity-70">Dibanding bulan lalu</small>
              <strong
                className={`text-lg font-bold tabular-nums px-2 py-0.5 rounded-md w-fit ${changeToneClass}`}
              >
                {monthlyChangeLabel}
              </strong>
              <span className="text-xs opacity-65 tabular-nums">{monthlyChangeDirection}</span>
            </article>
          </section>

          <section className="bg-white rounded-xl p-4 border border-black/5">
            <h2 className="text-base font-bold mb-2">Tren pengeluaran</h2>
            {trendData.length > 0 ? (
              <ApexChart
                options={trendOptions}
                className="min-h-[160px]"
                label="Grafik tren pengeluaran harian"
                chartType="line"
              />
            ) : (
              <p className="text-sm text-center opacity-70 py-6">
                Belum ada tren pengeluaran pada {periodLabel}.
              </p>
            )}
          </section>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <RankedBarList
              title="Toko Teratas"
              emptyLabel={`Belum ada data toko pada ${periodLabel}.`}
              items={summary.top_merchants ?? []}
              currency={currency}
              countSuffix="struk"
            />
            <RankedBarList
              title="Item Teratas"
              emptyLabel={`Belum ada data item pada ${periodLabel}.`}
              items={summary.top_items ?? []}
              currency={currency}
              countSuffix="kali"
            />
          </div>
        </div>
      ) : null}

      <div className="space-y-1">
        <RecentExpenses
          ledgerId={ledger.id}
          items={periodItems}
          loading={itemsLoading}
          formatAmount={formatCurrency}
          error={itemsError}
          onRetry={() => {
            if (nextCursor) {
              void loadNextPeriodItems();
            } else {
              setItemsReloadTrigger((previous) => previous + 1);
            }
          }}
          showAllLink={false}
          hasMore={Boolean(nextCursor)}
          loadingMore={itemsLoadingMore}
          onLoadMore={loadNextPeriodItems}
        />
      </div>
    </section>
  );
}
