import { useEffect, useState } from "react";
import { ApiError, api, type LedgerInvite } from "../lib/api";
import { useToast } from "../context/ToastContext";
import { Alert, Button, LoadingState } from "./ui";

type InviteFriendsModalProps = {
  ledgerId: string;
  ledgerName: string;
  onClose: () => void;
};

function formatExpiry(expiresAt: string) {
  const parsed = new Date(expiresAt);
  if (Number.isNaN(parsed.getTime())) return expiresAt;
  return new Intl.DateTimeFormat("id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(parsed);
}

export function InviteFriendsModal({
  ledgerId,
  ledgerName,
  onClose,
}: InviteFriendsModalProps) {
  const { showToast } = useToast();
  const [invites, setInvites] = useState<LedgerInvite[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .listInvites(ledgerId)
      .then((data) => {
        if (!cancelled) setInvites(data.invites);
      })
      .catch((cause) => {
        if (!cancelled) {
          setError(
            cause instanceof ApiError
              ? cause.message
              : "Tidak dapat memuat daftar kode undangan.",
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

  const handleCreate = async () => {
    setCreating(true);
    setError("");
    try {
      const created = await api.createInvite(ledgerId);
      setInvites((current) => [{ ...created, use_count: 0 }, ...current]);
      showToast({ message: "Kode undangan berhasil dibuat.", tone: "success" });
    } catch (cause) {
      setError(
        cause instanceof ApiError ? cause.message : "Gagal membuat kode undangan.",
      );
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (inviteId: string) => {
    setRevokingId(inviteId);
    setError("");
    try {
      await api.revokeInvite(ledgerId, inviteId);
      setInvites((current) => current.filter((item) => item.id !== inviteId));
      showToast({ message: "Kode undangan dicabut." });
    } catch (cause) {
      setError(
        cause instanceof ApiError ? cause.message : "Gagal mencabut kode undangan.",
      );
    } finally {
      setRevokingId(null);
    }
  };

  const handleCopy = async (key: string, text: string, label: string) => {
    try {
      await navigator.clipboard?.writeText(text);
      setCopiedId(key);
      showToast({ message: `${label} disalin ke clipboard.`, tone: "success" });
      window.setTimeout(() => {
        setCopiedId((current) => (current === key ? null : current));
      }, 2000);
    } catch {
      setError("Gagal menyalin ke clipboard.");
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Undang teman"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="bg-white rounded-xl w-full max-w-md p-5 shadow-lg">
        <h2 className="text-lg font-bold">Undang Teman ke {ledgerName}</h2>
        <p className="text-sm opacity-75 mt-1">
          Bagikan kode atau link undangan agar teman bisa bergabung ke buku bersama ini.
        </p>

        {error && (
          <Alert variant="error" onDismiss={() => setError("")} className="mt-3">
            {error}
          </Alert>
        )}

        <Button
          type="button"
          variant="primary"
          className="w-full mt-4 active:scale-[0.98] transition-transform duration-100"
          loading={creating}
          disabled={creating}
          onClick={handleCreate}
        >
          Buat Kode Undangan
        </Button>

        <div className="mt-4 max-h-64 overflow-y-auto">
          {loading ? (
            <LoadingState label="Memuat kode undangan…" />
          ) : invites.length === 0 ? (
            <p className="text-sm opacity-70 text-center py-4">
              Belum ada kode undangan aktif.
            </p>
          ) : (
            <ul className="divide-y divide-black/5">
              {invites.map((invite) => {
                const shareUrl = `${window.location.origin}/app/books?join=${encodeURIComponent(invite.code)}`;
                return (
                  <li key={invite.id} className="py-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <code className="text-base font-bold tracking-wider bg-olive-200 px-2.5 py-1 rounded tabular-nums">
                        {invite.code}
                      </code>
                      <span className="text-xs opacity-70 tabular-nums">
                        {invite.use_count ?? 0}/{invite.max_uses} dipakai · s/d{" "}
                        {formatExpiry(invite.expires_at)}
                      </span>
                    </div>
                    <div className="flex flex-row gap-2">
                      <button
                        type="button"
                        className="flex-1 min-h-9 px-2.5 py-1.5 rounded-md bg-olive-100 hover:bg-olive-200 font-medium text-xs active:scale-[0.98] transition-transform duration-100"
                        onClick={() =>
                          void handleCopy(`code-${invite.id}`, invite.code, "Kode undangan")
                        }
                      >
                        {copiedId === `code-${invite.id}` ? "Tersalin" : "Salin Kode"}
                      </button>
                      <button
                        type="button"
                        className="flex-1 min-h-9 px-2.5 py-1.5 rounded-md bg-olive-100 hover:bg-olive-200 font-medium text-xs active:scale-[0.98] transition-transform duration-100"
                        onClick={() =>
                          void handleCopy(`link-${invite.id}`, shareUrl, "Link undangan")
                        }
                      >
                        {copiedId === `link-${invite.id}` ? "Link Tersalin" : "Salin Link"}
                      </button>
                      <button
                        type="button"
                        disabled={revokingId === invite.id}
                        className="min-h-9 px-3 py-1.5 rounded-md bg-red-600 text-white font-medium text-xs disabled:opacity-50 active:scale-[0.98] transition-transform duration-100"
                        onClick={() => void handleRevoke(invite.id)}
                      >
                        {revokingId === invite.id ? "…" : "Cabut"}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full mt-4 py-2.5 rounded-md bg-olive-200 font-medium text-sm active:scale-[0.98] transition-transform duration-100"
        >
          Tutup
        </button>
      </div>
    </div>
  );
}
