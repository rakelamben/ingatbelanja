from __future__ import annotations

import json
import re
from datetime import date

import httpx


class LLMUnavailable(RuntimeError):
    pass


class NoneLLM:
    def answer(self, question, context, tools):
        raise LLMUnavailable("LLM is unavailable")


def _format_amount(amount_minor: int | None, currency: str = "IDR") -> str:
    if amount_minor is None:
        return "-"
    if currency == "IDR":
        return f"Rp {amount_minor:,}".replace(",", ".")
    return f"{currency} {amount_minor / 100:,.2f}"


# Helpers di bawah ini hanya digunakan oleh FakeLLM (mode offline / unit test).
def _detect_period(q: str) -> str:
    if any(p in q for p in ("selama ini", "sepanjang waktu", "semua waktu", "pernah")):
        return "all_time"
    if "tahun ini" in q:
        return "this_year"
    if "kemarin" in q:
        return "yesterday"
    if "hari ini" in q:
        return "today"
    if "bulan lalu" in q:
        return "last_month"
    if "minggu" in q or "7 hari" in q:
        return "last_7_days"
    if "30 hari" in q:
        return "last_30_days"
    return "this_month"


def _detect_group_by(q: str) -> str:
    if "kategori" in q:
        return "category"
    if "merchant" in q or "toko" in q:
        return "merchant"
    if "per bulan" in q or "bulanan" in q:
        return "month"
    if "item teratas" in q or "barang teratas" in q or "paling sering dibeli" in q:
        return "item"
    if "hari" in q or "harian" in q or "rata-rata" in q:
        return "day"
    return "none"


def classify_intent(question: str) -> dict[str, str]:
    q = question.casefold().strip()
    period = _detect_period(q)
    group_by = _detect_group_by(q)

    if any(
        phrase in q
        for phrase in ("daftar buku", "buku apa", "daftar dompet", "dompet apa", "ledger yang")
    ):
        return {"intent": "list_ledgers", "period": period, "group_by": group_by, "keyword": ""}

    if any(
        word in q
        for word in ("anggaran", "budget", "limit", "batas pengeluaran", "sisa limit")
    ):
        return {"intent": "budget_status", "period": period, "group_by": group_by, "keyword": ""}

    if any(word in q for word in ("anggota", "teman terlibat", "siapa yang paling banyak")):
        return {"intent": "ledger_members", "period": period, "group_by": group_by, "keyword": ""}

    if "bandingkan" in q or "dibanding" in q:
        return {"intent": "compare_periods", "period": period, "group_by": group_by, "keyword": ""}

    if any(word in q for word in ("cari ", "pernah beli", "harga ", "beli ")):
        match = re.search(r"(?:cari|pernah beli|harga|beli)\s+([a-z0-9\s-]{1,40})", q)
        kw = (match.group(1).strip().split()[0] if match and match.group(1).strip() else "item")[:40]
        return {
            "intent": "search_items",
            "period": period if period != "this_month" else "all_time",
            "group_by": group_by,
            "keyword": kw,
        }

    if any(word in q for word in ("struk terakhir", "transaksi terakhir", "paling mahal")):
        return {"intent": "recent_receipts", "period": period, "group_by": group_by, "keyword": ""}

    if any(
        word in q
        for word in (
            "belanja",
            "pengeluaran",
            "struk",
            "total",
            "makan",
            "item",
            "kategori",
            "toko",
            "merchant",
            "hari",
            "kemarin",
            "minggu",
            "bulan",
            "tahun",
            "rata-rata",
        )
    ):
        return {
            "intent": "spending_summary",
            "period": period,
            "group_by": group_by,
            "keyword": "",
        }

    if any(
        word in q
        for word in ("halo", "hai", "hi", "selamat", "terima kasih", "makasih", "bantuan", "help")
    ):
        return {"intent": "greeting", "period": period, "group_by": group_by, "keyword": ""}

    return {"intent": "out_of_scope", "period": period, "group_by": group_by, "keyword": ""}


class FakeLLM:
    def answer(self, question, context, tools):
        classified = classify_intent(question)
        intent = classified["intent"]
        period = classified["period"]
        group_by = classified["group_by"]

        if intent == "greeting":
            return {
                "content": (
                    "Halo! Aku bisa membantumu mengecek total pengeluaran, kategori terbesar, "
                    "pencarian item, perbandingan periode, anggota buku bersama, dan status anggaran."
                ),
                "tool_calls": [],
            }

        if intent == "out_of_scope":
            return {
                "content": "Aku hanya bisa membantu membaca data pengeluaran dan anggaran belanjamu.",
                "tool_calls": [],
            }

        ledgers = tools.list_ledgers()
        if intent == "list_ledgers":
            names = ", ".join(item["name"] for item in ledgers) or "-"
            return {
                "content": f"Saat ini aku memantau {len(ledgers)} buku: {names}.",
                "tool_calls": [{"name": "list_ledgers", "result": {"ledgers": ledgers}}],
            }

        if intent == "budget_status":
            res = tools.budget_status("all")
            parts = []
            for item in res.get("budgets", []):
                if item["limit_minor"] is not None:
                    parts.append(
                        f"{item['ledger_name']}: terpakai {_format_amount(item['spent_minor'], item['currency'])} "
                        f"dari batas {_format_amount(item['limit_minor'], item['currency'])} ({item['level']})"
                    )
            content = (
                "Status anggaran saat ini: " + "; ".join(parts) + "."
                if parts
                else "Belum ada batas anggaran aktif pada buku yang dipantau."
            )
            return {
                "content": content,
                "tool_calls": [{"name": "get_budget_status", "result": res}],
            }

        if intent == "ledger_members":
            res = tools.ledger_members("all", period)
            parts = [
                f"{book['ledger_name']} ({book['member_count']} anggota)"
                for book in res.get("ledgers", [])
            ]
            content = (
                "Anggota buku yang dipantau: " + "; ".join(parts) + "."
                if parts
                else "Belum ada data anggota buku."
            )
            return {
                "content": content,
                "tool_calls": [{"name": "get_ledger_members", "result": res}],
            }

        if intent == "compare_periods":
            res = tools.compare_periods("all", "this_month", "last_month")
            cur = res["current"]
            prev = res["previous"]
            currency = res["currency"] or "IDR"
            if res["multi_currency"]:
                content = f"Perbandingan melibatkan {len(res['by_ledger'])} buku lintas mata uang."
            else:
                content = (
                    f"Pengeluaran periode ini {_format_amount(cur['total_minor'], currency)} "
                    f"dibanding periode sebelumnya {_format_amount(prev['total_minor'], currency)}."
                )
            return {
                "content": content,
                "tool_calls": [{"name": "compare_periods", "result": res}],
            }

        if intent == "search_items":
            kw = classified["keyword"] or "item"
            res = tools.search_items("all", kw, period)
            currency = res["currency"] or "IDR"
            content = (
                f"Ditemukan {res['receipt_count']} transaksi ({res['total_qty']} qty) untuk '{kw}' "
                f"dengan total {_format_amount(res['total_amount_minor'], currency)}."
            )
            return {
                "content": content,
                "tool_calls": [{"name": "search_items", "result": res}],
            }

        if intent == "recent_receipts":
            sort_by = "amount_desc" if "mahal" in question.casefold() else "date_desc"
            res = tools.recent_receipts("all", period, sort_by=sort_by)
            content = f"Ditemukan {res['total_matching_count']} transaksi yang cocok."
            return {
                "content": content,
                "tool_calls": [{"name": "get_recent_receipts", "result": res}],
            }

        res = tools.summary("all", period, group_by)
        if len(res["by_ledger"]) == 1:
            only = res["by_ledger"][0]
            desc = (
                f"Total pengeluaran di {only['ledger_name']} adalah "
                f"{_format_amount(only['total_minor'], only['currency'])} dari {only['count']} struk."
            )
            if res.get("groups"):
                desc += f" Terdapat {len(res['groups'])} kelompok data."
        else:
            details = "; ".join(
                f"{s['ledger_name']}: {_format_amount(s['total_minor'], s['currency'])} ({s['count']} struk)"
                for s in res["by_ledger"]
            )
            desc = f"Ringkasan pengeluaran dari {len(res['by_ledger'])} buku yang dipantau — {details}."
        return {
            "content": desc,
            "tool_calls": [{"name": "get_spending_summary", "result": res}],
        }


PERIOD_ENUM = [
    "today",
    "yesterday",
    "last_7_days",
    "last_30_days",
    "this_month",
    "last_month",
    "this_year",
    "all_time",
    "custom",
]

GROQ_CHAT_TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "list_ledgers",
            "description": "Melihat daftar seluruh buku pengeluaran (Dompet Pribadi & Buku Bersama) yang sedang dipantau pengguna beserta mata uang dan jumlah anggotanya.",
            "parameters": {
                "type": "object",
                "properties": {},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_spending_summary",
            "description": (
                "Mendapatkan total pengeluaran, jumlah struk, rata-rata harian/per struk, rincian per buku, "
                "serta pengelompokan berdasarkan kategori, toko/merchant, tanggal, bulan, atau item teratas."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "ledger": {
                        "type": "string",
                        "description": (
                            "Rujukan buku: gunakan 'all' untuk menggabungkan semua buku yang dipantau "
                            "(default jika pengguna tidak menyebut buku tertentu), 'personal' untuk dompet pribadi, "
                            "atau 't1', 't2', dst. / nama buku untuk buku bersama tertentu."
                        ),
                        "default": "all",
                    },
                    "period": {
                        "type": "string",
                        "enum": PERIOD_ENUM,
                        "description": "Periode waktu belanja. Gunakan 'all_time' untuk 'selama ini'/'sepanjang waktu', 'this_year' untuk tahun ini, atau 'custom' dengan from & to (YYYY-MM-DD).",
                        "default": "this_month",
                    },
                    "from": {
                        "type": "string",
                        "description": "Tanggal mulai (YYYY-MM-DD), wajib jika period='custom'.",
                    },
                    "to": {
                        "type": "string",
                        "description": "Tanggal akhir (YYYY-MM-DD), wajib jika period='custom'.",
                    },
                    "group_by": {
                        "type": "string",
                        "enum": ["none", "category", "merchant", "day", "month", "item"],
                        "description": "Pengelompokan rincian: 'category' (kategori), 'merchant' (toko), 'day' (per hari), 'month' (tren per bulan), 'item' (item teratas), atau 'none' (agregat total).",
                        "default": "none",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "compare_periods",
            "description": (
                "Membandingkan total pengeluaran dan jumlah struk antara dua periode waktu "
                "(menghasilkan selisih nominal, persentase naik/turun, dan rincian per buku)."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "ledger": {
                        "type": "string",
                        "description": "'all' untuk semua buku yang dipantau (default), 'personal', atau 't1', 't2', dst.",
                        "default": "all",
                    },
                    "current_period": {
                        "type": "string",
                        "enum": [p for p in PERIOD_ENUM if p != "all_time"],
                        "description": "Periode utama yang dibandingkan (default 'this_month').",
                        "default": "this_month",
                    },
                    "previous_period": {
                        "type": "string",
                        "enum": ["auto", *[p for p in PERIOD_ENUM if p != "all_time"]],
                        "description": "Periode pembanding (default 'last_month', atau 'auto' untuk rentang durasi sama tepat sebelumnya).",
                        "default": "last_month",
                    },
                    "current_from": {"type": "string", "description": "YYYY-MM-DD jika current_period='custom'."},
                    "current_to": {"type": "string", "description": "YYYY-MM-DD jika current_period='custom'."},
                    "previous_from": {"type": "string", "description": "YYYY-MM-DD jika previous_period='custom'."},
                    "previous_to": {"type": "string", "description": "YYYY-MM-DD jika previous_period='custom'."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search_items",
            "description": (
                "Mencari item/barang belanja tertentu berdasarkan kata kunci nama barang. "
                "Mengembalikan total frekuensi transaksi (receipt_count), total kuantitas (total_qty), "
                "total pengeluaran, harga min/maks, tanggal pertama & terakhir beli, rincian per buku, dan 20 pembelian terbaru."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "ledger": {
                        "type": "string",
                        "description": "'all' untuk semua buku yang dipantau (default), 'personal', atau 't1', 't2', dst.",
                        "default": "all",
                    },
                    "keyword": {
                        "type": "string",
                        "description": "Kata kunci nama barang yang dicari (maksimal 40 karakter, misal 'indomie', 'kopi', 'bensin').",
                    },
                    "period": {
                        "type": "string",
                        "enum": PERIOD_ENUM,
                        "description": "Periode pencarian (default 'all_time' untuk seluruh riwayat).",
                        "default": "all_time",
                    },
                    "from": {"type": "string", "description": "YYYY-MM-DD jika period='custom'."},
                    "to": {"type": "string", "description": "YYYY-MM-DD jika period='custom'."},
                },
                "required": ["keyword"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_recent_receipts",
            "description": (
                "Melihat daftar struk/transaksi terbaru atau termahal, opsional disaring berdasarkan nama toko/merchant."
            ),
            "parameters": {
                "type": "object",
                "properties": {
                    "ledger": {
                        "type": "string",
                        "description": "'all' untuk semua buku yang dipantau (default), 'personal', atau 't1', 't2', dst.",
                        "default": "all",
                    },
                    "period": {
                        "type": "string",
                        "enum": PERIOD_ENUM,
                        "description": "Periode waktu transaksi (default 'last_30_days').",
                        "default": "last_30_days",
                    },
                    "merchant": {
                        "type": "string",
                        "description": "Filter opsional nama toko/merchant (misal 'indomaret', 'alfamart').",
                    },
                    "sort_by": {
                        "type": "string",
                        "enum": ["date_desc", "amount_desc"],
                        "description": "'date_desc' untuk transaksi terbaru, 'amount_desc' untuk transaksi termahal.",
                        "default": "date_desc",
                    },
                    "limit": {
                        "type": "integer",
                        "description": "Jumlah maksimum struk yang dikembalikan (1-20, default 10).",
                        "default": 10,
                    },
                    "from": {"type": "string", "description": "YYYY-MM-DD jika period='custom'."},
                    "to": {"type": "string", "description": "YYYY-MM-DD jika period='custom'."},
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_budget_status",
            "description": "Melihat status batas anggaran (limit), total terpakai, sisa anggaran, dan persentase pemakaian pada buku pengeluaran yang dipantau.",
            "parameters": {
                "type": "object",
                "properties": {
                    "ledger": {
                        "type": "string",
                        "description": "'all' untuk mengecek anggaran semua buku yang dipantau (default), 'personal', atau 't1', 't2', dst.",
                        "default": "all",
                    },
                },
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "get_ledger_members",
            "description": "Melihat daftar anggota/teman terlibat pada buku bersama yang dipantau beserta jumlah transaksi dan total pengeluaran masing-masing anggota.",
            "parameters": {
                "type": "object",
                "properties": {
                    "ledger": {
                        "type": "string",
                        "description": "'all' untuk semua buku bersama yang dipantau (default), atau 't1', 't2', dst.",
                        "default": "all",
                    },
                    "period": {
                        "type": "string",
                        "enum": PERIOD_ENUM,
                        "description": "Periode perhitungan kontribusi belanja (default 'all_time').",
                        "default": "all_time",
                    },
                    "from": {"type": "string", "description": "YYYY-MM-DD jika period='custom'."},
                    "to": {"type": "string", "description": "YYYY-MM-DD jika period='custom'."},
                },
            },
        },
    },
]


class GroqLLM:
    def __init__(self, settings):
        self.settings = settings

    def _dispatch_tool(self, tools, func_name: str, args: dict):
        if func_name == "list_ledgers":
            return {"ledgers": tools.list_ledgers()}
        if func_name == "get_spending_summary":
            return tools.summary(
                ledger=args.get("ledger", "all"),
                period=args.get("period", "this_month"),
                group_by=args.get("group_by", "none"),
                start=args.get("from"),
                end=args.get("to"),
            )
        if func_name == "compare_periods":
            return tools.compare_periods(
                ledger=args.get("ledger", "all"),
                current_period=args.get("current_period", "this_month"),
                previous_period=args.get("previous_period", "last_month"),
                current_from=args.get("current_from"),
                current_to=args.get("current_to"),
                previous_from=args.get("previous_from"),
                previous_to=args.get("previous_to"),
            )
        if func_name == "search_items":
            return tools.search_items(
                ledger=args.get("ledger", "all"),
                keyword=str(args.get("keyword", ""))[:40],
                period=args.get("period", "all_time"),
                start=args.get("from"),
                end=args.get("to"),
            )
        if func_name == "get_recent_receipts":
            return tools.recent_receipts(
                ledger=args.get("ledger", "all"),
                period=args.get("period", "last_30_days"),
                merchant=args.get("merchant"),
                sort_by=args.get("sort_by", "date_desc"),
                limit=args.get("limit", 10),
                start=args.get("from"),
                end=args.get("to"),
            )
        if func_name == "get_budget_status":
            return tools.budget_status(ledger=args.get("ledger", "all"))
        if func_name == "get_ledger_members":
            return tools.ledger_members(
                ledger=args.get("ledger", "all"),
                period=args.get("period", "all_time"),
                start=args.get("from"),
                end=args.get("to"),
            )
        return {"error": f"Tool tidak dikenal: {func_name}"}

    def answer(self, question, context, tools):
        if not self.settings.groq_api_key:
            raise LLMUnavailable("Groq API key is missing")

        watched = context.get("watched_ledgers") or tools.list_ledgers()
        watched_desc = ", ".join(
            f"{item['ref']} ({item['name']}, {item['currency']})" for item in watched
        )
        today_str = date.today().isoformat()

        system_instruction = (
            "Kamu adalah asisten keuangan IngatBelanjaan. "
            "Tugasmu membantu pengguna memahami data pengeluaran, transaksi, item belanja, toko, "
            "kategori, tren, anggota buku bersama, dan anggaran mereka secara akurat dan ringkas.\n"
            f"Tanggal hari ini: {today_str}.\n"
            f"Buku yang sedang dipantau pengguna ({len(watched)} buku): {watched_desc}.\n"
            "Aturan penting:\n"
            "1. Ruang lingkup: Jawab semua pertanyaan yang berkaitan dengan pengeluaran, belanja, item, toko, "
            "kategori, tren, buku bersama, atau anggaran pengguna (termasuk pertanyaan lanjutan dari riwayat chat). "
            "Jika pertanyaan benar-benar di luar topik tersebut (misalnya pengetahuan umum, coding, cuaca, politik), "
            "tolak secara singkat tanpa memanggil tool: 'Aku hanya bisa membantu membaca data pengeluaran dan anggaran belanjamu.'\n"
            "2. Selalu gunakan tool yang tersedia untuk mengambil data riil. Jangan pernah mengarang angka.\n"
            "3. Multi-buku: Jika lebih dari 1 buku dipantau dan pengguna tidak menyebut buku tertentu, "
            "gunakan ledger='all' untuk mencakup semua buku yang dipantau, lalu sebutkan hasil keseluruhan "
            "serta rincian per buku (terutama jika ada data di lebih dari satu buku atau lintas mata uang).\n"
            "4. Gunakan angka yang sudah dihitung tool (seperti receipt_count, total_qty, total_amount_minor, "
            "diff_minor, pct_change, avg_per_calendar_day_minor, remaining_minor) tanpa menghitung ulang secara kira-kira.\n"
            "5. Langsung jawab inti pertanyaan secara singkat dan ramah menggunakan sapaan 'kamu' (bukan 'Anda'). "
            "Jangan mengulang pertanyaan pengguna dan jangan menambahkan basa-basi penutup.\n"
            "6. Format nominal Rupiah sebagai 'Rp 0' atau 'Rp 125.000' (bukan '0 IDR').\n"
            "7. Jangan membuat tabel markdown untuk data rincian yang sudah dikembalikan tool karena aplikasi "
            "sudah menampilkannya sebagai tabel terpisah; cukup tulis ringkasan singkat atau poin penting.\n"
            "8. Dilarang menyebut nama parameter, tool, atau enum teknis internal seperti 'all_time', 'last_30_days', "
            "'this_month', 'personal', 't1', 'ledger', atau 'receipt_count'; selalu gunakan bahasa Indonesia alami.\n"
            "9. Jangan mengawali jawaban dengan 'Hai!' atau sapaan jika pengguna langsung bertanya, dan hindari emoji berlebihan.\n"
        )

        messages = [{"role": "system", "content": system_instruction}]

        for msg in context.get("history", []):
            role = "assistant" if msg.get("role") == "assistant" else "user"
            content = msg.get("content")
            if content:
                cleaned = re.sub(r"^Ini data yang kutemukan:\s*\n?", "", str(content))
                messages.append({"role": role, "content": cleaned})

        messages.append({"role": "user", "content": question})

        headers = {
            "Authorization": f"Bearer {self.settings.groq_api_key}",
            "Content-Type": "application/json",
        }

        try:
            executed_tools = []
            seen_calls: set[tuple[str, str]] = set()
            max_rounds = max(1, int(getattr(self.settings, "llm_max_tool_calls", 5)))
            for round_idx in range(max_rounds + 1):
                body = {
                    "model": self.settings.groq_model,
                    "messages": messages,
                    "max_tokens": self.settings.llm_max_output_tokens,
                    "temperature": 0.2,
                }
                if round_idx < max_rounds:
                    body["tools"] = GROQ_CHAT_TOOLS
                    body["tool_choice"] = "auto"

                response = httpx.post(
                    f"{self.settings.groq_base_url}/chat/completions",
                    headers=headers,
                    json=body,
                    timeout=self.settings.llm_timeout_s,
                )
                response.raise_for_status()
                choice = response.json()["choices"][0]
                message = choice["message"]
                tool_calls = message.get("tool_calls") or []

                if not tool_calls:
                    final_text = str(message.get("content") or "").strip()[:4000]
                    if not final_text:
                        final_text = "Maaf, aku belum bisa menyusun jawaban dari data yang ditemukan. Coba ajukan pertanyaan lebih spesifik."
                    return {
                        "content": final_text,
                        "tool_calls": executed_tools,
                    }

                messages.append(message)
                for call in tool_calls:
                    func_name = call.get("function", {}).get("name") or ""
                    raw_args = call.get("function", {}).get("arguments", "{}")
                    try:
                        args = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                        if not isinstance(args, dict):
                            args = {}
                    except Exception:
                        args = {}

                    signature = (func_name, json.dumps(args, sort_keys=True, ensure_ascii=False))
                    if signature in seen_calls:
                        tool_result = {
                            "note": "Data untuk panggilan ini sudah diambil sebelumnya. Gunakan hasil sebelumnya untuk menyusun jawaban."
                        }
                    else:
                        seen_calls.add(signature)
                        try:
                            tool_result = self._dispatch_tool(tools, func_name, args)
                        except Exception as err:
                            tool_result = {"error": str(err)}
                        executed_tools.append({"name": func_name, "result": tool_result})

                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": call.get("id"),
                            "name": func_name,
                            "content": json.dumps(tool_result, ensure_ascii=False),
                        }
                    )

            return {
                "content": "Maaf, pemrosesan data memakan terlalu banyak langkah. Coba persempit pertanyaanmu.",
                "tool_calls": executed_tools,
            }

        except (httpx.HTTPError, KeyError, TypeError, ValueError) as error:
            raise LLMUnavailable(f"Groq request failed: {error}") from error


def build_llm(settings):
    if settings.llm_provider == "none":
        return NoneLLM()
    if settings.llm_provider == "groq":
        return GroqLLM(settings)
    return FakeLLM()
