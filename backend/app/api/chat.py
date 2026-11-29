from __future__ import annotations

import json
import re
from datetime import date

from flask import Blueprint, current_app, g, jsonify, request
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from ..chat_tools import ReadOnlyTools
from ..chat_verifier import verify_answer
from ..db import connect, tx
from ..errors import ProblemError
from ..llm import LLMUnavailable, build_llm
from ..security import RateLimiter, require_auth
from ..utils import new_id, utc_now

chat_api = Blueprint("chat", __name__, url_prefix="/api/v1")


class MessageRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    content: str = Field(min_length=1, max_length=500)
    ledger_ids: list[str] | None = None


def _uid():
    return g.current_user["user_id"]


def _body():
    try:
        return MessageRequest.model_validate(request.get_json(silent=True) or {})
    except ValidationError as error:
        raise ProblemError(422, "VALIDATION_ERROR", "Request body is invalid") from error


def _thread(connection, thread_id):
    row = connection.execute(
        "SELECT * FROM chat_threads WHERE id = ? AND user_id = ?", (thread_id, _uid())
    ).fetchone()
    if not row:
        raise ProblemError(404, "THREAD_NOT_FOUND", "Chat thread not found")
    return row


@chat_api.post("/chat/threads")
@require_auth
def create_thread():
    thread_id = new_id()
    now = utc_now()
    connection = connect(current_app.config["SETTINGS"].database_path)
    try:
        connection.execute(
            "INSERT INTO chat_threads(id, user_id, title, created_at, updated_at) VALUES (?, ?, 'Percakapan baru', ?, ?)",
            (thread_id, _uid(), now, now),
        )
        return jsonify(
            {"id": thread_id, "title": "Percakapan baru", "created_at": now, "updated_at": now}
        ), 201
    finally:
        connection.close()


@chat_api.get("/chat/threads")
@require_auth
def list_threads():
    connection = connect(current_app.config["SETTINGS"].database_path)
    try:
        rows = connection.execute(
            "SELECT id, title, created_at, updated_at FROM chat_threads WHERE user_id = ? ORDER BY updated_at DESC",
            (_uid(),),
        ).fetchall()
        return jsonify({"threads": [dict(row) for row in rows]})
    finally:
        connection.close()


@chat_api.get("/chat/threads/<thread_id>/messages")
@require_auth
def list_messages(thread_id):
    connection = connect(current_app.config["SETTINGS"].database_path)
    try:
        _thread(connection, thread_id)
        rows = connection.execute(
            "SELECT id, role, content, tool_calls, blocks, verified, created_at FROM chat_messages WHERE thread_id = ? ORDER BY created_at, id",
            (thread_id,),
        ).fetchall()
        return jsonify(
            {
                "messages": [
                    {
                        **dict(row),
                        "tool_calls": json.loads(row["tool_calls"]) if row["tool_calls"] else None,
                        "blocks": json.loads(row["blocks"]) if row["blocks"] else None,
                        "verified": bool(row["verified"]),
                    }
                    for row in rows
                ]
            }
        )
    finally:
        connection.close()


@chat_api.post("/chat/threads/<thread_id>/messages")
@require_auth
def send_message(thread_id):
    payload = _body()
    settings = current_app.config["SETTINGS"]
    limiter: RateLimiter = current_app.extensions["rate_limiter"]
    limiter.check(f"chat:{_uid()}", 20)
    busy = current_app.extensions.setdefault("chat_busy", set())
    if _uid() in busy:
        raise ProblemError(429, "CHAT_BUSY", "Another chat request is running")
    busy.add(_uid())
    try:
        connection = connect(settings.database_path)
        try:
            _thread(connection, thread_id)
            user = connection.execute(
                "SELECT ai_notice_ack_at FROM users WHERE id = ?", (_uid(),)
            ).fetchone()
            if not user or not user["ai_notice_ack_at"]:
                raise ProblemError(
                    409, "AI_NOTICE_REQUIRED", "AI notice must be acknowledged first"
                )
            usage_date = date.today().isoformat()
            with tx(connection, write=True):
                usage = connection.execute(
                    "SELECT chat_count FROM llm_usage WHERE user_id = ? AND usage_date = ?",
                    (_uid(), usage_date),
                ).fetchone()
                if usage and usage["chat_count"] >= settings.limit_chat_per_day:
                    raise ProblemError(429, "QUOTA_EXCEEDED", "Daily chat quota exceeded")
                connection.execute(
                    "INSERT INTO llm_usage(user_id, usage_date, chat_count) VALUES (?, ?, 1) ON CONFLICT(user_id, usage_date) DO UPDATE SET chat_count = chat_count + 1",
                    (_uid(), usage_date),
                )
                now = utc_now()
                connection.execute(
                    "INSERT INTO chat_messages(id, thread_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)",
                    (new_id(), thread_id, payload.content, now),
                )
                history = connection.execute(
                    "SELECT role, content FROM chat_messages WHERE thread_id = ? ORDER BY created_at DESC LIMIT 6",
                    (thread_id,),
                ).fetchall()
                member_ledgers = connection.execute(
                    "SELECT l.id, l.type FROM ledgers l JOIN ledger_members m ON m.ledger_id = l.id "
                    "WHERE m.user_id = ? AND l.deleted_at IS NULL",
                    (_uid(),),
                ).fetchall()
            accessible_ids = {row["id"] for row in member_ledgers}
            personal_ids = {row["id"] for row in member_ledgers if row["type"] == "personal"}
            if payload.ledger_ids is not None:
                allowed_ids = (set(payload.ledger_ids) & accessible_ids) | personal_ids
            else:
                allowed_ids = accessible_ids

            tools = ReadOnlyTools(settings.database_path, _uid(), allowed_ledger_ids=allowed_ids)
            watched_ledgers = tools.list_ledgers()
            try:
                result = build_llm(settings).answer(
                    payload.content,
                    {
                        "history": [dict(row) for row in reversed(history)],
                        "watched_ledgers": watched_ledgers,
                    },
                    tools,
                )
            except LLMUnavailable as error:
                raise ProblemError(503, "LLM_UNAVAILABLE", str(error)) from error

            def _collect_numbers(obj, target: set[str]):
                if isinstance(obj, bool):
                    return
                if isinstance(obj, (int, float)):
                    target.add(str(obj))
                elif isinstance(obj, str):
                    target.update(re.findall(r"\d[\d.,]*", obj))
                elif isinstance(obj, list):
                    for item in obj:
                        _collect_numbers(item, target)
                elif isinstance(obj, dict):
                    for val in obj.values():
                        _collect_numbers(val, target)

            def _fmt_amount(amount, currency="IDR"):
                if amount is None:
                    return "-"
                if currency == "IDR":
                    return f"Rp {amount:,}".replace(",", ".")
                return f"{currency} {amount / 100:,.2f}"

            allowed: set[str] = {str(len(watched_ledgers)), date.today().isoformat()}
            for call in result.get("tool_calls", []):
                tool_result = call.get("result", {})
                _collect_numbers(tool_result, allowed)
                if isinstance(tool_result, dict) and isinstance(tool_result.get("groups"), list):
                    allowed.add(str(len(tool_result["groups"])))

            content, verified = verify_answer(result.get("content", ""), allowed, payload.content)
            blocks = []
            seen_block_titles: set[str] = set()
            budget_rows = []
            seen_budget_ledgers: set[str] = set()

            def _add_block(title: str, columns: list[str], rows: list[list[str]]):
                if not rows or title in seen_block_titles:
                    return
                seen_block_titles.add(title)
                blocks.append(
                    {
                        "type": "table",
                        "title": title,
                        "columns": columns,
                        "rows": rows,
                    }
                )

            def _append_budget_entry(entry: dict):
                if entry.get("limit_minor") is None:
                    return
                name_key = entry.get("ledger_name") or "-"
                if name_key in seen_budget_ledgers:
                    return
                seen_budget_ledgers.add(name_key)
                cur = entry.get("currency") or "IDR"
                level_map = {"normal": "Aman", "warning": "Hampir penuh", "over": "Melebihi batas"}
                budget_rows.append(
                    [
                        name_key,
                        _fmt_amount(entry.get("spent_minor"), cur),
                        _fmt_amount(entry.get("limit_minor"), cur),
                        level_map.get(str(entry.get("level") or "normal"), str(entry.get("level") or "normal")),
                    ]
                )

            for call in result.get("tool_calls", []):
                name = call.get("name")
                value = call.get("result", {})
                if not isinstance(value, dict):
                    continue
                currency = value.get("currency") or "IDR"
                ledger_name = value.get("ledger_name")
                if value.get("groups"):
                    has_qty = any("total_qty" in item for item in value["groups"])
                    if has_qty:
                        _add_block(
                            f"Item Teratas — {ledger_name}" if ledger_name else "Item Teratas",
                            ["Item", "Qty", "Jumlah"],
                            [
                                [
                                    item["label"],
                                    str(item.get("total_qty", "-")),
                                    _fmt_amount(item.get("amount_minor"), currency),
                                ]
                                for item in value["groups"]
                            ],
                        )
                    else:
                        _add_block(
                            f"Ringkasan — {ledger_name}" if ledger_name else "Ringkasan",
                            ["Kelompok", "Jumlah"],
                            [
                                [item["label"], _fmt_amount(item.get("amount_minor"), currency)]
                                for item in value["groups"]
                            ],
                        )
                if value.get("items"):
                    _add_block(
                        f"Daftar Item — {ledger_name}" if ledger_name else "Daftar Item",
                        ["Tanggal", "Item", "Toko", "Qty", "Jumlah"],
                        [
                            [
                                item.get("date") or "-",
                                item.get("name") or "-",
                                item.get("merchant") or "-",
                                str(item.get("qty", 1)),
                                _fmt_amount(item.get("amount_minor"), item.get("currency") or currency),
                            ]
                            for item in value["items"]
                        ],
                    )
                if value.get("receipts"):
                    show_book_col = len(watched_ledgers) > 1
                    cols = ["Tanggal", "Toko", "Buku", "Jumlah"] if show_book_col else ["Tanggal", "Toko", "Jumlah"]
                    rows_out = [
                        (
                            [
                                item.get("date") or "-",
                                item.get("merchant") or "-",
                                item.get("ledger_name") or "-",
                                _fmt_amount(item.get("total_minor"), item.get("currency") or currency),
                            ]
                            if show_book_col
                            else [
                                item.get("date") or "-",
                                item.get("merchant") or "-",
                                _fmt_amount(item.get("total_minor"), item.get("currency") or currency),
                            ]
                        )
                        for item in value["receipts"]
                    ]
                    _add_block(
                        f"Daftar Transaksi — {ledger_name}" if ledger_name else "Daftar Transaksi",
                        cols,
                        rows_out,
                    )
                if name == "get_budget_status":
                    if isinstance(value.get("budgets"), list):
                        for entry in value["budgets"]:
                            if isinstance(entry, dict):
                                _append_budget_entry(entry)
                    else:
                        _append_budget_entry(value)
                if name == "get_ledger_members" and isinstance(value.get("ledgers"), list):
                    for book_entry in value["ledgers"]:
                        members = book_entry.get("members") or []
                        b_name = book_entry.get("ledger_name") or "Buku"
                        b_cur = book_entry.get("currency") or "IDR"
                        _add_block(
                            f"Anggota — {b_name}",
                            ["Nama", "Peran", "Transaksi", "Total"],
                            [
                                [
                                    m.get("name") or "-",
                                    "Pemilik" if m.get("role") == "owner" else "Anggota",
                                    str(m.get("receipt_count", 0)),
                                    _fmt_amount(m.get("total_spent_minor"), b_cur),
                                ]
                                for m in members
                            ],
                        )
            if budget_rows:
                _add_block(
                    "Status Anggaran",
                    ["Buku", "Terpakai", "Batas", "Status"],
                    budget_rows,
                )
            connection = connect(settings.database_path)
            try:
                with tx(connection, write=True):
                    message_id = new_id()
                    now = utc_now()
                    connection.execute(
                        "INSERT INTO chat_messages(id, thread_id, role, content, tool_calls, blocks, verified, created_at) VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?)",
                        (
                            message_id,
                            thread_id,
                            content,
                            json.dumps(result.get("tool_calls", [])),
                            json.dumps(blocks),
                            int(verified),
                            now,
                        ),
                    )
                    connection.execute(
                        "UPDATE chat_threads SET title = CASE WHEN title = 'Percakapan baru' THEN ? ELSE title END, updated_at = ? WHERE id = ?",
                        (payload.content[:40], now, thread_id),
                    )
                return jsonify(
                    {
                        "id": message_id,
                        "thread_id": thread_id,
                        "role": "assistant",
                        "content": content,
                        "blocks": blocks,
                        "verified": verified,
                        "created_at": now,
                    }
                )
            finally:
                connection.close()
        finally:
            connection.close()
    finally:
        busy.discard(_uid())


@chat_api.delete("/chat/threads/<thread_id>")
@require_auth
def delete_thread(thread_id):
    connection = connect(current_app.config["SETTINGS"].database_path)
    try:
        _thread(connection, thread_id)
        connection.execute("DELETE FROM chat_threads WHERE id = ?", (thread_id,))
        return "", 204
    finally:
        connection.close()
