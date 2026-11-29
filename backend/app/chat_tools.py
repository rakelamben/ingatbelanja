from __future__ import annotations

import re
from datetime import date, timedelta

from .db import connect
from .errors import ProblemError
from .utils import normalize_text

ALL_TIME_START = "0001-01-01"
ALL_TIME_END = "9999-12-31"


def _clean(value: str | None) -> str:
    return re.sub(r"[\x00-\x1f\x7f]", "", (value or ""))[:60]


def _format_qty(qty_milli: int | None) -> int | float:
    milli = int(qty_milli or 0)
    if milli % 1000 == 0:
        return milli // 1000
    return round(milli / 1000.0, 2)


def _validate_iso_date(value: str | None) -> str:
    if not value:
        raise ProblemError(422, "PERIOD_INVALID", "Custom period requires from and to")
    try:
        return date.fromisoformat(value).isoformat()
    except ValueError as error:
        raise ProblemError(
            422, "PERIOD_INVALID", "Date must use YYYY-MM-DD format"
        ) from error


def period_dates(period: str, start: str | None = None, end: str | None = None) -> tuple[str, str]:
    today = date.today()
    if period == "custom":
        s = _validate_iso_date(start)
        e = _validate_iso_date(end)
        if s > e:
            raise ProblemError(422, "PERIOD_INVALID", "Start date must be on or before end date")
        return s, e
    if period == "all_time":
        return ALL_TIME_START, ALL_TIME_END
    if period == "this_year":
        return date(today.year, 1, 1).isoformat(), today.isoformat()
    if period == "today":
        return today.isoformat(), today.isoformat()
    if period == "yesterday":
        value = today - timedelta(days=1)
        return value.isoformat(), value.isoformat()
    if period == "last_7_days":
        return (today - timedelta(days=6)).isoformat(), today.isoformat()
    if period == "last_30_days":
        return (today - timedelta(days=29)).isoformat(), today.isoformat()
    if period in {"this_month", "last_month"}:
        first = today.replace(day=1)
        if period == "last_month":
            last = first - timedelta(days=1)
            first = last.replace(day=1)
            return first.isoformat(), last.isoformat()
        next_month = date(
            first.year + (first.month == 12), 1 if first.month == 12 else first.month + 1, 1
        )
        return first.isoformat(), (next_month - timedelta(days=1)).isoformat()
    raise ProblemError(422, "PERIOD_INVALID", f"Unsupported period: {period}")


def _resolve_period_display(
    period: str, start: str, end: str, dates: list[str]
) -> dict[str, str | None]:
    if period != "all_time":
        return {"from": start, "to": end}
    valid_dates = [d for d in dates if d]
    if not valid_dates:
        return {"from": None, "to": None}
    return {"from": min(valid_dates), "to": max(valid_dates)}


def _in_clause(ids: list[str]) -> str:
    return ",".join("?" for _ in ids)


class ReadOnlyTools:
    def __init__(
        self,
        database_path,
        user_id: str,
        allowed_ledger_ids: set[str] | None = None,
    ):
        self.database_path = database_path
        self.user_id = user_id
        self.allowed_ledger_ids = allowed_ledger_ids

    def _accessible_ledgers(self, connection):
        rows = connection.execute(
            "SELECT l.* FROM ledgers l JOIN ledger_members m ON m.ledger_id = l.id "
            "WHERE m.user_id = ? AND l.deleted_at IS NULL ORDER BY l.type, l.created_at",
            (self.user_id,),
        ).fetchall()
        if self.allowed_ledger_ids is not None:
            rows = [row for row in rows if row["id"] in self.allowed_ledger_ids]
        return rows

    def _ledger(self, connection, ref: str):
        rows = self._accessible_ledgers(connection)
        if ref == "personal":
            row = next((item for item in rows if item["type"] == "personal"), None)
        else:
            row = next((item for item in rows if item["id"] == ref), None)
            if not row and ref.startswith("t"):
                trackers = [item for item in rows if item["type"] == "tracker"]
                try:
                    idx = int(ref[1:]) - 1
                    row = trackers[idx] if idx >= 0 else None
                except (ValueError, IndexError):
                    row = None
            if not row:
                ref_norm = normalize_text(ref)
                row = next(
                    (item for item in rows if normalize_text(item["name"]) == ref_norm),
                    None,
                )
        if not row:
            raise ProblemError(404, "LEDGER_NOT_FOUND", "Ledger reference not found")
        return row

    def _resolve_ledgers(self, connection, ref: str | None):
        if not ref or ref == "all":
            rows = self._accessible_ledgers(connection)
            if not rows:
                raise ProblemError(404, "LEDGER_NOT_FOUND", "No accessible ledgers found")
            return rows
        return [self._ledger(connection, ref)]

    def list_ledgers(self):
        connection = connect(self.database_path)
        try:
            rows = self._accessible_ledgers(connection)
            result = []
            tracker_index = 0
            for row in rows:
                if row["type"] == "personal":
                    ref = "personal"
                else:
                    tracker_index += 1
                    ref = f"t{tracker_index}"
                member_count = connection.execute(
                    "SELECT COUNT(*) FROM ledger_members WHERE ledger_id = ?",
                    (row["id"],),
                ).fetchone()[0]
                result.append(
                    {
                        "ref": ref,
                        "id": row["id"],
                        "name": _clean(row["name"]),
                        "type": row["type"],
                        "currency": row["currency_code"],
                        "member_count": member_count,
                    }
                )
            return result
        finally:
            connection.close()

    def summary(
        self,
        ledger: str = "all",
        period: str = "this_month",
        group_by: str = "none",
        start: str | None = None,
        end: str | None = None,
    ):
        connection = connect(self.database_path)
        try:
            books = self._resolve_ledgers(connection, ledger)
            start_s, end_s = period_dates(period, start, end)
            book_ids = [b["id"] for b in books]
            books_by_id = {b["id"]: b for b in books}
            placeholders = _in_clause(book_ids)

            rows = connection.execute(
                f"SELECT * FROM receipts WHERE ledger_id IN ({placeholders}) "
                "AND status = 'confirmed' AND deleted_at IS NULL AND purchased_on BETWEEN ? AND ?",
                (*book_ids, start_s, end_s),
            ).fetchall()

            currencies = {b["currency_code"] for b in books}
            single_currency = next(iter(currencies)) if len(currencies) == 1 else None
            multi_currency = single_currency is None

            by_ledger_map: dict[str, list[int]] = {b["id"]: [0, 0] for b in books}
            for row in rows:
                entry = by_ledger_map[row["ledger_id"]]
                entry[0] += row["total_ledger_minor"] or 0
                entry[1] += 1

            by_ledger = [
                {
                    "ledger_name": _clean(books_by_id[bid]["name"]),
                    "currency": books_by_id[bid]["currency_code"],
                    "total_minor": vals[0],
                    "count": vals[1],
                }
                for bid, vals in by_ledger_map.items()
            ]

            total = None if multi_currency else sum(row["total_ledger_minor"] or 0 for row in rows)
            receipt_count = len(rows)
            active_days = len({row["purchased_on"] for row in rows if row["purchased_on"]})

            period_days: int | None = None
            if period != "all_time":
                d_start = date.fromisoformat(start_s)
                d_end = date.fromisoformat(end_s)
                effective_end = min(d_end, date.today()) if period in {"this_month", "this_year"} else d_end
                period_days = max(1, (effective_end - d_start).days + 1)

            avg_per_receipt = (
                round(total / receipt_count) if (total is not None and receipt_count > 0) else 0
            ) if total is not None else None
            avg_per_active_day = (
                round(total / active_days) if (total is not None and active_days > 0) else 0
            ) if total is not None else None
            avg_per_calendar_day = (
                round(total / period_days)
                if (total is not None and period_days and period_days > 0)
                else None
            )

            groups_list: list[dict] = []
            if not multi_currency:
                if group_by == "day":
                    grouped: dict[str, list[int]] = {}
                    for row in rows:
                        key = row["purchased_on"] or "-"
                        grouped.setdefault(key, [0, 0])
                        grouped[key][0] += row["total_ledger_minor"] or 0
                        grouped[key][1] += 1
                    for key in sorted(grouped.keys()):
                        groups_list.append(
                            {
                                "label": key,
                                "amount_minor": grouped[key][0],
                                "display": str(grouped[key][0]),
                                "count": grouped[key][1],
                            }
                        )
                elif group_by == "month":
                    grouped = {}
                    for row in rows:
                        key = (row["purchased_on"] or "")[:7] or "-"
                        grouped.setdefault(key, [0, 0])
                        grouped[key][0] += row["total_ledger_minor"] or 0
                        grouped[key][1] += 1
                    for key in sorted(grouped.keys()):
                        groups_list.append(
                            {
                                "label": key,
                                "amount_minor": grouped[key][0],
                                "display": str(grouped[key][0]),
                                "count": grouped[key][1],
                            }
                        )
                elif group_by == "merchant":
                    grouped = {}
                    for row in rows:
                        key = _clean(row["merchant"] or "Tanpa merchant")
                        grouped.setdefault(key, [0, 0])
                        grouped[key][0] += row["total_ledger_minor"] or 0
                        grouped[key][1] += 1
                    for key, vals in sorted(grouped.items(), key=lambda x: x[1][0], reverse=True)[:15]:
                        groups_list.append(
                            {
                                "label": key,
                                "amount_minor": vals[0],
                                "display": str(vals[0]),
                                "count": vals[1],
                            }
                        )
                elif group_by == "category":
                    cat_rows = connection.execute(
                        f"SELECT COALESCE(c.name, 'Belum dikategorikan') AS label, "
                        "SUM(COALESCE(li.amount_ledger_minor, li.amount_minor, 0)) AS amount, "
                        "COUNT(*) AS count "
                        "FROM line_items li JOIN receipts r ON r.id = li.receipt_id "
                        "LEFT JOIN categories c ON c.id = li.category_id "
                        f"WHERE r.ledger_id IN ({placeholders}) AND r.status = 'confirmed' "
                        "AND r.deleted_at IS NULL AND r.purchased_on BETWEEN ? AND ? "
                        "GROUP BY label ORDER BY amount DESC",
                        (*book_ids, start_s, end_s),
                    ).fetchall()
                    for row in cat_rows:
                        amt = row["amount"] or 0
                        groups_list.append(
                            {
                                "label": _clean(row["label"]),
                                "amount_minor": amt,
                                "display": str(amt),
                                "count": row["count"] or 0,
                            }
                        )
                elif group_by == "item":
                    item_rows = connection.execute(
                        f"SELECT MIN(li.name) AS label, "
                        "SUM(COALESCE(li.amount_ledger_minor, li.amount_minor, 0)) AS amount, "
                        "COUNT(DISTINCT r.id) AS receipt_count, "
                        "COALESCE(SUM(li.qty_milli), 0) AS total_qty_milli "
                        "FROM line_items li JOIN receipts r ON r.id = li.receipt_id "
                        f"WHERE r.ledger_id IN ({placeholders}) AND r.status = 'confirmed' "
                        "AND r.deleted_at IS NULL AND r.purchased_on BETWEEN ? AND ? "
                        "GROUP BY li.name_norm ORDER BY amount DESC, receipt_count DESC LIMIT 15",
                        (*book_ids, start_s, end_s),
                    ).fetchall()
                    for row in item_rows:
                        amt = row["amount"] or 0
                        groups_list.append(
                            {
                                "label": _clean(row["label"] or "Item"),
                                "amount_minor": amt,
                                "display": str(amt),
                                "count": row["receipt_count"] or 0,
                                "total_qty": _format_qty(row["total_qty_milli"]),
                            }
                        )

            ledger_label = (
                _clean(books[0]["name"]) if len(books) == 1 else "Semua Buku Dipantau"
            )
            return {
                "ledger_name": ledger_label,
                "currency": single_currency,
                "multi_currency": multi_currency,
                "period_resolved": _resolve_period_display(
                    period, start_s, end_s, [row["purchased_on"] for row in rows]
                ),
                "total_minor": total,
                "count": receipt_count,
                "active_days": active_days,
                "period_days": period_days,
                "avg_per_receipt_minor": avg_per_receipt,
                "avg_per_active_day_minor": avg_per_active_day,
                "avg_per_calendar_day_minor": avg_per_calendar_day,
                "by_ledger": by_ledger,
                "groups": groups_list,
            }
        finally:
            connection.close()

    def compare_periods(
        self,
        ledger: str = "all",
        current_period: str = "this_month",
        previous_period: str = "last_month",
        current_from: str | None = None,
        current_to: str | None = None,
        previous_from: str | None = None,
        previous_to: str | None = None,
    ):
        connection = connect(self.database_path)
        try:
            books = self._resolve_ledgers(connection, ledger)
            cur_start, cur_end = period_dates(current_period, current_from, current_to)
            if previous_period == "auto":
                if current_period == "all_time":
                    raise ProblemError(
                        422, "PERIOD_INVALID", "Cannot auto-compare all_time period"
                    )
                p_start = date.fromisoformat(cur_start)
                p_end = date.fromisoformat(cur_end)
                prev_end_d = p_start - timedelta(days=1)
                prev_start_d = prev_end_d - (p_end - p_start)
                prev_start, prev_end = prev_start_d.isoformat(), prev_end_d.isoformat()
            else:
                prev_start, prev_end = period_dates(previous_period, previous_from, previous_to)

            book_ids = [b["id"] for b in books]
            placeholders = _in_clause(book_ids)
            currencies = {b["currency_code"] for b in books}
            single_currency = next(iter(currencies)) if len(currencies) == 1 else None
            multi_currency = single_currency is None

            cur_rows = connection.execute(
                f"SELECT ledger_id, COUNT(*) AS cnt, COALESCE(SUM(total_ledger_minor), 0) AS total "
                f"FROM receipts WHERE ledger_id IN ({placeholders}) "
                "AND status = 'confirmed' AND deleted_at IS NULL AND purchased_on BETWEEN ? AND ? "
                "GROUP BY ledger_id",
                (*book_ids, cur_start, cur_end),
            ).fetchall()
            prev_rows = connection.execute(
                f"SELECT ledger_id, COUNT(*) AS cnt, COALESCE(SUM(total_ledger_minor), 0) AS total "
                f"FROM receipts WHERE ledger_id IN ({placeholders}) "
                "AND status = 'confirmed' AND deleted_at IS NULL AND purchased_on BETWEEN ? AND ? "
                "GROUP BY ledger_id",
                (*book_ids, prev_start, prev_end),
            ).fetchall()

            cur_map = {r["ledger_id"]: (r["total"], r["cnt"]) for r in cur_rows}
            prev_map = {r["ledger_id"]: (r["total"], r["cnt"]) for r in prev_rows}

            by_ledger = []
            for b in books:
                c_tot, c_cnt = cur_map.get(b["id"], (0, 0))
                p_tot, p_cnt = prev_map.get(b["id"], (0, 0))
                diff_b = c_tot - p_tot
                pct_b = round(diff_b * 100 / p_tot, 1) if p_tot else None
                by_ledger.append(
                    {
                        "ledger_name": _clean(b["name"]),
                        "currency": b["currency_code"],
                        "current_total_minor": c_tot,
                        "current_count": c_cnt,
                        "previous_total_minor": p_tot,
                        "previous_count": p_cnt,
                        "diff_minor": diff_b,
                        "pct_change": pct_b,
                    }
                )

            cur_count = sum(item["current_count"] for item in by_ledger)
            prev_count = sum(item["previous_count"] for item in by_ledger)

            if multi_currency:
                cur_total = prev_total = diff_minor = pct_change = direction = None
            else:
                cur_total = sum(item["current_total_minor"] for item in by_ledger)
                prev_total = sum(item["previous_total_minor"] for item in by_ledger)
                diff_minor = cur_total - prev_total
                pct_change = round(diff_minor * 100 / prev_total, 1) if prev_total else None
                direction = "up" if diff_minor > 0 else "down" if diff_minor < 0 else "same"

            ledger_label = (
                _clean(books[0]["name"]) if len(books) == 1 else "Semua Buku Dipantau"
            )
            return {
                "ledger_name": ledger_label,
                "currency": single_currency,
                "multi_currency": multi_currency,
                "current": {
                    "from": cur_start,
                    "to": cur_end,
                    "total_minor": cur_total,
                    "count": cur_count,
                },
                "previous": {
                    "from": prev_start,
                    "to": prev_end,
                    "total_minor": prev_total,
                    "count": prev_count,
                },
                "diff_minor": diff_minor,
                "pct_change": pct_change,
                "direction": direction,
                "by_ledger": by_ledger,
            }
        finally:
            connection.close()

    def search_items(
        self,
        ledger: str = "all",
        keyword: str = "",
        period: str = "all_time",
        start: str | None = None,
        end: str | None = None,
    ):
        clean_kw = (keyword or "").strip()
        if not clean_kw:
            raise ProblemError(422, "KEYWORD_REQUIRED", "Keyword is required")
        if len(clean_kw) > 40:
            raise ProblemError(422, "KEYWORD_TOO_LONG", "Keyword is limited to 40 characters")
        connection = connect(self.database_path)
        try:
            books = self._resolve_ledgers(connection, ledger)
            start_s, end_s = period_dates(period, start, end)
            book_ids = [b["id"] for b in books]
            books_by_id = {b["id"]: b for b in books}
            placeholders = _in_clause(book_ids)
            currencies = {b["currency_code"] for b in books}
            single_currency = next(iter(currencies)) if len(currencies) == 1 else None
            multi_currency = single_currency is None
            query = f"%{normalize_text(clean_kw)}%"

            agg = connection.execute(
                f"SELECT COUNT(DISTINCT r.id) AS receipt_count, "
                "COUNT(*) AS line_count, "
                "COALESCE(SUM(li.qty_milli), 0) AS total_qty_milli, "
                "COALESCE(SUM(COALESCE(li.amount_ledger_minor, li.amount_minor, 0)), 0) AS total_amount_minor, "
                "MIN(COALESCE(li.amount_ledger_minor, li.amount_minor, 0)) AS min_amount_minor, "
                "MAX(COALESCE(li.amount_ledger_minor, li.amount_minor, 0)) AS max_amount_minor, "
                "MIN(r.purchased_on) AS first_purchased_on, "
                "MAX(r.purchased_on) AS last_purchased_on "
                "FROM line_items li JOIN receipts r ON r.id = li.receipt_id "
                f"WHERE r.ledger_id IN ({placeholders}) AND r.status = 'confirmed' "
                "AND r.deleted_at IS NULL AND r.purchased_on BETWEEN ? AND ? AND li.name_norm LIKE ?",
                (*book_ids, start_s, end_s, query),
            ).fetchone()

            per_ledger_rows = connection.execute(
                f"SELECT r.ledger_id, "
                "COUNT(DISTINCT r.id) AS receipt_count, "
                "COUNT(*) AS line_count, "
                "COALESCE(SUM(li.qty_milli), 0) AS total_qty_milli, "
                "COALESCE(SUM(COALESCE(li.amount_ledger_minor, li.amount_minor, 0)), 0) AS total_amount_minor "
                "FROM line_items li JOIN receipts r ON r.id = li.receipt_id "
                f"WHERE r.ledger_id IN ({placeholders}) AND r.status = 'confirmed' "
                "AND r.deleted_at IS NULL AND r.purchased_on BETWEEN ? AND ? AND li.name_norm LIKE ? "
                "GROUP BY r.ledger_id",
                (*book_ids, start_s, end_s, query),
            ).fetchall()
            per_ledger_map = {r["ledger_id"]: r for r in per_ledger_rows}
            by_ledger = []
            for b in books:
                row = per_ledger_map.get(b["id"])
                by_ledger.append(
                    {
                        "ledger_name": _clean(b["name"]),
                        "currency": b["currency_code"],
                        "receipt_count": int(row["receipt_count"]) if row else 0,
                        "line_count": int(row["line_count"]) if row else 0,
                        "total_qty": _format_qty(row["total_qty_milli"]) if row else 0,
                        "total_amount_minor": int(row["total_amount_minor"]) if row else 0,
                    }
                )

            sample_rows = connection.execute(
                f"SELECT r.ledger_id, r.purchased_on, r.merchant, li.name, li.qty_milli, "
                "COALESCE(li.amount_ledger_minor, li.amount_minor, 0) AS amount_minor "
                "FROM line_items li JOIN receipts r ON r.id = li.receipt_id "
                f"WHERE r.ledger_id IN ({placeholders}) AND r.status = 'confirmed' "
                "AND r.deleted_at IS NULL AND r.purchased_on BETWEEN ? AND ? AND li.name_norm LIKE ? "
                "ORDER BY r.purchased_on DESC, r.created_at DESC LIMIT 20",
                (*book_ids, start_s, end_s, query),
            ).fetchall()

            line_count = int(agg["line_count"] or 0)
            receipt_count = int(agg["receipt_count"] or 0)
            ledger_label = (
                _clean(books[0]["name"]) if len(books) == 1 else "Semua Buku Dipantau"
            )
            return {
                "ledger_name": ledger_label,
                "currency": single_currency,
                "multi_currency": multi_currency,
                "keyword": _clean(clean_kw),
                "period_resolved": _resolve_period_display(
                    period,
                    start_s,
                    end_s,
                    [agg["first_purchased_on"], agg["last_purchased_on"]],
                ),
                "count": line_count,
                "line_count": line_count,
                "receipt_count": receipt_count,
                "total_qty": _format_qty(agg["total_qty_milli"]),
                "total_amount_minor": None if multi_currency else int(agg["total_amount_minor"] or 0),
                "min_amount_minor": None
                if (multi_currency or line_count == 0)
                else int(agg["min_amount_minor"] or 0),
                "max_amount_minor": None
                if (multi_currency or line_count == 0)
                else int(agg["max_amount_minor"] or 0),
                "first_purchased_on": agg["first_purchased_on"],
                "last_purchased_on": agg["last_purchased_on"],
                "truncated": line_count > 20,
                "by_ledger": by_ledger,
                "items": [
                    {
                        "date": row["purchased_on"],
                        "name": _clean(row["name"]),
                        "merchant": _clean(row["merchant"] or "-"),
                        "qty": _format_qty(row["qty_milli"]),
                        "amount_minor": int(row["amount_minor"] or 0),
                        "ledger_name": _clean(books_by_id[row["ledger_id"]]["name"]),
                        "currency": books_by_id[row["ledger_id"]]["currency_code"],
                    }
                    for row in sample_rows
                ],
            }
        finally:
            connection.close()

    def recent_receipts(
        self,
        ledger: str = "all",
        period: str = "last_30_days",
        merchant: str | None = None,
        sort_by: str = "date_desc",
        limit: int = 10,
        start: str | None = None,
        end: str | None = None,
    ):
        safe_limit = max(1, min(int(limit or 10), 20))
        connection = connect(self.database_path)
        try:
            books = self._resolve_ledgers(connection, ledger)
            start_s, end_s = period_dates(period, start, end)
            book_ids = [b["id"] for b in books]
            books_by_id = {b["id"]: b for b in books}
            placeholders = _in_clause(book_ids)
            currencies = {b["currency_code"] for b in books}
            single_currency = next(iter(currencies)) if len(currencies) == 1 else None
            multi_currency = single_currency is None

            where = (
                f"r.ledger_id IN ({placeholders}) AND r.status = 'confirmed' "
                "AND r.deleted_at IS NULL AND r.purchased_on BETWEEN ? AND ?"
            )
            params: list = [*book_ids, start_s, end_s]
            clean_merchant = (merchant or "").strip()
            if clean_merchant:
                where += " AND r.merchant_norm LIKE ?"
                params.append(f"%{normalize_text(clean_merchant[:40])}%")

            agg = connection.execute(
                f"SELECT COUNT(*) AS cnt, COALESCE(SUM(r.total_ledger_minor), 0) AS total, "
                "MIN(r.purchased_on) AS first_date, MAX(r.purchased_on) AS last_date "
                f"FROM receipts r WHERE {where}",
                tuple(params),
            ).fetchone()

            order_sql = (
                "r.total_ledger_minor DESC, r.purchased_on DESC"
                if sort_by == "amount_desc"
                else "r.purchased_on DESC, r.created_at DESC"
            )
            rows = connection.execute(
                "SELECT r.id, r.ledger_id, r.purchased_on, r.merchant, r.total_ledger_minor, "
                "(SELECT COUNT(*) FROM line_items li WHERE li.receipt_id = r.id) AS item_count "
                f"FROM receipts r WHERE {where} ORDER BY {order_sql} LIMIT ?",
                (*params, safe_limit),
            ).fetchall()

            total_matching = int(agg["cnt"] or 0)
            ledger_label = (
                _clean(books[0]["name"]) if len(books) == 1 else "Semua Buku Dipantau"
            )
            return {
                "ledger_name": ledger_label,
                "currency": single_currency,
                "multi_currency": multi_currency,
                "merchant_filter": _clean(clean_merchant) if clean_merchant else None,
                "period_resolved": _resolve_period_display(
                    period, start_s, end_s, [agg["first_date"], agg["last_date"]]
                ),
                "total_matching_count": total_matching,
                "total_amount_minor": None if multi_currency else int(agg["total"] or 0),
                "truncated": total_matching > safe_limit,
                "receipts": [
                    {
                        "date": row["purchased_on"],
                        "merchant": _clean(row["merchant"] or "Tanpa merchant"),
                        "total_minor": int(row["total_ledger_minor"] or 0),
                        "item_count": int(row["item_count"] or 0),
                        "ledger_name": _clean(books_by_id[row["ledger_id"]]["name"]),
                        "currency": books_by_id[row["ledger_id"]]["currency_code"],
                    }
                    for row in rows
                ],
            }
        finally:
            connection.close()

    def _single_budget_status(self, connection, book):
        current_month = date.today().strftime("%Y-%m")
        budget = connection.execute(
            "SELECT period, limit_minor, start_date, end_date FROM budgets "
            "WHERE ledger_id = ? AND period IN (?, 'CUSTOM', 'ALL') "
            "ORDER BY CASE WHEN period = ? THEN 0 WHEN period = 'CUSTOM' THEN 1 ELSE 2 END, updated_at DESC LIMIT 1",
            (book["id"], current_month, current_month),
        ).fetchone()
        if not budget:
            return {
                "ledger_name": _clean(book["name"]),
                "currency": book["currency_code"],
                "period": None,
                "start_date": None,
                "end_date": None,
                "limit_minor": None,
                "spent_minor": 0,
                "remaining_minor": None,
                "ratio_bp": None,
                "ratio_pct": None,
                "level": "none",
            }
        if budget["start_date"] and budget["end_date"]:
            start, end = budget["start_date"], budget["end_date"]
        elif budget["period"] not in ("CUSTOM", "ALL"):
            start, end = period_dates("this_month")
        else:
            start, end = ALL_TIME_START, ALL_TIME_END

        spent = connection.execute(
            "SELECT COALESCE(SUM(total_ledger_minor), 0) FROM receipts "
            "WHERE ledger_id = ? AND status = 'confirmed' AND deleted_at IS NULL AND purchased_on BETWEEN ? AND ?",
            (book["id"], start, end),
        ).fetchone()[0]
        limit = budget["limit_minor"]
        ratio = round(spent * 10000 / limit) if limit else None
        ratio_pct = round(spent * 100 / limit, 1) if limit else None
        level = (
            "over"
            if ratio is not None and ratio >= 10000
            else "warning"
            if ratio is not None and ratio >= 8000
            else "normal"
        )
        return {
            "ledger_name": _clean(book["name"]),
            "currency": book["currency_code"],
            "period": budget["period"],
            "start_date": None if start == ALL_TIME_START else start,
            "end_date": None if end == ALL_TIME_END else end,
            "limit_minor": limit,
            "spent_minor": spent,
            "remaining_minor": max(0, limit - spent) if limit is not None else None,
            "ratio_bp": ratio,
            "ratio_pct": ratio_pct,
            "level": level,
        }

    def budget_status(self, ledger: str = "all"):
        connection = connect(self.database_path)
        try:
            if not ledger or ledger == "all":
                books = self._resolve_ledgers(connection, "all")
                return {
                    "ledger_name": "Semua Buku Dipantau",
                    "budgets": [self._single_budget_status(connection, b) for b in books],
                }
            book = self._ledger(connection, ledger)
            return self._single_budget_status(connection, book)
        finally:
            connection.close()

    def ledger_members(
        self,
        ledger: str = "all",
        period: str = "all_time",
        start: str | None = None,
        end: str | None = None,
    ):
        connection = connect(self.database_path)
        try:
            books = self._resolve_ledgers(connection, ledger)
            if (not ledger or ledger == "all") and any(b["type"] == "tracker" for b in books):
                books = [b for b in books if b["type"] == "tracker"]

            start_s, end_s = period_dates(period, start, end)
            ledgers_out = []
            for book in books:
                rows = connection.execute(
                    "SELECT u.id, u.username, u.display_name, m.role, "
                    "COUNT(r.id) AS receipt_count, "
                    "COALESCE(SUM(r.total_ledger_minor), 0) AS total_spent_minor "
                    "FROM ledger_members m "
                    "JOIN users u ON u.id = m.user_id "
                    "LEFT JOIN receipts r ON r.ledger_id = m.ledger_id "
                    "AND r.created_by = m.user_id "
                    "AND r.status = 'confirmed' AND r.deleted_at IS NULL "
                    "AND r.purchased_on BETWEEN ? AND ? "
                    "WHERE m.ledger_id = ? "
                    "GROUP BY u.id, u.username, u.display_name, m.role "
                    "ORDER BY CASE WHEN m.role = 'owner' THEN 0 ELSE 1 END, total_spent_minor DESC",
                    (start_s, end_s, book["id"]),
                ).fetchall()
                ledgers_out.append(
                    {
                        "ledger_name": _clean(book["name"]),
                        "type": book["type"],
                        "currency": book["currency_code"],
                        "member_count": len(rows),
                        "members": [
                            {
                                "name": _clean(row["display_name"] or row["username"]),
                                "role": row["role"],
                                "receipt_count": int(row["receipt_count"] or 0),
                                "total_spent_minor": int(row["total_spent_minor"] or 0),
                            }
                            for row in rows
                        ],
                    }
                )
            return {
                "period_resolved": (
                    {"from": start_s, "to": end_s}
                    if period != "all_time"
                    else {"from": None, "to": None}
                ),
                "ledgers": ledgers_out,
            }
        finally:
            connection.close()
