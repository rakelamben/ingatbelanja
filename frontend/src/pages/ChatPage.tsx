import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { ApiError, api, type Ledger } from "../lib/api";
import { useSession } from "../context/SessionContext";
import { useToast } from "../context/ToastContext";
import { Button, Alert, LiveRegion } from "../components/ui";
import { SiMoreVert } from "@sargamicons/react/fill";
import { SiDownRight } from "@sargamicons/react/fill";
import { SiLibraryBooks } from "@sargamicons/react/line";
import { DropdownMenu } from "../components/DropdownMenu";
import { ConfirmModal } from "../components/ConfirmModal";
import { ChatMessageContent } from "../components/ChatMessageContent";

const WATCHED_LEDGERS_KEY = "ib_chat_watched_ledgers";
const MAX_CHAT_CHARS = 500;
const CHAR_COUNTER_THRESHOLD = 400;

const QUICK_PROMPTS = [
  "Berapa total belanja bulan ini?",
  "Apa kategori dengan pengeluaran terbesar?",
  "Berapa rata-rata belanja harianku?",
  "Bandingkan belanja bulan ini vs bulan lalu.",
];

type ThreadInfo = {
  id: string;
  title: string;
  created_at?: string;
  updated_at?: string;
};

type ChatMessageItem = {
  id: string;
  role: "user" | "assistant";
  content: string;
  verified?: boolean;
  blocks?: { title: string; columns: string[]; rows: string[][] }[];
  failed?: boolean;
};

function createLocalId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeWatchedLedgers(ids: string[], ledgers: Ledger[]): string[] {
  const validIds = new Set(ledgers.map((item) => item.id));
  const personalIds = ledgers
    .filter((item) => item.type === "personal")
    .map((item) => item.id);
  const filtered = ids.filter((id) => validIds.has(id));
  return Array.from(new Set([...personalIds, ...filtered]));
}

function ChatBubbleSkeleton() {
  return (
    <div
      className="flex flex-col gap-3 py-2"
      role="status"
      aria-label="Memuat riwayat percakapan…"
    >
      <div className="self-end w-2/3 max-w-xs h-11 rounded-2xl rounded-br-sm bg-olive-200 animate-pulse motion-reduce:animate-none" />
      <div className="self-start w-4/5 max-w-sm space-y-2 rounded-2xl rounded-bl-sm bg-white p-4 border border-black/5">
        <div className="h-3.5 w-11/12 rounded bg-olive-200 animate-pulse motion-reduce:animate-none" />
        <div className="h-3.5 w-4/5 rounded bg-olive-200 animate-pulse motion-reduce:animate-none" />
        <div className="h-3.5 w-2/3 rounded bg-olive-200 animate-pulse motion-reduce:animate-none" />
      </div>
      <div className="self-end w-1/2 max-w-[220px] h-10 rounded-2xl rounded-br-sm bg-olive-200 animate-pulse motion-reduce:animate-none" />
      <div className="self-start w-3/4 max-w-sm space-y-2 rounded-2xl rounded-bl-sm bg-white p-4 border border-black/5">
        <div className="h-3.5 w-10/12 rounded bg-olive-200 animate-pulse motion-reduce:animate-none" />
        <div className="h-3.5 w-3/5 rounded bg-olive-200 animate-pulse motion-reduce:animate-none" />
      </div>
    </div>
  );
}

export function ChatPage() {
  const { session, setSession } = useSession();
  const { showToast } = useToast();
  const [threads, setThreads] = useState<ThreadInfo[]>([]);
  const [thread, setThread] = useState<ThreadInfo | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [content, setContent] = useState("");
  const [error, setError] = useState("");
  const [initialLoading, setInitialLoading] = useState(true);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [sending, setSending] = useState(false);
  const [mutatingThread, setMutatingThread] = useState(false);
  const [ackBusy, setAckBusy] = useState(false);
  const [ackError, setAckError] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const [availableLedgers, setAvailableLedgers] = useState<Ledger[]>([]);
  const [watchedLedgerIds, setWatchedLedgerIds] = useState<string[]>([]);
  const [draftWatchedIds, setDraftWatchedIds] = useState<string[]>([]);
  const [ledgerModalOpen, setLedgerModalOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const copyTimerRef = useRef<number | null>(null);

  const isBusy = sending || loadingMessages || mutatingThread;

  // Cleanup copy indicator timer
  useEffect(() => {
    return () => {
      if (copyTimerRef.current != null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  // Load ledgers for watched-ledger filter modal
  useEffect(() => {
    let cancelled = false;
    if (!session?.ai_notice_acknowledged) return;

    api
      .ledgers()
      .then(({ ledgers }) => {
        if (cancelled) return;
        setAvailableLedgers(ledgers);

        let stored: string[] | null = null;
        try {
          const raw = localStorage.getItem(WATCHED_LEDGERS_KEY);
          if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) stored = parsed.filter((v) => typeof v === "string");
          }
        } catch {
          stored = null;
        }

        const normalized = normalizeWatchedLedgers(stored ?? [], ledgers);
        setWatchedLedgerIds(normalized);
        setDraftWatchedIds(normalized);
        if (stored === null && ledgers.some((item) => item.type === "tracker")) {
          setLedgerModalOpen(true);
        }
      })
      .catch(() => {
        // Fallback: backend still enforces personal + accessible ledgers when ledger_ids omitted
      });

    return () => {
      cancelled = true;
    };
  }, [session?.ai_notice_acknowledged]);

  // Load or persist active thread
  useEffect(() => {
    let cancelled = false;
    const initChat = async () => {
      try {
        setInitialLoading(true);
        setError("");
        const { threads: fetchedThreads } = await api.chatThreads();
        let threadList: ThreadInfo[] = fetchedThreads;
        const savedId = localStorage.getItem("ib_chat_thread_id");
        let activeThread: ThreadInfo | undefined =
          threadList.find((t) => t.id === savedId) || threadList[0];

        if (!activeThread) {
          activeThread = await api.createChatThread();
          threadList = [activeThread];
        }

        if (cancelled) return;
        setThreads(threadList);
        setThread(activeThread);
        localStorage.setItem("ib_chat_thread_id", activeThread.id);

        // Load existing messages for this thread
        const msgData = await api.chatMessages(activeThread.id);
        if (cancelled) return;
        setMessages(
          msgData.messages.map((m, idx) => ({
            id: m.id || `msg-${idx}`,
            role: m.role,
            content: m.content,
            verified: m.verified,
            blocks: m.blocks,
          })),
        );
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof ApiError ? err.message : "Tidak dapat memuat percakapan Tanya AI.",
          );
        }
      } finally {
        if (!cancelled) setInitialLoading(false);
      }
    };

    if (session?.ai_notice_acknowledged) {
      void initChat();
    } else {
      setInitialLoading(false);
    }

    return () => {
      cancelled = true;
    };
  }, [session?.ai_notice_acknowledged, reloadTick]);

  // Auto-scroll to latest message or thinking indicator
  useEffect(() => {
    if (initialLoading || loadingMessages) return;
    const prefersReduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    messagesEndRef.current?.scrollIntoView?.({
      behavior: prefersReduced ? "auto" : "smooth",
      block: "end",
    });
  }, [messages.length, sending, initialLoading, loadingMessages, thread?.id]);

  // Close watched-ledgers modal on Escape
  useEffect(() => {
    if (!ledgerModalOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setLedgerModalOpen(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [ledgerModalOpen]);

  const handleSelectThread = async (threadId: string) => {
    const selected = threads.find((item) => item.id === threadId);
    if (!selected || selected.id === thread?.id || isBusy) return;

    setThread(selected);
    localStorage.setItem("ib_chat_thread_id", selected.id);
    setError("");
    setLoadingMessages(true);

    try {
      const msgData = await api.chatMessages(selected.id);
      setMessages(
        msgData.messages.map((m, idx) => ({
          id: m.id || `msg-${idx}`,
          role: m.role,
          content: m.content,
          verified: m.verified,
          blocks: m.blocks,
        })),
      );
      setAnnouncement(`Percakapan aktif: ${selected.title}`);
    } catch (err) {
      setError(
        err instanceof ApiError ? err.message : "Tidak dapat memuat pesan percakapan.",
      );
    } finally {
      setLoadingMessages(false);
    }
  };

  const handleNewThread = async () => {
    if (isBusy) return;
    try {
      setMutatingThread(true);
      setError("");
      const newTh = await api.createChatThread();
      setThreads((current) => [newTh, ...current]);
      setThread(newTh);
      setMessages([]);
      localStorage.setItem("ib_chat_thread_id", newTh.id);
      setAnnouncement("Percakapan baru telah dimulai.");
      showToast({ message: "Percakapan baru dimulai." });
    } catch {
      setError("Gagal membuat percakapan baru.");
    } finally {
      setMutatingThread(false);
    }
  };

  const handleDeleteThread = async () => {
    if (!thread || mutatingThread) return;

    try {
      setMutatingThread(true);
      setError("");
      const deletedId = thread.id;
      await api.deleteChatThread(deletedId);
      setConfirmDeleteOpen(false);
      const remaining = threads.filter((item) => item.id !== deletedId);

      if (remaining.length > 0) {
        const nextThread = remaining[0];
        setThreads(remaining);
        setThread(nextThread);
        localStorage.setItem("ib_chat_thread_id", nextThread.id);
        setLoadingMessages(true);
        try {
          const msgData = await api.chatMessages(nextThread.id);
          setMessages(
            msgData.messages.map((m, idx) => ({
              id: m.id || `msg-${idx}`,
              role: m.role,
              content: m.content,
              verified: m.verified,
              blocks: m.blocks,
            })),
          );
        } finally {
          setLoadingMessages(false);
        }
      } else {
        // `send` butuh thread aktif, jadi langsung buat yang baru
        const newTh = await api.createChatThread();
        setThreads([newTh]);
        setThread(newTh);
        setMessages([]);
        localStorage.setItem("ib_chat_thread_id", newTh.id);
      }
      setAnnouncement("Percakapan telah dihapus.");
      showToast({ message: "Percakapan dihapus." });
    } catch {
      setError("Gagal menghapus percakapan.");
    } finally {
      setMutatingThread(false);
    }
  };

  const acknowledge = async () => {
    if (ackBusy) return;
    setAckBusy(true);
    setAckError("");
    try {
      await api.ackAiNotice();
      setSession({ ...session!, ai_notice_acknowledged: true });
    } catch (err) {
      setAckError(
        err instanceof ApiError
          ? err.message
          : "Gagal menyimpan persetujuan. Silakan coba lagi.",
      );
    } finally {
      setAckBusy(false);
    }
  };

  const send = async (event?: FormEvent, promptText?: string, retryMessageId?: string) => {
    if (event) event.preventDefault();
    const textToSend = (promptText ?? content).trim();
    if (!thread || !textToSend || isBusy) return;

    const targetId = retryMessageId ?? createLocalId("user");

    if (retryMessageId) {
      setMessages((current) =>
        current.map((item) =>
          item.id === retryMessageId ? { ...item, failed: false } : item,
        ),
      );
    } else {
      setContent("");
      setMessages((current) => [
        ...current,
        { id: targetId, role: "user", content: textToSend, failed: false },
      ]);
    }

    setSending(true);
    setError("");

    try {
      const answer = await api.sendChat(
        thread.id,
        textToSend,
        watchedLedgerIds.length ? watchedLedgerIds : undefined,
      );
      setMessages((current) => [
        ...current,
        {
          id: answer.id || createLocalId("assistant"),
          role: "assistant",
          content: answer.content,
          verified: answer.verified,
          blocks: answer.blocks,
        },
      ]);
      if (thread.title === "Percakapan baru") {
        const nextTitle = textToSend.slice(0, 60);
        setThread((current) => (current ? { ...current, title: nextTitle } : current));
        setThreads((current) =>
          current.map((item) =>
            item.id === thread.id ? { ...item, title: nextTitle } : item,
          ),
        );
      }
      setAnnouncement(`Jawaban AI: ${answer.content}`);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Tanya AI sedang tidak tersedia.";
      setMessages((current) =>
        current.map((item) => (item.id === targetId ? { ...item, failed: true } : item)),
      );
      setError(msg);
      setAnnouncement(`Terjadi kesalahan: ${msg}`);
    } finally {
      setSending(false);
    }
  };

  const handleCopyMessage = useCallback(
    async (message: ChatMessageItem) => {
      const text = message.content.replace(/^Ini data yang kutemukan:\s*\n?/i, "").trim();
      try {
        if (navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const textarea = document.createElement("textarea");
          textarea.value = text;
          textarea.style.position = "fixed";
          textarea.style.opacity = "0";
          document.body.appendChild(textarea);
          textarea.select();
          document.execCommand("copy");
          document.body.removeChild(textarea);
        }
        setCopiedMessageId(message.id);
        if (copyTimerRef.current != null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedMessageId(null);
          copyTimerRef.current = null;
        }, 2000);
      } catch {
        setAnnouncement("Gagal menyalin jawaban.");
      }
    },
    [],
  );

  if (!session?.ai_notice_acknowledged) {
    return (
      <section className="min-h-[70vh] flex flex-col items-center justify-center px-6 text-center max-w-md mx-auto space-y-3">
        <p className="text-2xl font-bold">Angka dari datamu.</p>
        <p className="text-base leading-relaxed opacity-85">
          Tanya AI hanya membaca ringkasan pengeluaran. AI ini beroperasi dalam mode read-only dan
          tidak dapat mengubah data apapun. Persetujuanmu diperlukan sebelum memulai.
        </p>
        {ackError && (
          <Alert variant="error" onDismiss={() => setAckError("")} className="w-full text-left">
            {ackError}
          </Alert>
        )}
        <Button
          className="mt-2 min-h-11"
          variant="primary"
          onClick={() => void acknowledge()}
          disabled={ackBusy}
        >
          {ackBusy ? "Menyimpan…" : "Saya mengerti dan setuju"}
        </Button>
      </section>
    );
  }

  return (
    <section className="fixed inset-0 flex flex-col pt-14">
      <div className="shrink-0 flex flex-row w-full items-center gap-2 px-4 py-3">
        <DropdownMenu
          label="Menu percakapan"
          disabled={isBusy || initialLoading}
          trigger={<SiMoreVert className="text-2xl" />}
          items={[
            { label: "Percakapan baru", onSelect: handleNewThread },
            {
              label: "Hapus percakapan ini",
              onSelect: () => setConfirmDeleteOpen(true),
              danger: true,
              disabled: !thread,
            },
          ]}
        />
        <select
          aria-label="Pilih percakapan"
          className="w-full min-h-11 px-4 py-2.5 bg-olive-200 rounded-md disabled:opacity-60"
          value={thread?.id ?? ""}
          disabled={isBusy || initialLoading || threads.length === 0}
          onChange={(event) => {
            void handleSelectThread(event.target.value);
          }}
        >
          {threads.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title || "Percakapan baru"}
            </option>
          ))}
        </select>
      </div>

      <LiveRegion message={announcement} level="polite" />

      <div
        className="flex-1 flex flex-col gap-3 min-h-0 overflow-y-auto px-4 py-4"
        role="log"
        aria-label="Riwayat percakapan AI"
      >
        {initialLoading || loadingMessages ? (
          <ChatBubbleSkeleton />
        ) : !thread && error ? (
          <div className="my-auto mx-auto max-w-xs text-center space-y-3">
            <p className="text-sm opacity-80">{error}</p>
            <Button
              type="button"
              variant="secondary"
              className="min-h-11"
              onClick={() => setReloadTick((tick) => tick + 1)}
            >
              Muat ulang
            </Button>
          </div>
        ) : messages.length === 0 ? (
          <p className="text-center my-auto px-8 text-sm opacity-75">
            Mulai percakapan dengan AI. Tanyakan rincian atau perbandingan dari data pengeluaranmu.
          </p>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={
                message.role === "user"
                  ? "self-end flex flex-col items-end max-w-[85%]"
                  : "self-start flex flex-col items-start max-w-[92%]"
              }
            >
              <article
                className={
                  message.role === "user"
                    ? `rounded-2xl rounded-br-sm px-4 py-2.5 shadow-xs ${
                        message.failed
                          ? "bg-(--color-accent)/80 text-white ring-1 ring-red-400"
                          : "bg-(--color-accent) text-white"
                      }`
                    : "rounded-2xl rounded-bl-sm bg-white px-4 py-3 shadow-xs border border-black/5"
                }
              >
                <ChatMessageContent content={message.content} />

                {message.role === "assistant" && message.verified === false && (
                  <p className="mt-2 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1">
                    Periksa kembali angka di atas terhadap catatan belanjamu.
                  </p>
                )}

                {message.blocks?.map((block) => (
                  <div
                    key={block.title}
                    className="overflow-x-auto rounded-lg border border-black/10 mt-3"
                  >
                    <table className="w-full text-left border-collapse text-xs">
                      <caption className="text-left px-3 py-2 font-semibold bg-olive-100/70 border-b border-black/5">
                        {block.title}
                      </caption>
                      <thead className="bg-olive-100">
                        <tr>
                          {block.columns.map((column) => (
                            <th key={column} className="px-3 py-2 font-semibold whitespace-nowrap">
                              {column}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-black/5">
                        {block.rows.map((row, rowIndex) => (
                          <tr key={rowIndex}>
                            {row.map((cell, cellIndex) => (
                              <td
                                key={cellIndex}
                                className="px-3 py-2 whitespace-nowrap tabular-nums"
                              >
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </article>

              {message.role === "user" && message.failed && (
                <div className="mt-1 flex items-center gap-2 text-xs text-red-700">
                  <span>Gagal terkirim</span>
                  <button
                    type="button"
                    className="font-semibold underline underline-offset-2 px-1.5 py-1 rounded hover:bg-red-50 active:scale-[0.98] transition-transform duration-100 motion-reduce:transition-none disabled:opacity-50"
                    disabled={isBusy}
                    onClick={() => void send(undefined, message.content, message.id)}
                  >
                    Coba lagi
                  </button>
                </div>
              )}

              {message.role === "assistant" && (
                <div className="mt-1 flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Salin jawaban"
                    className="text-xs px-2 py-1 rounded-md text-black/60 hover:text-black hover:bg-olive-200/70 active:scale-[0.98] transition-all duration-100 motion-reduce:transition-none"
                    onClick={() => void handleCopyMessage(message)}
                  >
                    {copiedMessageId === message.id ? "Tersalin" : "Salin"}
                  </button>
                </div>
              )}
            </div>
          ))
        )}

        {sending && (
          <article className="self-start rounded-2xl rounded-bl-sm bg-white px-4 py-3 shadow-xs border border-black/5 text-sm">
            <span className="inline-flex items-center gap-2 opacity-75">
              <span className="spinner" aria-hidden="true" />
              <span>AI sedang berpikir…</span>
            </span>
          </article>
        )}

        <div ref={messagesEndRef} aria-hidden="true" />
      </div>

      {error && thread && (
        <div className="shrink-0 px-4 pt-2">
          <Alert variant="error" onDismiss={() => setError("")}>
            {error}
          </Alert>
        </div>
      )}

      <div className="shrink-0 w-full min-w-0">
        {messages.length === 0 && !initialLoading && !loadingMessages && (
          <div className="flex flex-row items-center gap-2.5 overflow-x-auto px-4 pb-2 snap-x snap-mandatory">
            {QUICK_PROMPTS.map((prompt) => (
              <button
                key={prompt}
                type="button"
                className="snap-start shrink-0 min-h-11 bg-olive-200 hover:bg-olive-300/80 px-4 py-2 rounded-full text-sm whitespace-nowrap active:scale-[0.98] transition-transform duration-100 motion-reduce:transition-none disabled:opacity-50"
                onClick={() => void send(undefined, prompt)}
                disabled={isBusy}
              >
                <span>{prompt}</span>
              </button>
            ))}
          </div>
        )}

        {content.length >= CHAR_COUNTER_THRESHOLD && (
          <div className="px-4 pt-1 text-right">
            <span
              className={`text-xs tabular-nums ${
                content.length >= MAX_CHAT_CHARS ? "text-red-700 font-medium" : "opacity-65"
              }`}
            >
              {content.length}/{MAX_CHAT_CHARS}
            </span>
          </div>
        )}

        <form
          className="px-4 py-3 w-full flex flex-row items-center gap-2 justify-between"
          onSubmit={(e) => void send(e)}
        >
          <input
            id="chat-input"
            value={content}
            maxLength={MAX_CHAT_CHARS}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Tanyakan pola pengeluaranmu…"
            disabled={isBusy || initialLoading}
            className="bg-olive-200 min-h-11 px-3 py-2.5 w-full rounded-md disabled:opacity-60"
          />
          <button
            type="button"
            aria-label="Pilih buku yang dipantau"
            disabled={initialLoading}
            onClick={() => {
              setDraftWatchedIds(watchedLedgerIds);
              setLedgerModalOpen(true);
            }}
            className="relative bg-olive-300 min-h-11 min-w-11 px-3 rounded-md grid place-items-center active:scale-[0.98] transition-transform duration-100 motion-reduce:transition-none disabled:opacity-50"
          >
            <SiLibraryBooks className="text-2xl" aria-hidden="true" />
            {watchedLedgerIds.length > 0 && (
              <span className="absolute -top-1.5 -right-1.5 min-w-5 h-5 px-1 rounded-full bg-(--color-accent) text-white text-xs font-bold tabular-nums grid place-items-center">
                {watchedLedgerIds.length}
              </span>
            )}
          </button>
          <button
            type="submit"
            aria-label="Kirim"
            className="bg-(--color-accent) min-h-11 min-w-11 px-3 rounded-md text-white grid place-items-center active:scale-[0.98] transition-transform duration-100 motion-reduce:transition-none disabled:opacity-40 disabled:cursor-not-allowed"
            disabled={isBusy || initialLoading || !content.trim()}
          >
            <SiDownRight className="text-2xl" aria-hidden="true" />
          </button>
        </form>
      </div>

      <ConfirmModal
        open={confirmDeleteOpen}
        title="Hapus Percakapan"
        description="Hapus percakapan ini? Riwayat pesan tidak bisa dikembalikan."
        confirmLabel="Hapus"
        danger
        busy={mutatingThread}
        onConfirm={() => void handleDeleteThread()}
        onCancel={() => setConfirmDeleteOpen(false)}
      />

      {ledgerModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Pilih buku yang dipantau"
          onClick={() => setLedgerModalOpen(false)}
        >
          <div
            className="popover-enter bg-white rounded-xl w-full max-w-md p-5 shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 className="text-lg font-bold">Buku yang Dipantau AI</h2>
            <p className="text-sm opacity-75 mt-1">
              Pilih buku pengeluaran yang datanya boleh dibaca oleh chatbot. Dompet pribadi selalu
              aktif.
            </p>

            <ul className="mt-4 divide-y divide-gray-100 max-h-64 overflow-y-auto">
              {availableLedgers.map((item) => {
                const isPersonal = item.type === "personal";
                const checked = isPersonal || draftWatchedIds.includes(item.id);
                return (
                  <li key={item.id} className="py-2">
                    <label className="flex items-center justify-between gap-3 min-h-11 cursor-pointer">
                      <span className="flex items-center gap-3">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-(--color-accent)"
                          checked={checked}
                          disabled={isPersonal}
                          onChange={(event) => {
                            if (isPersonal) return;
                            const next = event.target.checked
                              ? [...draftWatchedIds, item.id]
                              : draftWatchedIds.filter((id) => id !== item.id);
                            setDraftWatchedIds(normalizeWatchedLedgers(next, availableLedgers));
                          }}
                        />
                        <span>
                          <strong className="block text-sm">{item.name}</strong>
                          <small className="text-xs opacity-70">
                            {isPersonal ? "Dompet Pribadi" : "Buku Bersama"} · {item.currency}
                          </small>
                        </span>
                      </span>
                      {isPersonal && (
                        <span className="text-xs px-2 py-0.5 rounded bg-olive-200 font-medium">
                          Terkunci
                        </span>
                      )}
                    </label>
                  </li>
                );
              })}
            </ul>

            <div className="flex flex-row gap-2 mt-5">
              <Button
                type="button"
                variant="secondary"
                className="flex-1 min-h-11"
                onClick={() => setLedgerModalOpen(false)}
              >
                Tutup
              </Button>
              <Button
                type="button"
                variant="primary"
                className="flex-1 min-h-11"
                onClick={() => {
                  const normalized = normalizeWatchedLedgers(draftWatchedIds, availableLedgers);
                  setWatchedLedgerIds(normalized);
                  localStorage.setItem(WATCHED_LEDGERS_KEY, JSON.stringify(normalized));
                  setLedgerModalOpen(false);
                  showToast({ message: "Buku pantauan AI diperbarui.", tone: "success" });
                }}
              >
                Terapkan
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
