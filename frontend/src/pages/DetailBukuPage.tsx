import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import {
  ApiError,
  api,
  type Ledger,
  type LedgerMember,
  type RecentExpenseItem,
} from "../lib/api";
import { Alert, Button, EmptyState } from "../components/ui";
import { ledgerPath, scanReturnState } from "../lib/routes";
import { useSession } from "../context/SessionContext";
import { useToast } from "../context/ToastContext";
import {
  SiAddCircle,
  SiLink,
  SiMoreVert,
  SiWalletDetailed,
} from "@sargamicons/react/fill";
import { RecentExpenses } from "../components/RecentExpenses";
import { BudgetCard, type BudgetCardStatus } from "../components/BudgetCard";
import { InviteFriendsModal } from "../components/InviteFriendsModal";
import { ConfirmModal } from "../components/ConfirmModal";
import { DropdownMenu } from "../components/DropdownMenu";
import { formatCurrency } from "../lib/money";

type LedgerDetail = Ledger & { members: LedgerMember[] };

export function DetailBukuPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { ledgerId } = useParams();
  const { session } = useSession();
  const { showToast } = useToast();

  const [ledger, setLedger] = useState<LedgerDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [budgetStatus, setBudgetStatus] = useState<BudgetCardStatus | null>(null);
  const [budgetDeleting, setBudgetDeleting] = useState(false);
  const [actionError, setActionError] = useState("");
  const [confirmDeleteBudgetOpen, setConfirmDeleteBudgetOpen] = useState(false);
  const [inviteModalOpen, setInviteModalOpen] = useState(false);

  // Tracker management states
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameValue, setRenameValue] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState("");
  const [confirmDeleteBookOpen, setConfirmDeleteBookOpen] = useState(false);
  const [deleteBookBusy, setDeleteBookBusy] = useState(false);
  const [confirmLeaveOpen, setConfirmLeaveOpen] = useState(false);
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [kickTarget, setKickTarget] = useState<LedgerMember | null>(null);
  const [kickBusy, setKickBusy] = useState(false);

  const [items, setItems] = useState<RecentExpenseItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsLoadingMore, setItemsLoadingMore] = useState(false);
  const [itemsError, setItemsError] = useState("");
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [itemsReloadTrigger, setItemsReloadTrigger] = useState(0);
  const itemsLoadingMoreRef = useRef(false);
  const activeLedgerIdRef = useRef(ledgerId);
  activeLedgerIdRef.current = ledgerId;

  useEffect(() => {
    if (!renameOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !renameBusy) setRenameOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [renameOpen, renameBusy]);

  useEffect(() => {
    if (!ledgerId) {
      setError("ID buku tidak ditemukan.");
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .ledger(ledgerId)
      .then((data) => {
        if (cancelled) return;
        setLedger(data);
        if (data.type === "tracker") {
          api
            .budgetStatus(ledgerId)
            .then((status) => {
              if (cancelled) return;
              if (status.limit_minor != null) {
                setBudgetStatus({
                  ...status,
                  limit_minor: status.limit_minor,
                });
              } else {
                setBudgetStatus(null);
              }
            })
            .catch(() => {
              if (!cancelled) setBudgetStatus(null);
            });
        } else {
          setBudgetStatus(null);
        }
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(
            cause instanceof ApiError
              ? cause.message
              : "Tidak dapat memuat detail buku.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ledgerId]);

  useEffect(() => {
    if (!ledgerId) return;

    let cancelled = false;
    itemsLoadingMoreRef.current = false;
    setItemsLoadingMore(false);
    setItems([]);
    setNextCursor(null);
    setItemsError("");
    setItemsLoading(true);
    api
      .recentExpenseItems(ledgerId, 20)
      .then((data) => {
        if (cancelled) return;
        setItems(data.items);
        setNextCursor(data.next_cursor);
      })
      .catch((cause) => {
        if (!cancelled) {
          setItemsError(
            cause instanceof ApiError
              ? cause.message
              : "Tidak dapat memuat riwayat pengeluaran.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) setItemsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [itemsReloadTrigger, ledgerId]);

  const loadNextItems = useCallback(async () => {
    if (!ledgerId || !nextCursor || itemsLoadingMoreRef.current) return;

    const requestedLedgerId = ledgerId;
    itemsLoadingMoreRef.current = true;
    setItemsLoadingMore(true);
    setItemsError("");
    try {
      const data = await api.recentExpenseItems(requestedLedgerId, 20, nextCursor);
      if (activeLedgerIdRef.current !== requestedLedgerId) return;
      setItems((current) => {
        const existingIds = new Set(current.map((item) => item.id));
        return [...current, ...data.items.filter((item) => !existingIds.has(item.id))];
      });
      setNextCursor(data.next_cursor);
    } catch (cause) {
      if (activeLedgerIdRef.current === requestedLedgerId) {
        setItemsError(
          cause instanceof ApiError
            ? cause.message
            : "Tidak dapat memuat riwayat pengeluaran.",
        );
      }
    } finally {
      if (activeLedgerIdRef.current === requestedLedgerId) {
        itemsLoadingMoreRef.current = false;
        setItemsLoadingMore(false);
      }
    }
  }, [ledgerId, nextCursor]);

  const retryItems = useCallback(() => {
    if (nextCursor) {
      void loadNextItems();
    } else {
      setItemsReloadTrigger((current) => current + 1);
    }
  }, [loadNextItems, nextCursor]);

  if (loading) {
    return (
      <div
        role="status"
        aria-live="polite"
        aria-label="Memuat detail buku…"
        className="flex flex-col items-center gap-4 py-4 animate-pulse motion-reduce:animate-none"
      >
        <div className="w-14 h-14 rounded-full bg-olive-200" />
        <div className="h-5 w-32 rounded bg-olive-200" />
        <div className="h-8 w-44 rounded bg-olive-200" />
        <div className="w-full grid grid-cols-3 gap-4 mt-2">
          <div className="h-20 rounded-lg bg-olive-200/80" />
          <div className="h-20 rounded-lg bg-olive-200/80" />
          <div className="h-20 rounded-lg bg-olive-200/80" />
        </div>
        <span className="sr-only">Memuat detail buku…</span>
      </div>
    );
  }

  if (error || !ledger || !ledgerId) {
    return (
      <EmptyState
        title="Buku tidak tersedia"
        icon="alert"
        action={
          <Link className="small-button" to="/app/books">
            Kembali ke daftar buku
          </Link>
        }
      >
        {error || "Buku ini tidak dapat dibuka."}
      </EmptyState>
    );
  }

  const isTracker = ledger.type === "tracker";
  const isOwner = ledger.role === "owner";
  const ownerMember = ledger.members.find((member) => member.role === "owner");
  const nonOwnerMembers = ledger.members.filter((member) => member.role !== "owner");
  const showOwnerCard = isTracker && !isOwner && Boolean(ownerMember);
  const showMembersCard = isTracker && nonOwnerMembers.length > 0;
  const hasActiveBudget = isTracker && budgetStatus != null;
  const canInvite = isTracker && isOwner;
  const showCreateBudget = isTracker && !hasActiveBudget;
  const actionCount = 1 + (canInvite ? 1 : 0) + (showCreateBudget ? 1 : 0);
  const gridColsClass =
    actionCount === 3 ? "grid-cols-3" : actionCount === 2 ? "grid-cols-2" : "grid-cols-1";

  const handleDeleteBudget = async () => {
    if (!budgetStatus || budgetDeleting) return;
    setBudgetDeleting(true);
    setActionError("");
    try {
      await api.deleteBudget(ledger.id, budgetStatus.period);
      setBudgetStatus(null);
      setConfirmDeleteBudgetOpen(false);
      showToast({ message: "Target anggaran dihapus." });
    } catch (cause) {
      setActionError(
        cause instanceof ApiError ? cause.message : "Gagal menghapus batas anggaran.",
      );
    } finally {
      setBudgetDeleting(false);
    }
  };

  const handleRenameSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = renameValue.trim();
    if (!trimmed) {
      setRenameError("Nama buku wajib diisi.");
      return;
    }
    setRenameBusy(true);
    setRenameError("");
    try {
      const updated = await api.updateLedger(ledger.id, { name: trimmed });
      setLedger(updated);
      setRenameOpen(false);
      showToast({ message: "Nama buku berhasil diperbarui.", tone: "success" });
    } catch (cause) {
      setRenameError(
        cause instanceof ApiError ? cause.message : "Gagal memperbarui nama buku.",
      );
    } finally {
      setRenameBusy(false);
    }
  };

  const handleDeleteBook = async () => {
    setDeleteBookBusy(true);
    setActionError("");
    try {
      await api.deleteLedger(ledger.id);
      setConfirmDeleteBookOpen(false);
      showToast({ message: `Buku "${ledger.name}" berhasil dihapus.` });
      navigate("/app/books", { replace: true });
    } catch (cause) {
      setActionError(
        cause instanceof ApiError ? cause.message : "Gagal menghapus buku.",
      );
      setConfirmDeleteBookOpen(false);
    } finally {
      setDeleteBookBusy(false);
    }
  };

  const handleLeaveBook = async () => {
    setLeaveBusy(true);
    setActionError("");
    try {
      await api.leaveLedger(ledger.id);
      setConfirmLeaveOpen(false);
      showToast({ message: `Kamu telah keluar dari buku "${ledger.name}".` });
      navigate("/app/books", { replace: true });
    } catch (cause) {
      setActionError(
        cause instanceof ApiError ? cause.message : "Gagal keluar dari buku.",
      );
      setConfirmLeaveOpen(false);
    } finally {
      setLeaveBusy(false);
    }
  };

  const handleKickMember = async () => {
    if (!kickTarget) return;
    setKickBusy(true);
    setActionError("");
    try {
      await api.kickMember(ledger.id, kickTarget.id);
      setLedger((current) =>
        current
          ? {
              ...current,
              members: current.members.filter((item) => item.id !== kickTarget.id),
              member_count: Math.max(1, current.member_count - 1),
            }
          : current,
      );
      showToast({
        message: `${kickTarget.display_name || kickTarget.username} dikeluarkan dari buku.`,
      });
      setKickTarget(null);
    } catch (cause) {
      setActionError(
        cause instanceof ApiError ? cause.message : "Gagal mengeluarkan anggota.",
      );
      setKickTarget(null);
    } finally {
      setKickBusy(false);
    }
  };

  const menuItems = isOwner
    ? [
        {
          label: "Ubah nama buku",
          onSelect: () => {
            setRenameValue(ledger.name);
            setRenameError("");
            setRenameOpen(true);
          },
        },
        {
          label: "Hapus buku",
          danger: true,
          onSelect: () => setConfirmDeleteBookOpen(true),
        },
      ]
    : [
        {
          label: "Keluar dari buku",
          danger: true,
          onSelect: () => setConfirmLeaveOpen(true),
        },
      ];

  return (
    <section className="pb-6">
      <div className="relative flex flex-col mb-5 items-center mx-auto w-full">
        {isTracker && (
          <div className="absolute right-0 top-0">
            <DropdownMenu
              label="Menu buku"
              align="right"
              trigger={<SiMoreVert className="text-xl" />}
              items={menuItems}
            />
          </div>
        )}
        <p className="text-5xl mb-3">🧾</p>
        <h1 className="text-xl font-bold capitalize">{ledger.name}</h1>
        <h1 className="text-3xl font-bold tabular-nums">
          {formatCurrency(ledger.sum_spend, ledger.currency)}
        </h1>
      </div>

      <div className={`w-full my-3 grid gap-4 ${gridColsClass}`}>
        <Link
          to={ledgerPath(ledger.id, "scan")}
          state={scanReturnState(`${location.pathname}${location.search}`)}
          className="flex flex-col items-center gap-2 active:scale-[0.98] transition-transform duration-100"
        >
          <span className="flex rounded-md items-center justify-center bg-(--color-accent) p-4 w-fit">
            <SiAddCircle className="text-xl text-white" aria-hidden="true" />
          </span>
          <span className="text-center font-medium">Pengeluaran</span>
        </Link>

        {canInvite && (
          <button
            type="button"
            aria-label="Undang teman"
            onClick={() => setInviteModalOpen(true)}
            className="flex flex-col items-center gap-2 active:scale-[0.98] transition-transform duration-100"
          >
            <span className="flex rounded-md items-center justify-center bg-(--color-accent) p-4 w-fit">
              <SiLink className="text-xl text-white" aria-hidden="true" />
            </span>
            <span className="text-center font-medium">Undang teman</span>
          </button>
        )}

        {showCreateBudget && (
          <Link
            to={ledgerPath(ledger.id, "budget")}
            className="flex flex-col items-center gap-2 active:scale-[0.98] transition-transform duration-100"
          >
            <span className="flex rounded-md items-center justify-center bg-(--color-accent) p-4 w-fit">
              <SiWalletDetailed className="text-xl text-white" aria-hidden="true" />
            </span>
            <span className="text-center font-medium">Buat Anggaran</span>
          </Link>
        )}
      </div>

      {actionError && (
        <Alert variant="error" onDismiss={() => setActionError("")} className="mt-3">
          {actionError}
        </Alert>
      )}

      {hasActiveBudget && budgetStatus && (
        <BudgetCard
          ledgerId={ledger.id}
          currency={ledger.currency}
          status={budgetStatus}
          canManage={isOwner}
          deleting={budgetDeleting}
          onDelete={() => setConfirmDeleteBudgetOpen(true)}
        />
      )}

      {showOwnerCard && ownerMember && (
        <div className="flex flex-col bg-white divide-y divide-gray-100 rounded-lg overflow-hidden mt-6">
          <p className="px-5 py-3 font-bold">Pemilik Buku</p>
          <div className="flex bg-olive-200 flex-row gap-4 items-center px-5 py-3">
            <strong>{ownerMember.display_name || ownerMember.username}</strong>
            <small>@{ownerMember.username}</small>
          </div>
        </div>
      )}

      {showMembersCard && (
        <ul className="flex flex-col bg-white divide-y divide-gray-100 rounded-lg overflow-hidden mt-6">
          <p className="px-5 py-3 font-bold">Teman Terlibat</p>
          {nonOwnerMembers.map((member) => {
            const isSelf = member.id === session?.user.id;
            return (
              <li
                className="flex bg-olive-200 flex-row gap-3 items-center justify-between px-5 py-3"
                key={member.id}
              >
                <div className="flex flex-row gap-3 items-center min-w-0">
                  <strong className="truncate">
                    {isSelf ? "Kamu" : member.display_name || member.username}
                  </strong>
                  <small className="opacity-70 shrink-0">@{member.username}</small>
                </div>
                {isOwner && !isSelf && (
                  <button
                    type="button"
                    onClick={() => setKickTarget(member)}
                    className="min-h-9 px-3 py-1 rounded-md bg-white text-red-700 text-xs font-semibold shrink-0 active:scale-[0.98] transition-transform duration-100"
                  >
                    Keluarkan
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}

      <RecentExpenses
        ledgerId={ledger.id}
        items={items}
        loading={itemsLoading}
        formatAmount={formatCurrency}
        error={itemsError}
        onRetry={retryItems}
        groupByMonth
        showAllLink={false}
        hasMore={Boolean(nextCursor)}
        loadingMore={itemsLoadingMore}
        onLoadMore={loadNextItems}
      />

      {renameOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Ubah nama buku"
          onClick={(event) => {
            if (event.target === event.currentTarget && !renameBusy) setRenameOpen(false);
          }}
        >
          <form
            onSubmit={handleRenameSubmit}
            className="bg-white rounded-xl w-full max-w-sm p-5 shadow-lg"
            noValidate
          >
            <h2 className="text-lg font-bold">Ubah Nama Buku</h2>
            {renameError && (
              <Alert variant="error" onDismiss={() => setRenameError("")} className="mt-3">
                {renameError}
              </Alert>
            )}
            <div className="mt-4">
              <label htmlFor="rename-book-input" className="block text-sm font-medium mb-1">
                Nama Buku Baru
              </label>
              <input
                id="rename-book-input"
                type="text"
                required
                maxLength={60}
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                className="w-full px-4 py-3 bg-olive-200 rounded-md"
              />
            </div>
            <div className="flex flex-row gap-2 mt-5">
              <Button
                type="button"
                variant="secondary"
                className="flex-1"
                disabled={renameBusy}
                onClick={() => setRenameOpen(false)}
              >
                Batal
              </Button>
              <Button
                type="submit"
                variant="primary"
                className="flex-1"
                loading={renameBusy}
                disabled={renameBusy}
              >
                Simpan
              </Button>
            </div>
          </form>
        </div>
      )}

      <ConfirmModal
        open={confirmDeleteBudgetOpen}
        title="Hapus Target Anggaran"
        description="Apakah kamu yakin ingin menghapus limit anggaran ini?"
        confirmLabel="Hapus"
        danger
        busy={budgetDeleting}
        onConfirm={() => void handleDeleteBudget()}
        onCancel={() => setConfirmDeleteBudgetOpen(false)}
      />

      <ConfirmModal
        open={confirmDeleteBookOpen}
        title="Hapus Buku"
        description={`Hapus buku "${ledger.name}" beserta seluruh catatan pengeluarannya? Tindakan ini tidak dapat dibatalkan.`}
        confirmLabel="Hapus Buku"
        danger
        busy={deleteBookBusy}
        onConfirm={() => void handleDeleteBook()}
        onCancel={() => setConfirmDeleteBookOpen(false)}
      />

      <ConfirmModal
        open={confirmLeaveOpen}
        title="Keluar dari Buku"
        description={`Kamu yakin ingin keluar dari buku "${ledger.name}"?`}
        confirmLabel="Keluar dari Buku"
        danger
        busy={leaveBusy}
        onConfirm={() => void handleLeaveBook()}
        onCancel={() => setConfirmLeaveOpen(false)}
      />

      <ConfirmModal
        open={Boolean(kickTarget)}
        title="Keluarkan Anggota"
        description={`Keluarkan ${kickTarget?.display_name || kickTarget?.username || "anggota"} dari buku "${ledger.name}"?`}
        confirmLabel="Keluarkan"
        danger
        busy={kickBusy}
        onConfirm={() => void handleKickMember()}
        onCancel={() => setKickTarget(null)}
      />

      {inviteModalOpen && (
        <InviteFriendsModal
          ledgerId={ledger.id}
          ledgerName={ledger.name}
          onClose={() => setInviteModalOpen(false)}
        />
      )}
    </section>
  );
}
