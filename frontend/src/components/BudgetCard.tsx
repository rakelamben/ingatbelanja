import { Link } from "react-router-dom";
import { ledgerPath } from "../lib/routes";
import { formatCurrency } from "../lib/money";

export type BudgetCardStatus = {
  period: string;
  start_date: string | null;
  end_date: string | null;
  limit_minor: number;
  spent_minor: number;
  ratio_bp: number | null;
  level: string;
};

type BudgetCardProps = {
  ledgerId: string;
  currency: string;
  status: BudgetCardStatus;
  canManage: boolean;
  deleting?: boolean;
  onDelete: () => void;
};

function todayIso() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function formatDateLabel(dateStr: string) {
  const parsed = new Date(`${dateStr}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

function formatPeriodLabel(status: BudgetCardStatus) {
  if (status.period === "CUSTOM" && status.end_date) {
    return `Hingga ${formatDateLabel(status.end_date)}`;
  }
  if (status.period === "ALL") {
    return "Tanpa batas waktu";
  }
  return `Periode ${status.period}`;
}

export function BudgetCard({
  ledgerId,
  currency,
  status,
  canManage,
  deleting = false,
  onDelete,
}: BudgetCardProps) {
  const ratio = Math.min(status.ratio_bp ?? 0, 10000);
  const percentText = `${Math.round(ratio / 100)}%`;
  const isExpired =
    status.period === "CUSTOM" &&
    Boolean(status.end_date) &&
    (status.end_date as string) < todayIso();

  const toneClasses =
    status.level === "over"
      ? "bg-red-50 border-red-200"
      : status.level === "warning"
        ? "bg-amber-50 border-amber-200"
        : "bg-olive-200/70 border-olive-300";

  const barClasses =
    status.level === "over"
      ? "bg-red-600"
      : status.level === "warning"
        ? "bg-amber-500"
        : "bg-(--color-accent)";

  return (
    <article
      className={`my-4 p-4 rounded-lg border ${toneClasses}`}
      aria-label="Informasi target anggaran"
    >
      <div className="flex items-start justify-between gap-2 flex-wrap">
        <div>
          <div className="flex items-center gap-2">
            <strong className="text-sm font-bold">Target Anggaran</strong>
            {isExpired && (
              <span className="text-xs px-2 py-0.5 rounded-full bg-amber-200 text-amber-900 font-medium">
                Periode berakhir
              </span>
            )}
          </div>
          <span className="text-xs opacity-75">{formatPeriodLabel(status)}</span>
        </div>
        <strong className="text-sm font-bold">
          {formatCurrency(status.spent_minor, currency)} /{" "}
          {formatCurrency(status.limit_minor, currency)}
        </strong>
      </div>

      <div
        className="h-3 my-3 overflow-hidden rounded-full bg-black/10"
        role="progressbar"
        aria-valuenow={ratio / 100}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Persentase pemakaian anggaran"
      >
        <span
          className={`block h-full rounded-full transition-all duration-300 ${barClasses}`}
          style={{ width: `${ratio / 100}%` }}
        />
      </div>

      <p className="text-xs opacity-75">
        {isExpired
          ? `Periode target sudah berakhir (${percentText} terpakai). Perbarui tanggal atau hapus limit.`
          : status.level === "over"
            ? `Anggaran terlampaui (${percentText}). Kurangi pengeluaran baru.`
            : status.level === "warning"
              ? `Peringatan: pemakaian sudah mencapai ${percentText} dari target.`
              : `Pemakaian saat ini ${percentText} — masih dalam batas aman.`}
      </p>

      {canManage && (
        <div className="flex flex-row gap-2 mt-4">
          <Link
            to={`${ledgerPath(ledgerId, "budget")}?edit=1`}
            className="flex-1 text-center text-sm font-medium px-3 py-2 rounded-md bg-white border border-black/10"
          >
            Edit Limit
          </Link>
          <button
            type="button"
            disabled={deleting}
            onClick={onDelete}
            className="flex-1 text-center text-sm font-medium px-3 py-2 rounded-md bg-red-600 text-white disabled:opacity-50"
          >
            {deleting ? "Menghapus…" : "Hapus Limit"}
          </button>
        </div>
      )}
    </article>
  );
}
