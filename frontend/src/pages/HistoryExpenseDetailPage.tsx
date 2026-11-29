import { useCallback, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  api,
  ApiError,
  type Category,
  type Currency,
  type ReceiptDetail,
  type ReceiptItem,
} from "../lib/api";
import { useLedger } from "../context/LedgerContext";
import { useToast } from "../context/ToastContext";
import { ledgerPath } from "../lib/routes";
import { ExpenseEditor } from "../components/ExpenseEditor";
import { ConfirmModal } from "../components/ConfirmModal";
import { FormSkeleton } from "../components/FormSkeleton";
import { Alert, Button, EmptyState, Icon, StatusBadge } from "../components/ui";

export function HistoryExpenseDetailPage() {
  const { ledgerId, receiptId } = useParams<{ ledgerId: string; receiptId: string }>();
  const navigate = useNavigate();
  const { ledger, permissions } = useLedger();
  const { showToast } = useToast();
  const [receipt, setReceipt] = useState<ReceiptDetail | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [merchantName, setMerchantName] = useState("");
  const [purchasedOn, setPurchasedOn] = useState("");
  const [currency, setCurrency] = useState("IDR");
  const [totalMinor, setTotalMinor] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [fxRate, setFxRate] = useState("");
  const [items, setItems] = useState<ReceiptItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmCancelEditOpen, setConfirmCancelEditOpen] = useState(false);

  const populateForm = useCallback((data: ReceiptDetail) => {
    setMerchantName(data.merchant_name || "");
    setPurchasedOn(data.purchased_on || "");
    setCurrency(data.currency || "IDR");
    setTotalMinor(data.total_minor);
    setNote(data.note || "");
    setFxRate(data.fx_rate || "");
    setItems(data.items);
  }, []);

  useEffect(() => {
    if (!ledgerId || !receiptId) {
      setError("Detail pengeluaran tidak ditemukan.");
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError("");

    Promise.all([api.receipt(receiptId), api.categories(ledgerId), api.currencies()])
      .then(([detail, categoryData, currencyData]) => {
        if (cancelled) return;
        setReceipt(detail);
        setCategories(categoryData.categories);
        setCurrencies(currencyData.currencies);
        populateForm(detail);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof ApiError ? err.message : "Tidak dapat memuat detail pengeluaran.",
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [ledgerId, populateForm, receiptId]);

  const isDirty = (() => {
    if (!receipt || !editing) return false;
    if ((receipt.merchant_name || "") !== merchantName.trim()) return true;
    if ((receipt.purchased_on || "") !== purchasedOn) return true;
    if ((receipt.currency || "IDR") !== currency) return true;
    if (receipt.total_minor !== totalMinor) return true;
    if ((receipt.note || "") !== note.trim()) return true;
    if ((receipt.fx_rate || "") !== fxRate.trim()) return true;
    if (receipt.items.length !== items.length) return true;
    for (let i = 0; i < items.length; i++) {
      const orig = receipt.items[i];
      const cur = items[i];
      if (!orig) return true;
      if (orig.name !== cur.name) return true;
      if (orig.amount_minor !== cur.amount_minor) return true;
      if ((orig.unit_price_minor ?? null) !== (cur.unit_price_minor ?? null)) return true;
      if (orig.category_id !== cur.category_id) return true;
      if (orig.qty_milli !== cur.qty_milli) return true;
    }
    return false;
  })();

  const updateItem = (index: number, patch: Partial<ReceiptItem>) => {
    setItems((current) =>
      current.map((item, currentIndex) =>
        currentIndex === index ? { ...item, ...patch } : item,
      ),
    );
  };

  const createCategory = async (name: string) => {
    if (!ledgerId) throw new Error("Buku tidak ditemukan.");
    const category = await api.createCategory(ledgerId, name);
    setCategories((current) => [...current, category]);
    return category;
  };

  const saveChanges = async () => {
    if (!receipt || !receiptId) return;
    setSaving(true);
    setError("");

    try {
      const updated = await api.patchReceipt(receiptId, {
        expected_updated_at: receipt.updated_at,
        merchant_name: merchantName.trim() || null,
        purchased_on: purchasedOn || null,
        currency,
        total_minor: totalMinor,
        note: note.trim() || null,
        fx_rate: fxRate.trim() || null,
        items: items.map((item) => ({
          id: item.id,
          name: item.name.trim() || "Item",
          qty_milli: item.qty_milli || 1000,
          unit_price_minor: item.unit_price_minor ?? null,
          amount_minor: Number(item.amount_minor) || 0,
          category_id: item.category_id || null,
        })),
      });

      setReceipt(updated);
      populateForm(updated);
      setEditing(false);
      showToast({
        message: "Pengeluaran berhasil diperbarui.",
        tone: "success",
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Gagal menyimpan perubahan pengeluaran.");
    } finally {
      setSaving(false);
    }
  };

  const applyCancelEditing = () => {
    if (receipt) populateForm(receipt);
    setEditing(false);
    setError("");
    setConfirmCancelEditOpen(false);
  };

  const cancelEditing = () => {
    if (isDirty) {
      setConfirmCancelEditOpen(true);
      return;
    }
    applyCancelEditing();
  };

  const handleDelete = async () => {
    if (!receiptId || deleting) return;
    setDeleting(true);
    setError("");
    const targetHistoryPath = ledger ? ledgerPath(ledger.id, "history") : "/home";
    try {
      await api.deleteReceipt(receiptId);
      showToast({
        message: "Pengeluaran dihapus.",
        durationMs: 6000,
        actionLabel: "Urungkan",
        onAction: async () => {
          try {
            await api.restoreReceipt(receiptId);
            showToast({
              message: "Pengeluaran berhasil dipulihkan.",
              tone: "success",
            });
          } catch {
            showToast({
              message: "Gagal memulihkan pengeluaran.",
              tone: "error",
            });
          }
        },
      });
      navigate(targetHistoryPath, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Gagal menghapus pengeluaran.");
    } finally {
      setDeleting(false);
    }
  };

  if (loading) return <FormSkeleton label="Memuat detail pengeluaran…" />;

  const historyPath = ledger ? ledgerPath(ledger.id, "history") : "/app";
  if (!receipt) {
    return (
      <EmptyState
        title="Detail pengeluaran tidak tersedia"
        icon="alert"
        action={
          <Link className="small-button" to={historyPath}>
            Kembali ke Riwayat
          </Link>
        }
      >
        {error || "Catatan pengeluaran tidak dapat dimuat."}
      </EmptyState>
    );
  }

  const ledgerMinorUnit =
    currencies.find((item) => item.code === ledger?.currency)?.minor_unit ?? 0;

  return (
    <section className="receipt-review-page pb-24">

      <div className="flex flex-row mb-4 items-center justify-between gap-2">
        <StatusBadge status={receipt.status} />
        {permissions.canWrite && !editing && (
          <div className="flex flex-row items-center gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={deleting}
              className="active:scale-[0.98] transition-transform duration-100"
              onClick={() => {
                setError("");
                setEditing(true);
              }}
            >
              <Icon name="pencil" size={16} />
              <span>Edit</span>
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={deleting}
              disabled={deleting}
              className="active:scale-[0.98] transition-transform duration-100"
              onClick={() => void handleDelete()}
            >
              Hapus
            </Button>
          </div>
        )}
      </div>

      {error && (
        <Alert variant="error" onDismiss={() => setError("")} className="mb-4">
          {error}
        </Alert>
      )}

      <form
        className="review-form-column"
        onSubmit={(event) => {
          event.preventDefault();
          void saveChanges();
        }}
      >
        <ExpenseEditor
          merchantName={merchantName}
          onMerchantNameChange={setMerchantName}
          purchasedOn={purchasedOn}
          onPurchasedOnChange={setPurchasedOn}
          currency={currency}
          onCurrencyChange={setCurrency}
          totalMinor={totalMinor}
          onTotalMinorChange={setTotalMinor}
          note={note}
          onNoteChange={setNote}
          fxRate={fxRate}
          onFxRateChange={setFxRate}
          items={items}
          onAddItem={() =>
            setItems((current) => [
              ...current,
              {
                name: "",
                qty_milli: 1000,
                unit_price_minor: null,
                amount_minor: 0,
                category_id: categories[0]?.id ?? null,
              },
            ])
          }
          onUpdateItem={updateItem}
          onRemoveItem={(index) =>
            setItems((current) => current.filter((_, currentIndex) => currentIndex !== index))
          }
          onRestoreItem={(index, restored) =>
            setItems((current) => {
              const next = [...current];
              next.splice(Math.min(index, next.length), 0, restored);
              return next;
            })
          }
          categories={categories}
          currencies={currencies}
          ledgerCurrency={ledger?.currency || "IDR"}
          ledgerMinorUnit={ledgerMinorUnit}
          canCreateCategory={permissions.canManage}
          onCreateCategory={createCategory}
          fxDate={receipt.fx_date}
          fxSource={receipt.fx_source}
          readOnly={!editing}
        />

        {editing && (
          <div className="sticky bottom-0 z-20 -mx-4 px-4 py-3 bg-olive-100/95 backdrop-blur-xs border-t border-black/10 flex flex-row gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={saving}
              className="flex-1 active:scale-[0.98] transition-transform duration-100"
              onClick={cancelEditing}
            >
              Batal
            </Button>
            <Button
              type="submit"
              variant="primary"
              loading={saving}
              className="flex-2 active:scale-[0.98] transition-transform duration-100"
            >
              <Icon name="check" size={18} />
              <span>Simpan</span>
            </Button>
          </div>
        )}
      </form>

      <ConfirmModal
        open={confirmCancelEditOpen}
        title="Batalkan perubahan?"
        description="Perubahan yang kamu edit belum disimpan dan akan dikembalikan seperti semula."
        confirmLabel="Ya, batalkan"
        cancelLabel="Lanjut mengedit"
        danger
        onConfirm={applyCancelEditing}
        onCancel={() => setConfirmCancelEditOpen(false)}
      />
    </section>
  );
}
