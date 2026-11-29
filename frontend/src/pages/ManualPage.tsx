import { useEffect, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  api,
  ApiError,
  type Category,
  type Currency,
  type ReceiptItem,
} from "../lib/api";
import { useLedger } from "../context/LedgerContext";
import { ledgerPath, resolveExpenseCompleteTarget } from "../lib/routes";
import { ExpenseEditor } from "../components/ExpenseEditor";
import { Alert, Button, EmptyState, LoadingState } from "../components/ui";
import { ConfirmModal } from "../components/ConfirmModal";
import { FormSkeleton } from "../components/FormSkeleton";
import { useToast } from "../context/ToastContext";

const localDate = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
};

const newItem = (): ReceiptItem => ({
  name: "",
  qty_milli: 1000,
  unit_price_minor: null,
  amount_minor: 0,
  category_id: null,
});

export function ManualPage() {
  const { ledger, loading: ledgerLoading, permissions } = useLedger();
  const { showToast } = useToast();
  const navigate = useNavigate();
  const location = useLocation();
  const [merchantName, setMerchantName] = useState("");
  const [purchasedOn, setPurchasedOn] = useState(localDate);
  const [currency, setCurrency] = useState(ledger?.currency ?? "IDR");
  const [totalMinor, setTotalMinor] = useState<number | null>(null);
  const [note, setNote] = useState("");
  const [fxRate, setFxRate] = useState("");
  const [items, setItems] = useState<ReceiptItem[]>([newItem()]);
  const [categories, setCategories] = useState<Category[]>([]);
  const [currencies, setCurrencies] = useState<Currency[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);

  useEffect(() => {
    if (!ledger) return;
    let cancelled = false;
    setCurrency(ledger.currency);
    setLoading(true);
    Promise.all([api.categories(ledger.id), api.currencies()])
      .then(([categoryData, currencyData]) => {
        if (cancelled) return;
        setCategories(categoryData.categories);
        setCurrencies(currencyData.currencies);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof ApiError ? err.message : "Data form tidak dapat dimuat.");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ledger]);

  const updateItem = (index: number, patch: Partial<ReceiptItem>) => {
    setItems((previous) =>
      previous.map((item, currentIndex) =>
        currentIndex === index ? { ...item, ...patch } : item,
      ),
    );
  };

  const createCategory = async (name: string) => {
    if (!ledger) throw new Error("Buku tidak ditemukan.");
    const category = await api.createCategory(ledger.id, name);
    setCategories((previous) => [...previous, category]);
    return category;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!ledger) return;
    setError("");

    if (totalMinor == null || totalMinor <= 0) {
      setError("Total pengeluaran harus lebih dari nol.");
      return;
    }
    if (!items.length || items.some((item) => !item.name.trim())) {
      setError("Isi nama untuk setiap item atau hapus item yang kosong.");
      return;
    }
    if (items.some((item) => !Number.isSafeInteger(item.amount_minor) || item.amount_minor < 0)) {
      setError("Subtotal item tidak valid untuk mata uang yang dipilih.");
      return;
    }

    setBusy(true);
    try {
      await api.manualReceipt(ledger.id, {
        purchased_on: purchasedOn,
        currency,
        amount_minor: totalMinor,
        merchant_name: merchantName.trim() || undefined,
        note: note.trim() || undefined,
        fx_rate: fxRate.trim() || undefined,
        items: items.map((item) => ({
          name: item.name.trim(),
          qty_milli: item.qty_milli,
          unit_price_minor: item.unit_price_minor ?? null,
          amount_minor: item.amount_minor,
          category_id: item.category_id ?? null,
        })),
      });
      showToast({
        message: "Pengeluaran berhasil disimpan.",
        tone: "success",
      });
      navigate(resolveExpenseCompleteTarget(location.state, ledgerPath(ledger.id, "history")), {
        replace: true,
      });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Catatan gagal disimpan.");
    } finally {
      setBusy(false);
    }
  };

  const isDirty =
    merchantName.trim() !== "" ||
    totalMinor !== null ||
    note.trim() !== "" ||
    items.some((i) => i.name.trim() !== "" || (i.amount_minor != null && i.amount_minor > 0));

  useEffect(() => {
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  if (ledgerLoading) {
    return <LoadingState label="Memuat buku…" />;
  }

  if (!ledger) {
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
        Pilih buku aktif terlebih dahulu untuk mencatat pengeluaran.
      </EmptyState>
    );
  }

  if (loading) return <FormSkeleton label="Memuat form pengeluaran…" />;

  const ledgerMinorUnit =
    currencies.find((item) => item.code === ledger.currency)?.minor_unit ?? 0;

  const leavePage = () => {
    navigate(resolveExpenseCompleteTarget(location.state, ledgerPath(ledger.id, "history")), {
      replace: true,
    });
  };

  return (
    <section className="manual-page">

      {error && (
        <Alert variant="error" onDismiss={() => setError("")} className="mt-4">
          {error}
        </Alert>
      )}

      <form className="flex flex-col gap-3 pb-24" onSubmit={submit}>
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
          onAddItem={() => setItems((previous) => [...previous, newItem()])}
          onUpdateItem={updateItem}
          onRemoveItem={(index) =>
            setItems((previous) => previous.filter((_, currentIndex) => currentIndex !== index))
          }
          onRestoreItem={(index, restored) =>
            setItems((previous) => {
              const next = [...previous];
              next.splice(Math.min(index, next.length), 0, restored);
              return next;
            })
          }
          categories={categories}
          currencies={currencies}
          ledgerCurrency={ledger.currency}
          ledgerMinorUnit={ledgerMinorUnit}
          canCreateCategory={permissions.canManage}
          onCreateCategory={createCategory}
          fxRateRequired={false}
        />
        <div className="sticky bottom-0 z-20 -mx-4 px-4 py-3 bg-olive-100/95 backdrop-blur-xs border-t border-black/10 flex flex-row gap-2">
          <Button
            type="button"
            variant="secondary"
            disabled={busy}
            className="flex-1 active:scale-[0.98] transition-transform duration-100"
            onClick={() => {
              if (isDirty) {
                setConfirmCancelOpen(true);
              } else {
                leavePage();
              }
            }}
          >
            Batal
          </Button>
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            disabled={busy}
            className="flex-2 active:scale-[0.98] transition-transform duration-100"
          >
            Simpan pengeluaran
          </Button>
        </div>
      </form>

      <ConfirmModal
        open={confirmCancelOpen}
        title="Batalkan input?"
        description="Perubahan yang sudah kamu tulis belum disimpan dan akan hilang."
        confirmLabel="Ya, batalkan"
        cancelLabel="Lanjut mengisi"
        danger
        onConfirm={() => {
          setConfirmCancelOpen(false);
          leavePage();
        }}
        onCancel={() => setConfirmCancelOpen(false)}
      />
    </section>
  );
}
