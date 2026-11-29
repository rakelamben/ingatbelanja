import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { SiBook } from "@sargamicons/react/duotone";
import { ApiError, api } from "../lib/api";
import { formatCurrency } from "../lib/money";
import { useToast } from "../context/ToastContext";
import { Alert, Button } from "../components/ui";

export function PersonalisasiBukuPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [name, setName] = useState("");
  const [currency, setCurrency] = useState("IDR");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);

  const create = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (creating) return;

    const trimmed = name.trim();
    if (!trimmed) {
      setError("Nama buku wajib diisi.");
      return;
    }

    setError("");
    setCreating(true);
    try {
      const created = await api.createTracker(trimmed, currency);
      setName("");
      showToast({
        message: `Buku "${created.name}" berhasil dibuat.`,
        tone: "success",
      });
      navigate(`/app/books/${encodeURIComponent(created.id)}`, { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Buku gagal dibuat.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex flex-col items-center w-full pb-8">
      <div className="flex flex-col w-full max-w-[200px] bg-white px-4 py-4 rounded-xl border border-black/5 mb-6 shadow-xs">
        <div
          className="w-9 h-9 rounded-lg bg-olive-100 text-(--color-primary) grid place-items-center mb-3"
          aria-hidden="true"
        >
          <SiBook className="text-xl" />
        </div>
        <div className="flex flex-col capitalize">
          <p className="text-base font-bold text-black/60 truncate">
            {name.trim() === "" ? "Nama Buku" : name.trim()}
          </p>
          <p className="text-base font-bold tabular-nums">{formatCurrency(0, currency)}</p>
        </div>
      </div>

      {error && (
        <Alert variant="error" onDismiss={() => setError("")} className="w-full mb-4">
          {error}
        </Alert>
      )}

      <form onSubmit={create} className="w-full flex flex-col gap-5" noValidate>
        <div className="flex flex-col items-start w-full gap-2">
          <label htmlFor="tracker-create-name" className="font-semibold text-sm">
            Nama Buku
          </label>
          <input
            id="tracker-create-name"
            required
            maxLength={60}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              if (error) setError("");
            }}
            placeholder="Rumah, Liburan, Kantor"
            className="w-full px-4 bg-olive-200 py-3.5 rounded-lg"
          />
        </div>

        <div className="flex flex-col items-start w-full gap-2">
          <label htmlFor="tracker-create-currency" className="font-semibold text-sm">
            Mata Uang
          </label>
          <select
            id="tracker-create-currency"
            required
            value={currency}
            onChange={(e) => setCurrency(e.target.value)}
            className="w-full px-4 bg-olive-200 py-3.5 rounded-lg"
          >
            <option value="IDR">IDR (Rupiah)</option>
            <option value="USD">USD (Dolar AS)</option>
            <option value="SGD">SGD (Dolar Singapura)</option>
          </select>
        </div>

        <Button
          type="submit"
          variant="primary"
          loading={creating}
          disabled={creating}
          className="w-full mt-2 active:scale-[0.98] transition-transform duration-100"
        >
          Buat buku
        </Button>
      </form>
    </div>
  );
}
