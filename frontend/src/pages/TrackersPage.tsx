import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ApiError, api, type Ledger } from "../lib/api";
import { useToast } from "../context/ToastContext";
import { Alert, Button, ErrorState, Icon } from "../components/ui";
import { SiSearch } from "@sargamicons/react/line";
import { SiAddCircle, SiClose, SiLink } from "@sargamicons/react/fill";
import { formatCurrency as money } from "../lib/money";

export function TrackersPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [ledgers, setLedgers] = useState<Ledger[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadTrigger, setReloadTrigger] = useState(0);
  const [search, setSearch] = useState("");
  const [joinOpen, setJoinOpen] = useState(() => Boolean(searchParams.get("join")));
  const [joinCode, setJoinCode] = useState(() => (searchParams.get("join") ?? "").toUpperCase());
  const [joinBusy, setJoinBusy] = useState(false);
  const [joinError, setJoinError] = useState("");

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .ledgers()
      .then((data) => {
        if (!cancelled) setLedgers(data.ledgers);
      })
      .catch(() => {
        if (!cancelled) setError("Tidak dapat memuat daftar buku.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [reloadTrigger]);

  const closeJoinModal = () => {
    if (joinBusy) return;
    setJoinOpen(false);
    if (searchParams.has("join")) {
      setSearchParams({}, { replace: true });
    }
  };

  useEffect(() => {
    if (!joinOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !joinBusy) {
        setJoinOpen(false);
        if (searchParams.has("join")) {
          setSearchParams({}, { replace: true });
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [joinOpen, joinBusy, searchParams, setSearchParams]);

  const handleJoin = async (event: FormEvent) => {
    event.preventDefault();
    const cleaned = joinCode.trim().toUpperCase();
    if (!cleaned) {
      setJoinError("Masukkan kode undangan terlebih dahulu.");
      return;
    }
    setJoinBusy(true);
    setJoinError("");
    try {
      const res = await api.joinTracker(cleaned);
      setJoinOpen(false);
      setJoinCode("");
      if (searchParams.has("join")) {
        setSearchParams({}, { replace: true });
      }
      showToast({ message: "Berhasil bergabung ke buku bersama.", tone: "success" });
      navigate(`/app/books/${encodeURIComponent(res.ledger_id)}`);
    } catch (cause) {
      setJoinError(
        cause instanceof ApiError
          ? cause.message
          : "Kode undangan tidak valid atau gagal bergabung.",
      );
    } finally {
      setJoinBusy(false);
    }
  };

  const filteredLedgers = search.trim()
    ? ledgers.filter((item) => item.name.toLowerCase().includes(search.trim().toLowerCase()))
    : ledgers;

  return (
    <section className="flex flex-col gap-4 pb-6">
      {error ? (
        <ErrorState
          title="Gagal memuat daftar buku"
          message={error}
          onRetry={() => setReloadTrigger((prev) => prev + 1)}
        />
      ) : loading ? (
        <div
          role="status"
          aria-live="polite"
          aria-label="Memuat daftar buku…"
          className="flex flex-col gap-4 animate-pulse motion-reduce:animate-none"
        >
          <div className="h-12 w-full rounded-md bg-olive-200/80" />
          <div className="grid grid-cols-2 gap-3">
            {Array.from({ length: 4 }).map((_, index) => (
              <div key={index} className="h-32 rounded-xl bg-white border border-black/5 p-4 flex flex-col justify-between">
                <div className="w-8 h-8 rounded-full bg-olive-200" />
                <div className="space-y-2">
                  <div className="h-4 w-24 rounded bg-olive-200" />
                  <div className="h-4 w-20 rounded bg-olive-100" />
                </div>
              </div>
            ))}
          </div>
          <span className="sr-only">Memuat daftar buku…</span>
        </div>
      ) : (
        <div className="w-full">
          {ledgers.length === 0 ? (
            <p className="text-sm opacity-70 text-center py-2">
              Belum ada buku. Kamu bisa membuat atau bergabung dengan buku bersama di bawah ini.
            </p>
          ) : (
            <div className="flex flex-row items-center gap-2 bg-olive-200 px-3.5 py-2.5 mb-4 rounded-lg">
              <SiSearch className="text-xl text-olive-600 shrink-0" aria-hidden="true" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari Buku"
                aria-label="Cari buku"
                className="bg-transparent text-base w-full pl-1 outline-0"
              />
              {search && (
                <button
                  type="button"
                  aria-label="Hapus pencarian"
                  onClick={() => setSearch("")}
                  className="min-h-8 min-w-8 rounded-md grid place-items-center opacity-70 hover:opacity-100"
                >
                  <SiClose className="text-base" aria-hidden="true" />
                </button>
              )}
            </div>
          )}

          {search.trim() && filteredLedgers.length === 0 && (
            <p className="text-sm opacity-70 text-center py-4">
              Buku &ldquo;{search.trim()}&rdquo; tidak ditemukan.
            </p>
          )}

          <div className="grid grid-cols-2 gap-3 w-full">
            {filteredLedgers.map((ledger) => {
              const memberCountExcludingOwner = Math.max(0, ledger.member_count - 1);
              const badgeLabel =
                ledger.type === "personal"
                  ? "Pribadi"
                  : ledger.role === "owner"
                    ? `${memberCountExcludingOwner} anggota`
                    : "Diikuti";
              const badgeTone =
                ledger.type === "personal"
                  ? "bg-olive-200 text-(--color-primary)"
                  : ledger.role === "owner"
                    ? "bg-(--color-accent)/15 text-(--color-accent)"
                    : "bg-amber-100 text-amber-900";

              return (
                <Link
                  className="flex flex-col justify-between bg-white px-4 py-4 rounded-xl border border-black/5 active:scale-[0.98] transition-transform duration-100"
                  to={`/app/books/${encodeURIComponent(ledger.id)}`}
                  key={ledger.id}
                >
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div
                      className="w-9 h-9 rounded-lg bg-olive-100 text-(--color-primary) grid place-items-center shrink-0"
                      aria-hidden="true"
                    >
                      <Icon name="tracker" size={18} />
                    </div>
                    <span className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${badgeTone}`}>
                      {badgeLabel}
                    </span>
                  </div>
                  <div className="flex flex-col capitalize min-w-0">
                    <p className="text-base font-bold text-black/60 truncate">{ledger.name}</p>
                    <p className="text-base font-bold tabular-nums">
                      {money(ledger.sum_spend, ledger?.currency ?? "IDR")}
                    </p>
                  </div>
                </Link>
              );
            })}
            <Link
              className="flex flex-col items-center justify-center gap-2 min-h-32 bg-(--color-accent)/20 px-4 py-4 rounded-xl active:scale-[0.98] transition-transform duration-100"
              to="/app/books/create"
            >
              <SiAddCircle className="text-4xl text-(--color-accent)" aria-hidden="true" />
              <p className="text-base font-bold">Buat Buku</p>
            </Link>
            <button
              type="button"
              onClick={() => {
                setJoinError("");
                setJoinOpen(true);
              }}
              className="flex flex-col items-center justify-center gap-2 min-h-32 bg-olive-200 px-4 py-4 rounded-xl active:scale-[0.98] transition-transform duration-100"
            >
              <SiLink className="text-4xl text-(--color-primary)" aria-hidden="true" />
              <p className="text-base font-bold">Gabung Buku</p>
            </button>
          </div>
        </div>
      )}

      {joinOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Gabung buku bersama"
          onClick={(event) => {
            if (event.target === event.currentTarget) closeJoinModal();
          }}
        >
          <form onSubmit={handleJoin} className="bg-white rounded-xl w-full max-w-md p-5 shadow-lg">
            <h2 className="text-lg font-bold">Gabung Buku Bersama</h2>
            <p className="text-sm opacity-75 mt-1">
              Masukkan kode undangan yang diberikan oleh pemilik buku tracker.
            </p>

            {joinError && (
              <Alert variant="error" onDismiss={() => setJoinError("")} className="mt-3">
                {joinError}
              </Alert>
            )}

            <div className="mt-4">
              <label htmlFor="join-code" className="block text-sm font-medium mb-1">
                Kode Undangan
              </label>
              <input
                id="join-code"
                type="text"
                required
                value={joinCode}
                onChange={(e) => setJoinCode(e.target.value.toUpperCase())}
                placeholder="Contoh: ABCD1234EF"
                className="bg-transparent border-2 border-(--color-accent) px-4 py-3 rounded-md w-full tracking-wider uppercase tabular-nums"
              />
            </div>

            <div className="flex flex-row gap-2 mt-5">
              <Button
                type="button"
                variant="secondary"
                className="flex-1 active:scale-[0.98] transition-transform duration-100"
                disabled={joinBusy}
                onClick={closeJoinModal}
              >
                Tutup
              </Button>
              <Button
                type="submit"
                variant="primary"
                className="flex-1 active:scale-[0.98] transition-transform duration-100"
                loading={joinBusy}
                disabled={joinBusy}
              >
                Gabung
              </Button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
