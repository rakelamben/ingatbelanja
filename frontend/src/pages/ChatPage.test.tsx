import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { ChatPage } from "./ChatPage";
import { api } from "../lib/api";
import { SessionProvider } from "../context/SessionContext";

vi.mock("../lib/api", async () => {
  const actual = await vi.importActual("../lib/api");
  return {
    ...actual,
    api: {
      ...((actual as Record<string, unknown>).api as Record<string, unknown>),
      chatThreads: vi.fn(),
      chatMessages: vi.fn(),
      createChatThread: vi.fn(),
      sendChat: vi.fn(),
      ackAiNotice: vi.fn(),
      ledgers: vi.fn(),
    },
  };
});

const mockSession = {
  user: { id: "user-1", username: "tester", display_name: "Tester" },
  csrf_token: "csrf-test",
  personal_ledger_id: "ledger-personal",
  ai_notice_acknowledged: true,
};

describe("ChatPage (Sprint D)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    vi.mocked(api.ledgers).mockResolvedValue({
      ledgers: [
        {
          id: "ledger-personal",
          name: "Dompet Pribadi",
          type: "personal",
          currency: "IDR",
          role: "owner",
          member_count: 1,
          sum_spend: 0,
        },
      ],
    });
  });

  it("loads existing thread and message history on mount", async () => {
    vi.mocked(api.chatThreads).mockResolvedValue({
      threads: [
        {
          id: "th-existing",
          title: "Percakapan Lama",
          created_at: "2026-11-20T00:00:00Z",
          updated_at: "2026-11-20T00:00:00Z",
        },
      ],
    });
    vi.mocked(api.chatMessages).mockResolvedValue({
      messages: [
        {
          id: "msg-1",
          role: "user",
          content: "Berapa total belanja?",
          verified: false,
        },
        {
          id: "msg-2",
          role: "assistant",
          content: "Total belanja adalah Rp 150.000.",
          verified: true,
        },
      ],
    });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText("Berapa total belanja?")).toBeTruthy();
    });

    expect(screen.getByText("Total belanja adalah Rp 150.000.")).toBeTruthy();
    expect(screen.queryByText("Terverifikasi dari data aplikasi")).toBeNull();
    expect(api.createChatThread).not.toHaveBeenCalled();
  });

  it("creates a new thread when user clicks Baru button", async () => {
    vi.mocked(api.chatThreads).mockResolvedValue({
      threads: [
        {
          id: "th-1",
          title: "Percakapan 1",
          created_at: "2026-11-20T00:00:00Z",
          updated_at: "2026-11-20T00:00:00Z",
        },
      ],
    });
    vi.mocked(api.chatMessages).mockResolvedValue({ messages: [] });
    vi.mocked(api.createChatThread).mockResolvedValue({
      id: "th-fresh",
      title: "Percakapan baru",
    });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Menu percakapan" })).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "Menu percakapan" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Percakapan baru" }));

    await waitFor(() => {
      expect(api.createChatThread).toHaveBeenCalledTimes(1);
    });
    expect(localStorage.getItem("ib_chat_thread_id")).toBe("th-fresh");
  });

  it("sends message and renders AI response with verified badge", async () => {
    vi.mocked(api.chatThreads).mockResolvedValue({
      threads: [{ id: "th-1", title: "Chat", created_at: "", updated_at: "" }],
    });
    vi.mocked(api.chatMessages).mockResolvedValue({ messages: [] });
    vi.mocked(api.sendChat).mockResolvedValue({
      id: "resp-1",
      content: "Pengeluaran terbesar di kategori Makanan.",
      verified: true,
      blocks: [],
    });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    await waitFor(() => {
      expect(screen.getByPlaceholderText(/tanyakan pola pengeluaranmu/i)).toBeTruthy();
    });

    const input = screen.getByPlaceholderText(/tanyakan pola pengeluaranmu/i);
    fireEvent.change(input, { target: { value: "Kategori terbesar apa?" } });

    const sendBtn = screen.getByRole("button", { name: "Kirim" });
    fireEvent.click(sendBtn);

    await waitFor(() => {
      expect(screen.getByText("Pengeluaran terbesar di kategori Makanan.")).toBeTruthy();
    });

    expect(screen.queryByText("Terverifikasi dari data aplikasi")).toBeNull();
  });

  it("lists session threads in the selector and switches active thread on change", async () => {
    vi.mocked(api.chatThreads).mockResolvedValueOnce({
      threads: [
        { id: "th-1", title: "Belanja Harian", created_at: "2026-11-25", updated_at: "2026-11-25" },
        { id: "th-2", title: "Liburan Bali", created_at: "2026-11-24", updated_at: "2026-11-24" },
      ],
    });
    vi.mocked(api.chatMessages)
      .mockResolvedValueOnce({ messages: [] })
      .mockResolvedValueOnce({
        messages: [
          {
            id: "m-2",
            role: "assistant",
            content: "Total pengeluaran Liburan Bali adalah Rp 500.000.",
            verified: true,
          },
        ],
      });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    const select = (await screen.findByLabelText("Pilih percakapan")) as HTMLSelectElement;
    await waitFor(() => {
      expect(select.value).toBe("th-1");
    });
    expect(screen.getByRole("option", { name: "Belanja Harian" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "Liburan Bali" })).toBeTruthy();

    fireEvent.change(select, { target: { value: "th-2" } });

    await waitFor(() => {
      expect(api.chatMessages).toHaveBeenCalledWith("th-2");
    });
    expect(
      await screen.findByText("Total pengeluaran Liburan Bali adalah Rp 500.000."),
    ).toBeTruthy();
    expect(select.value).toBe("th-2");
    expect(localStorage.getItem("ib_chat_thread_id")).toBe("th-2");
  });

  it("opens watched ledger checklist modal, locks personal ledger, and sends selected ledger_ids", async () => {
    vi.mocked(api.ledgers).mockResolvedValue({
      ledgers: [
        {
          id: "ledger-personal",
          name: "Dompet Pribadi",
          type: "personal",
          currency: "IDR",
          role: "owner",
          member_count: 1,
          sum_spend: 0,
        },
        {
          id: "ledger-trip",
          name: "Liburan",
          type: "tracker",
          currency: "IDR",
          role: "owner",
          member_count: 2,
          sum_spend: 50000,
        },
      ],
    });
    vi.mocked(api.chatThreads).mockResolvedValue({
      threads: [{ id: "th-1", title: "Chat", created_at: "2026-11-25", updated_at: "2026-11-25" }],
    });
    vi.mocked(api.chatMessages).mockResolvedValue({ messages: [] });
    vi.mocked(api.sendChat).mockResolvedValue({
      id: "m-1",
      content: "Total pengeluaran Liburan Rp 50.000.",
      blocks: [],
      verified: true,
    });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    const dialog = await screen.findByRole("dialog", { name: "Pilih buku yang dipantau" });
    expect(dialog).toBeTruthy();

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes[0].checked).toBe(true);
    expect(checkboxes[0].disabled).toBe(true);
    expect(checkboxes[1].checked).toBe(false);
    expect(checkboxes[1].disabled).toBe(false);

    fireEvent.click(checkboxes[1]);
    fireEvent.click(screen.getByRole("button", { name: "Terapkan" }));

    expect(screen.queryByRole("dialog")).toBeNull();

    const input = screen.getByPlaceholderText("Tanyakan pola pengeluaranmu…");
    fireEvent.change(input, { target: { value: "Berapa total belanja?" } });
    fireEvent.click(screen.getByRole("button", { name: "Kirim" }));

    await waitFor(() => {
      expect(api.sendChat).toHaveBeenCalledWith(
        "th-1",
        "Berapa total belanja?",
        ["ledger-personal", "ledger-trip"],
      );
    });
  });

  it("shows chat skeleton without AI thinking bubble while switching threads", async () => {
    vi.mocked(api.chatThreads).mockResolvedValueOnce({
      threads: [
        { id: "th-1", title: "Belanja Harian", created_at: "2026-11-25", updated_at: "2026-11-25" },
        { id: "th-2", title: "Liburan Bali", created_at: "2026-11-24", updated_at: "2026-11-24" },
      ],
    });
    let resolveSecondThread!: (value: {
      messages: { id: string; role: "user" | "assistant"; content: string; verified: boolean }[];
    }) => void;
    vi.mocked(api.chatMessages)
      .mockResolvedValueOnce({ messages: [] })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveSecondThread = resolve;
          }),
      );

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    const select = (await screen.findByLabelText("Pilih percakapan")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("th-1"));

    fireEvent.change(select, { target: { value: "th-2" } });

    expect(screen.getByRole("status", { name: "Memuat riwayat percakapan…" })).toBeTruthy();
    expect(screen.queryByText("AI sedang berpikir…")).toBeNull();

    resolveSecondThread({
      messages: [
        { id: "m-9", role: "assistant", content: "Ringkasan Liburan Bali.", verified: true },
      ],
    });

    expect(await screen.findByText("Ringkasan Liburan Bali.")).toBeTruthy();
  });

  it("marks failed message and retries cleanly without duplicating bubble", async () => {
    vi.mocked(api.chatThreads).mockResolvedValue({
      threads: [{ id: "th-1", title: "Chat", created_at: "", updated_at: "" }],
    });
    vi.mocked(api.chatMessages).mockResolvedValue({ messages: [] });
    vi.mocked(api.sendChat)
      .mockRejectedValueOnce(new Error("Network down"))
      .mockResolvedValueOnce({
        id: "resp-retry",
        content: "Total belanja bulan ini Rp 200.000.",
        verified: true,
        blocks: [],
      });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    const input = await screen.findByPlaceholderText(/tanyakan pola pengeluaranmu/i);
    fireEvent.change(input, { target: { value: "Cek total bulan ini" } });
    fireEvent.click(screen.getByRole("button", { name: "Kirim" }));

    expect(await screen.findByText("Gagal terkirim")).toBeTruthy();
    const retryBtn = screen.getByRole("button", { name: "Coba lagi" });
    fireEvent.click(retryBtn);

    expect(await screen.findByText("Total belanja bulan ini Rp 200.000.")).toBeTruthy();
    expect(screen.queryByText("Gagal terkirim")).toBeNull();
    expect(screen.getAllByText("Cek total bulan ini")).toHaveLength(1);
    expect(api.sendChat).toHaveBeenCalledTimes(2);
  });

  it("closes watched ledger modal on Escape key and scrim click", async () => {
    vi.mocked(api.chatThreads).mockResolvedValue({
      threads: [{ id: "th-1", title: "Chat", created_at: "", updated_at: "" }],
    });
    vi.mocked(api.chatMessages).mockResolvedValue({ messages: [] });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    const openBtn = await screen.findByRole("button", { name: "Pilih buku yang dipantau" });
    await waitFor(() => expect((openBtn as HTMLButtonElement).disabled).toBe(false));

    fireEvent.click(openBtn);
    expect(screen.getByRole("dialog", { name: "Pilih buku yang dipantau" })).toBeTruthy();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(openBtn);
    const dialogBackdrop = screen.getByRole("dialog", { name: "Pilih buku yang dipantau" });
    fireEvent.click(dialogBackdrop);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("copies assistant answer when user clicks Salin", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    vi.mocked(api.chatThreads).mockResolvedValue({
      threads: [{ id: "th-1", title: "Chat", created_at: "", updated_at: "" }],
    });
    vi.mocked(api.chatMessages).mockResolvedValue({
      messages: [
        {
          id: "m-copy",
          role: "assistant",
          content: "Total belanja minggu ini Rp 75.000.",
          verified: true,
        },
      ],
    });

    render(
      <SessionProvider initialSession={mockSession}>
        <ChatPage />
      </SessionProvider>,
    );

    const copyBtn = await screen.findByRole("button", { name: "Salin jawaban" });
    fireEvent.click(copyBtn);

    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith("Total belanja minggu ini Rp 75.000.");
    });
    expect(screen.getByText("Tersalin")).toBeTruthy();
  });
});
