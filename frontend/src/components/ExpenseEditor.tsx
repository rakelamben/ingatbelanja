import { useEffect, useRef, useState } from "react";
import {
  ApiError,
  type Category,
  type Currency,
  type ReceiptItem,
} from "../lib/api";
import { formatMinorMoney, majorInputToMinor, minorToMajorInput } from "../lib/money";
import { useToast } from "../context/ToastContext";
import { Alert, Button, Field, Icon, SelectField } from "./ui";

type ExpenseEditorProps = {
  merchantName: string;
  onMerchantNameChange: (value: string) => void;
  purchasedOn: string;
  onPurchasedOnChange: (value: string) => void;
  currency: string;
  onCurrencyChange: (value: string) => void;
  totalMinor: number | null;
  onTotalMinorChange: (value: number | null) => void;
  note: string;
  onNoteChange: (value: string) => void;
  fxRate: string;
  onFxRateChange: (value: string) => void;
  items: ReceiptItem[];
  onAddItem: () => void;
  onUpdateItem: (index: number, patch: Partial<ReceiptItem>) => void;
  onRemoveItem: (index: number) => void;
  onRestoreItem?: (index: number, item: ReceiptItem) => void;
  categories: Category[];
  currencies: Currency[];
  ledgerCurrency: string;
  ledgerMinorUnit: number;
  canCreateCategory: boolean;
  onCreateCategory: (name: string) => Promise<Category>;
  fxRateRequired?: boolean;
  selectedItemId?: string | null;
  fxDate?: string | null;
  fxSource?: string | null;
  readOnly?: boolean;
};

function formatChunkedMajor(value: number | null, minorUnit: number): string {
  if (value == null) return "";
  if (minorUnit === 0) {
    return new Intl.NumberFormat("id-ID", { maximumFractionDigits: 0 }).format(value);
  }
  return minorToMajorInput(value, minorUnit);
}

function stripChunking(raw: string, minorUnit: number): string {
  const trimmed = raw.replace(/\s+/g, "");
  if (minorUnit === 0) {
    return trimmed.replace(/\./g, "").replace(/,/g, "");
  }
  return trimmed.replace(/,/g, "");
}

function MinorAmountField({
  id,
  label,
  value,
  minorUnit,
  onChange,
  disabled = false,
  required = false,
  validatePositive = false,
}: {
  id: string;
  label: string;
  value: number | null;
  minorUnit: number;
  onChange: (value: number | null) => void;
  disabled?: boolean;
  required?: boolean;
  validatePositive?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  const [touched, setTouched] = useState(false);
  const [input, setInput] = useState(() => formatChunkedMajor(value, minorUnit));
  const lastValue = useRef(value);
  const lastUnit = useRef(minorUnit);

  useEffect(() => {
    if (value !== lastValue.current || minorUnit !== lastUnit.current) {
      setInput(focused ? minorToMajorInput(value, minorUnit) : formatChunkedMajor(value, minorUnit));
      lastValue.current = value;
      lastUnit.current = minorUnit;
    }
  }, [value, minorUnit, focused]);

  const inlineError =
    touched && !disabled
      ? validatePositive && (value == null || value <= 0)
        ? "Nominal harus lebih dari 0."
        : required && value == null
          ? "Nominal wajib diisi."
          : ""
      : "";

  return (
    <Field
      id={id}
      label={label}
      type="text"
      inputMode="decimal"
      required={required}
      disabled={disabled}
      error={inlineError || undefined}
      className="tabular-nums"
      value={input}
      onFocus={() => {
        setFocused(true);
        setInput(minorToMajorInput(value, minorUnit));
      }}
      onBlur={() => {
        setFocused(false);
        setTouched(true);
        setInput(formatChunkedMajor(value, minorUnit));
      }}
      onChange={(event) => {
        const nextValue = event.target.value;
        setInput(nextValue);
        const normalized = stripChunking(nextValue, minorUnit);
        const parsed = majorInputToMinor(normalized, minorUnit);
        if (!normalized) {
          lastValue.current = null;
          onChange(null);
        } else if (parsed !== null) {
          lastValue.current = parsed;
          onChange(parsed);
        }
      }}
    />
  );
}

export function ExpenseEditor({
  merchantName,
  onMerchantNameChange,
  purchasedOn,
  onPurchasedOnChange,
  currency,
  onCurrencyChange,
  totalMinor,
  onTotalMinorChange,
  note,
  onNoteChange,
  fxRate,
  onFxRateChange,
  items,
  onAddItem,
  onUpdateItem,
  onRemoveItem,
  onRestoreItem,
  categories,
  currencies,
  ledgerCurrency,
  ledgerMinorUnit,
  canCreateCategory,
  onCreateCategory,
  fxRateRequired = true,
  selectedItemId = null,
  fxDate = null,
  fxSource = null,
  readOnly = false,
}: ExpenseEditorProps) {
  const { showToast } = useToast();
  const currencyInfo = currencies.find((item) => item.code === currency);
  const currencyMinorUnit = currencyInfo?.minor_unit ?? 0;
  const sumItems = items.reduce((sum, item) => sum + (Number(item.amount_minor) || 0), 0);
  const hasDiscrepancy = items.length > 0 && totalMinor != null && totalMinor !== sumItems;
  const foreignCurrency = currency !== ledgerCurrency;

  const [showAdvanced, setShowAdvanced] = useState(
    () => foreignCurrency || Boolean(note.trim()),
  );
  const [totalManuallyEdited, setTotalManuallyEdited] = useState(false);
  const [touchedItemNames, setTouchedItemNames] = useState<Record<number, boolean>>({});
  const [creatingCategoryFor, setCreatingCategoryFor] = useState<number | null>(null);
  const [categoryName, setCategoryName] = useState("");
  const [categoryError, setCategoryError] = useState("");
  const [creatingCategory, setCreatingCategory] = useState(false);

  useEffect(() => {
    if (foreignCurrency || note.trim()) {
      setShowAdvanced(true);
    }
  }, [foreignCurrency, note]);

  const handleQtyChange = (index: number, item: ReceiptItem, rawQty: string) => {
    const nextQtyMilli = Math.max(1, Math.round(Number(rawQty) * 1000));
    const patch: Partial<ReceiptItem> = { qty_milli: nextQtyMilli };
    if (item.unit_price_minor != null && item.unit_price_minor > 0) {
      const nextSubtotal = Math.round((nextQtyMilli / 1000) * item.unit_price_minor);
      patch.amount_minor = nextSubtotal;
      if (!totalManuallyEdited && (totalMinor == null || totalMinor === sumItems)) {
        const nextTotal = sumItems - (Number(item.amount_minor) || 0) + nextSubtotal;
        onTotalMinorChange(nextTotal);
      }
    }
    onUpdateItem(index, patch);
  };

  const handleUnitPriceChange = (index: number, item: ReceiptItem, nextUnitPrice: number | null) => {
    const patch: Partial<ReceiptItem> = { unit_price_minor: nextUnitPrice };
    if (nextUnitPrice != null && nextUnitPrice > 0) {
      const nextSubtotal = Math.round(((item.qty_milli || 1000) / 1000) * nextUnitPrice);
      patch.amount_minor = nextSubtotal;
      if (!totalManuallyEdited && (totalMinor == null || totalMinor === sumItems)) {
        const nextTotal = sumItems - (Number(item.amount_minor) || 0) + nextSubtotal;
        onTotalMinorChange(nextTotal);
      }
    }
    onUpdateItem(index, patch);
  };

  const handleSubtotalChange = (index: number, item: ReceiptItem, nextSubtotal: number | null) => {
    const resolvedSubtotal = nextSubtotal ?? 0;
    onUpdateItem(index, { amount_minor: resolvedSubtotal });
    if (!totalManuallyEdited && (totalMinor == null || totalMinor === sumItems)) {
      const nextTotal = sumItems - (Number(item.amount_minor) || 0) + resolvedSubtotal;
      onTotalMinorChange(nextTotal > 0 ? nextTotal : null);
    }
  };

  const handleRemoveItemWithUndo = (index: number) => {
    const removed = items[index];
    onRemoveItem(index);
    if (removed && onRestoreItem) {
      showToast({
        message: `Item "${removed.name || "tanpa nama"}" dihapus.`,
        durationMs: 5000,
        actionLabel: "Urungkan",
        onAction: () => onRestoreItem(index, removed),
      });
    }
  };

  const createCategory = async (index: number) => {
    setCategoryError("");
    setCreatingCategory(true);
    try {
      const category = await onCreateCategory(categoryName.trim());
      onUpdateItem(index, { category_id: category.id });
      setCategoryName("");
      setCreatingCategoryFor(null);
    } catch (error) {
      setCategoryError(
        error instanceof ApiError ? error.message : "Kategori baru tidak dapat disimpan.",
      );
    } finally {
      setCreatingCategory(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="bg-white rounded-lg p-4 border border-black/5 flex flex-col gap-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field
            id="expense-merchant"
            label="Nama Toko / Merchant"
            value={merchantName}
            disabled={readOnly}
            onChange={(event) => onMerchantNameChange(event.target.value)}
            placeholder="Contoh: Superindo, Indomaret"
          />
          <Field
            id="expense-date"
            label="Tanggal Transaksi"
            type="date"
            required
            value={purchasedOn}
            disabled={readOnly}
            onChange={(event) => onPurchasedOnChange(event.target.value)}
          />
        </div>

        <MinorAmountField
          id="expense-total"
          label={`Total Transaksi (${currency})`}
          value={totalMinor}
          minorUnit={currencyMinorUnit}
          onChange={(next) => {
            setTotalManuallyEdited(true);
            onTotalMinorChange(next);
          }}
          disabled={readOnly}
          required
          validatePositive
        />

        {!readOnly && (
          <button
            type="button"
            aria-expanded={showAdvanced}
            onClick={() => setShowAdvanced((current) => !current)}
            className="self-start text-xs font-medium text-(--color-accent) py-1"
          >
            {showAdvanced
              ? "Sembunyikan opsi lanjutan"
              : "Opsi lanjutan · Mata uang & Catatan"}
          </button>
        )}

        {(showAdvanced || readOnly) && (
          <div className="flex flex-col gap-3 pt-2 border-t border-black/5">
            <SelectField
              id="expense-currency"
              label="Mata Uang"
              required
              value={currency}
              disabled={readOnly}
              onChange={(event) => onCurrencyChange(event.target.value)}
            >
              {currencies.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.code} ({item.name})
                </option>
              ))}
            </SelectField>
            <label className="ui-field-group" htmlFor="expense-note">
              <span className="ui-field-label">Catatan Tambahan</span>
              <textarea
                id="expense-note"
                className="ui-input"
                maxLength={1000}
                rows={2}
                value={note}
                disabled={readOnly}
                onChange={(event) => onNoteChange(event.target.value)}
                placeholder="Catatan belanja, keperluan kerja, dsb."
              />
            </label>
          </div>
        )}
      </div>

      {foreignCurrency && (
        <div
          className="bg-olive-200/70 rounded-lg p-4 border border-olive-300 flex flex-col gap-2"
          role="region"
          aria-label="Panel Konversi Valuta"
        >
          <div className="flex items-center gap-2 text-sm">
            <Icon name="chart" size={18} />
            <strong>Konversi Valuta Asing ({currency} → {ledgerCurrency})</strong>
          </div>
          <p className="text-xs opacity-75">
            Masukkan kurs 1 {currency} dalam {ledgerCurrency}. Kurs ini digunakan untuk total dan
            setiap item.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-1">
            <Field
              id="expense-fx-rate"
              label={`Kurs 1 ${currency} dalam ${ledgerCurrency}`}
              value={fxRate}
              disabled={readOnly}
              onChange={(event) => onFxRateChange(event.target.value)}
              placeholder="Contoh: 15500"
              required={fxRateRequired}
              help={fxDate ? `Sumber kurs: ${fxSource || "Sistem"} (${fxDate})` : undefined}
            />
            <div className="bg-white rounded-md p-3 flex flex-col justify-center">
              <small className="text-xs opacity-70">Estimasi Total Buku</small>
              <strong className="text-base tabular-nums">
                {totalMinor == null || !fxRate || !Number.isFinite(Number(fxRate))
                  ? "—"
                  : formatMinorMoney(
                      Math.round(
                        (totalMinor / 10 ** currencyMinorUnit) *
                          Number(fxRate) *
                          10 ** ledgerMinorUnit,
                      ),
                      ledgerCurrency,
                      ledgerMinorUnit,
                    )}
              </strong>
            </div>
          </div>
        </div>
      )}

      <div className="bg-white rounded-lg p-4 border border-black/5 flex flex-col gap-3">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold">Rincian Item Belanja ({items.length})</h2>
            <small className="text-xs opacity-70">
              {readOnly
                ? "Rincian barang pada pengeluaran ini."
                : "Subtotal dan total otomatis menyesuaikan saat harga diisi."}
            </small>
          </div>
          {!readOnly && (
            <Button
              type="button"
              variant="secondary"
              className="text-xs shrink-0 active:scale-[0.98] transition-transform duration-100"
              onClick={onAddItem}
            >
              <Icon name="plus" size={14} />
              <span>Tambah Item</span>
            </Button>
          )}
        </div>

        {hasDiscrepancy && (
          <div
            className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900"
            role="alert"
          >
            <Icon name="alert" size={16} />
            <div className="flex-1">
              <span className="tabular-nums">
                Jumlah rincian ({formatMinorMoney(sumItems, currency, currencyMinorUnit)}) berbeda
                dari total transaksi (
                {formatMinorMoney(totalMinor, currency, currencyMinorUnit)}).
              </span>
              {!readOnly && (
                <button
                  type="button"
                  className="underline font-semibold ml-2"
                  onClick={() => {
                    setTotalManuallyEdited(false);
                    onTotalMinorChange(sumItems);
                  }}
                >
                  Gunakan total rincian
                </button>
              )}
            </div>
          </div>
        )}

        <div className="flex flex-col gap-3">
          {items.length === 0 ? (
            <p className="text-sm opacity-70 text-center py-4">
              {readOnly
                ? "Belum ada rincian item."
                : 'Belum ada rincian item. Klik "Tambah Item" untuk mencatat per barang.'}
            </p>
          ) : (
            items.map((item, index) => {
              const nameError =
                touchedItemNames[index] && !readOnly && !item.name.trim()
                  ? "Nama barang wajib diisi."
                  : undefined;

              return (
                <div
                  className={`rounded-lg p-3 border flex flex-col gap-3 ${
                    selectedItemId === item.id
                      ? "is-selected bg-olive-200/70 border-(--color-accent)"
                      : "bg-olive-100/60 border-black/5"
                  }`}
                  id={item.id ? `receipt-item-${item.id}` : undefined}
                  key={item.id || index}
                >
                  <div className="flex items-start gap-2">
                    <div className="flex-1">
                      <Field
                        id={`expense-item-name-${index}`}
                        label="Nama Barang"
                        required
                        value={item.name}
                        disabled={readOnly}
                        error={nameError}
                        onBlur={() =>
                          setTouchedItemNames((prev) => ({ ...prev, [index]: true }))
                        }
                        onChange={(event) => onUpdateItem(index, { name: event.target.value })}
                        placeholder="Nama barang"
                      />
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        className="mt-6 min-h-11 min-w-11 px-2.5 rounded-md bg-white border border-black/10 text-red-700 inline-flex items-center justify-center gap-1 text-xs font-medium active:scale-[0.98] transition-transform duration-100"
                        onClick={() => handleRemoveItemWithUndo(index)}
                        aria-label={`Hapus ${item.name || "item"}`}
                      >
                        <Icon name="close" size={16} />
                        <span className="sr-only sm:not-sr-only">Hapus</span>
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <Field
                      id={`expense-item-qty-${index}`}
                      label="Qty"
                      type="number"
                      min="0.001"
                      step="any"
                      required
                      className="tabular-nums"
                      value={item.qty_milli / 1000}
                      disabled={readOnly}
                      onChange={(event) => handleQtyChange(index, item, event.target.value)}
                    />
                    <MinorAmountField
                      id={`expense-item-unit-${index}`}
                      label={`Harga Satuan (${currency})`}
                      value={item.unit_price_minor ?? null}
                      minorUnit={currencyMinorUnit}
                      disabled={readOnly}
                      onChange={(value) => handleUnitPriceChange(index, item, value)}
                    />
                    <div className="col-span-2 sm:col-span-1">
                      <MinorAmountField
                        id={`expense-item-amount-${index}`}
                        label={`Subtotal (${currency})`}
                        value={item.amount_minor}
                        minorUnit={currencyMinorUnit}
                        disabled={readOnly}
                        onChange={(value) => handleSubtotalChange(index, item, value)}
                        required
                      />
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <SelectField
                      id={`expense-item-category-${index}`}
                      label="Kategori"
                      value={item.category_id || ""}
                      disabled={readOnly}
                      onChange={(event) =>
                        onUpdateItem(index, { category_id: event.target.value || null })
                      }
                    >
                      <option value="">(Belum kategori)</option>
                      {categories.map((category) => (
                        <option key={category.id} value={category.id}>
                          {category.name}
                        </option>
                      ))}
                    </SelectField>
                    {!readOnly && canCreateCategory && creatingCategoryFor === index ? (
                      <div className="flex items-end gap-2 flex-col">
                        <div className="w-full">
                          <Field
                            id={`expense-category-name-${index}`}
                            label="Nama kategori baru"
                            maxLength={50}
                            value={categoryName}
                            onChange={(event) => setCategoryName(event.target.value)}
                            className="w-full"
                          />
                        </div>
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => setCreatingCategoryFor(null)}
                          >
                            Batal
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            disabled={!categoryName.trim() || creatingCategory}
                            loading={creatingCategory}
                            onClick={() => void createCategory(index)}
                          >
                            Buat
                          </Button>  
                        </div>
                      </div>
                    ) : !readOnly && canCreateCategory ? (
                      <button
                        type="button"
                        className="self-start text-xs font-medium text-(--color-accent)"
                        onClick={() => {
                          setCategoryError("");
                          setCreatingCategoryFor(index);
                        }}
                      >
                        Buat kategori
                      </button>
                    ) : null}
                  </div>
                </div>
              );
            })
          )}
        </div>
        {categoryError && (
          <Alert variant="error" onDismiss={() => setCategoryError("")} className="mt-2">
            {categoryError}
          </Alert>
        )}
      </div>
    </div>
  );
}
