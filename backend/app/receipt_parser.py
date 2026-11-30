from __future__ import annotations

import re
import unicodedata
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, InvalidOperation

from .money import AmountParseError, parse_amount

TOTAL_RE = re.compile(
    r"\b(grand\s+total|total\s+belanja|total\s+bayar|total|jumlah|tagihan|amount\s+due)\b",
    re.I,
)
TOTAL_COUNT_RE = re.compile(r"\btotal\s+(?:item|qty|pcs)\b", re.I)
NON_FINAL_TOTAL_RE = re.compile(
    r"\b(sub\s*-?\s*total|total\s+(?:item|qty|pcs|diskon|hemat|pajak))\b",
    re.I,
)
TAX_RE = re.compile(r"\b(pajak|ppn|pb1|tax)\b", re.I)
SERVICE_RE = re.compile(r"\b(service(?:\s+charge)?|biaya\s+layanan)\b", re.I)
DISCOUNT_RE = re.compile(r"\b(diskon|discount|potongan|hemat|voucher)\b", re.I)
PAYMENT_RE = re.compile(
    r"\b(tunai|cash|kembali(?:an)?|change|bayar|dibayar|debit|kredit|credit|"
    r"qris|ovo|gopay|dana|shopeepay|transfer|card|edc)\b",
    re.I,
)
EXCLUDED_ITEM_RE = re.compile(
    r"\b(sub\s*-?\s*total|tunai|cash|kembali(?:an)?|change|bayar|dibayar|debit|kredit|credit|"
    r"qris|ovo|gopay|dana|shopeepay|transfer|card|edc|telp|kasir|npwp|bon|"
    r"no\.?\s*(?:struk|nota|telp|hp|wa)|total\s+(?:item|qty|pcs)|"
    r"poin|point|member|pelanggan|kritik|saran|sms|call\s*center|hotline|"
    r"layanan\s*konsumen|terima\s*kasih|thank\s*you|selamat|bertambah|"
    r"jl\.?|jalan|kec\.?|kab\.?|rt\d+|rw\d+|desa|kel\.?|"
    r"gratis|ongkir|harga\s+jual|dpp|klikindomaret|belanja\s+lebih\s+mudah)\b",
    re.I,
)
PRICE_LIKE_RE = re.compile(
    r"(?:Rp\.?|IDR|USD|EUR|GBP|JPY|SGD|MYR|THB|AUD|CAD|CHF|CNY|KRW|[$€£¥฿₩])\s*\d|"
    r"\b\d{1,3}(?:[.,]\d{3})+\b|"
    r"\b\d+[.,]\d{2}\b",
    re.I,
)
MONEY_RE = re.compile(
    r"(?<![\w/])(?:(?:Rp\.?|IDR|USD|EUR|GBP|JPY|SGD|MYR|THB|AUD|CAD|CHF|CNY|KRW|[$€£¥฿₩])\s*)?"
    r"[+-]?\d[\d.,]*(?!\w)",
    re.I,
)
QTY_ONLY_PREFIX_RE = re.compile(
    r"^\s*(?P<qty>\d+(?:[.,]\d+)?)\s*[x×]\s*(?P<unit>\d[\d.,]*)\s*$",
    re.I,
)
COLUMNAR_QTY_UNIT_RE = re.compile(
    r"^(?P<name>.+?)\s+(?P<qty>\d+(?:[.,]\d+)?)\s+(?P<unit>\d[\d.,]*)\s*$"
)
THOUSANDS_ONLY_RE = re.compile(r"^\d{1,3}(?:[.,]\d{3})+$")
VERSION_TOKEN_RE = re.compile(r"\b(?:v|ver|version)\.?\s*\d+(?:\.\d+){1,3}\b", re.I)
ISO_DATE_RE = re.compile(r"\b(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})\b")
LOCAL_DATE_RE = re.compile(r"\b(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})\b")
MONTH_DATE_RE = re.compile(r"\b(\d{1,2})\s+([a-z]{3,9})\.?,?\s+(20\d{2})\b", re.I)
MONTHS = {
    "jan": 1,
    "januari": 1,
    "feb": 2,
    "februari": 2,
    "mar": 3,
    "maret": 3,
    "apr": 4,
    "april": 4,
    "mei": 5,
    "may": 5,
    "jun": 6,
    "juni": 6,
    "jul": 7,
    "juli": 7,
    "agu": 8,
    "agustus": 8,
    "aug": 8,
    "sep": 9,
    "september": 9,
    "okt": 10,
    "oktober": 10,
    "oct": 10,
    "nov": 11,
    "november": 11,
    "des": 12,
    "desember": 12,
    "dec": 12,
}


def _fold_ascii(text: str) -> str:
    return "".join(
        ch for ch in unicodedata.normalize("NFKD", text) if not unicodedata.combining(ch)
    )


def _letter_count(text: str) -> int:
    return len(re.findall(r"[^\W\d_]", text, re.UNICODE))


def _date_from_parts(year: int, month: int, day: int) -> str | None:
    try:
        return date(year, month, day).isoformat()
    except ValueError:
        return None


def _parse_date(text: str) -> str | None:
    cleaned = VERSION_TOKEN_RE.sub(" ", _fold_ascii(text))
    candidates: list[tuple[int, str]] = []

    for match in ISO_DATE_RE.finditer(cleaned):
        year, month, day = map(int, match.groups())
        parsed = _date_from_parts(year, month, day)
        if parsed:
            candidates.append((match.start(), parsed))

    for match in LOCAL_DATE_RE.finditer(cleaned):
        first, second, year = map(int, match.groups())
        if year < 100:
            year += 2000
        parsed = _date_from_parts(year, second, first) or _date_from_parts(year, first, second)
        if parsed:
            candidates.append((match.start(), parsed))

    for match in MONTH_DATE_RE.finditer(cleaned):
        day, month_name, year = match.groups()
        month = MONTHS.get(month_name.casefold()[:3], MONTHS.get(month_name.casefold()))
        if month:
            parsed = _date_from_parts(int(year), month, int(day))
            if parsed:
                candidates.append((match.start(), parsed))

    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    return candidates[0][1]


def _line_ids(row: dict) -> list[str]:
    return [str(value) for value in row.get("line_ids", [row.get("id")]) if value is not None]


def _confidence(row: dict) -> float | None:
    value = row.get("confidence")
    return float(value) if value is not None else None


def _looks_like_merchant(text: str) -> bool:
    folded = _fold_ascii(text)
    if _letter_count(text) < 2:
        return False
    if _parse_date(text) or PRICE_LIKE_RE.search(folded):
        return False
    if (
        TOTAL_RE.search(folded)
        or NON_FINAL_TOTAL_RE.search(folded)
        or EXCLUDED_ITEM_RE.search(folded)
    ):
        return False
    return True


def _parse_quantity_and_unit_price(
    prefix: str, currency: str, amount_minor: int | None = None
) -> tuple[str, int, int | None]:
    minor_unit = 0 if currency in {"IDR", "JPY", "KRW"} else 2

    # 1. Explicit "qty x unit_price" format (e.g. "BERAS 2 x 12.500")
    match = re.search(
        r"^(?P<name>.+?)\s+(?P<qty>\d+(?:[.,]\d+)?)\s*[x×]\s*(?P<unit>\d[\d.,]*)\s*$",
        prefix,
        re.I,
    )
    if match:
        try:
            quantity = Decimal(match.group("qty").replace(",", "."))
            qty_milli = int((quantity * 1000).quantize(Decimal("1"), rounding=ROUND_HALF_UP))
            unit_minor = parse_amount(match.group("unit"), minor_unit)
        except (InvalidOperation, AmountParseError):
            return prefix.strip(" -:"), 1000, None

        if qty_milli <= 0:
            return prefix.strip(" -:"), 1000, None
        return match.group("name").strip(" -:"), qty_milli, unit_minor

    # 2. Columnar space-separated format without "x" (e.g. Alfamart "ALFA K.HJ 250G 1 9,600")
    # Guarded by strict arithmetic check (qty * unit_minor == amount_minor) to avoid false splits.
    if amount_minor is not None and amount_minor > 0:
        col_match = COLUMNAR_QTY_UNIT_RE.match(prefix)
        if col_match:
            qty_raw = col_match.group("qty")
            unit_raw = col_match.group("unit")
            candidate_name = col_match.group("name").strip(" -:")
            if not THOUSANDS_ONLY_RE.match(qty_raw) and _letter_count(candidate_name) >= 2:
                try:
                    quantity = Decimal(qty_raw.replace(",", "."))
                    unit_minor = parse_amount(unit_raw, minor_unit)
                except (InvalidOperation, AmountParseError):
                    quantity = Decimal(0)
                    unit_minor = 0
                if Decimal(0) < quantity <= Decimal(999) and unit_minor > 0:
                    expected = int(
                        (quantity * Decimal(unit_minor)).quantize(
                            Decimal("1"), rounding=ROUND_HALF_UP
                        )
                    )
                    tolerance = max(1, round(amount_minor * 0.01))
                    if abs(expected - amount_minor) <= tolerance:
                        qty_milli = int(
                            (quantity * 1000).quantize(Decimal("1"), rounding=ROUND_HALF_UP)
                        )
                        if qty_milli > 0:
                            return candidate_name, qty_milli, unit_minor

    return prefix.strip(" -:"), 1000, None


def parse_rule_candidate(rows: list[dict], currency: str = "IDR") -> dict:
    merchant = None
    merchant_line_ids: list[str] = []
    merchant_confidence = None
    purchased_on = None
    date_line_ids: list[str] = []
    date_confidence = None
    total = None
    total_explicit = False
    total_line_ids: list[str] = []
    total_confidence = None
    tax_minor = 0
    service_minor = 0
    discount_minor = 0
    items = []
    pending_name_row: dict | None = None
    in_footer = False
    minor_unit = 0 if currency in {"IDR", "JPY", "KRW"} else 2

    for row in rows:
        text = str(row.get("text", "")).strip()
        if not text:
            continue
        folded = _fold_ascii(text)

        if purchased_on is None:
            parsed_date = _parse_date(text)
            if parsed_date:
                purchased_on = parsed_date
                date_line_ids = _line_ids(row)
                date_confidence = _confidence(row)
                pending_name_row = None
                continue

        if merchant is None and len(merchant_line_ids) == 0 and _looks_like_merchant(text):
            merchant = text
            merchant_line_ids = _line_ids(row)
            merchant_confidence = _confidence(row)
            continue

        matches = list(MONEY_RE.finditer(text))
        if not matches:
            if (
                not in_footer
                and _letter_count(text) >= 2
                and not EXCLUDED_ITEM_RE.search(folded)
                and not NON_FINAL_TOTAL_RE.search(folded)
                and not TOTAL_RE.search(folded)
            ):
                pending_name_row = row
            else:
                pending_name_row = None
            continue

        try:
            amount = parse_amount(matches[-1].group(0), minor_unit)
        except AmountParseError:
            amount = None

        if amount is None:
            pending_name_row = None
            continue

        if TOTAL_RE.search(folded) and not NON_FINAL_TOTAL_RE.search(folded):
            total = amount
            total_explicit = True
            total_line_ids = _line_ids(row)
            total_confidence = _confidence(row)
            in_footer = True
            pending_name_row = None
            continue

        if TOTAL_COUNT_RE.search(folded):
            last_token = matches[-1].group(0)
            if (
                not total_explicit
                and len(matches) >= 2
                and (PRICE_LIKE_RE.search(last_token) or amount >= 500)
            ):
                total = amount
                total_line_ids = _line_ids(row)
                total_confidence = _confidence(row)
                in_footer = True
            pending_name_row = None
            continue

        if TAX_RE.search(folded):
            tax_minor += amount
            pending_name_row = None
            continue

        if SERVICE_RE.search(folded):
            service_minor += amount
            pending_name_row = None
            continue

        if DISCOUNT_RE.search(folded):
            discount_minor += abs(amount)
            pending_name_row = None
            continue

        if PAYMENT_RE.search(folded):
            in_footer = True
            pending_name_row = None
            continue

        if NON_FINAL_TOTAL_RE.search(folded) or EXCLUDED_ITEM_RE.search(folded):
            pending_name_row = None
            continue

        if in_footer:
            pending_name_row = None
            continue

        prefix = text[: matches[-1].start()].strip()
        qty_only = QTY_ONLY_PREFIX_RE.match(prefix)
        if qty_only:
            if pending_name_row is None:
                continue
            combined_prefix = f"{str(pending_name_row.get('text', '')).strip()} {prefix}"
            name, qty_milli, unit_price_minor = _parse_quantity_and_unit_price(
                combined_prefix, currency, amount
            )
            item_line_ids = _line_ids(pending_name_row) + _line_ids(row)
            pending_conf = _confidence(pending_name_row)
            row_conf = _confidence(row)
            confs = [c for c in (pending_conf, row_conf) if c is not None]
            item_conf = sum(confs) / len(confs) if confs else None
            pending_name_row = None
        else:
            pending_name_row = None
            if not prefix or _letter_count(prefix) < 2:
                continue
            name, qty_milli, unit_price_minor = _parse_quantity_and_unit_price(
                prefix, currency, amount
            )
            item_line_ids = _line_ids(row)
            item_conf = _confidence(row)

        if name and _letter_count(name) >= 2:
            items.append(
                {
                    "name": name,
                    "qty_milli": qty_milli,
                    "unit_price_minor": unit_price_minor,
                    "amount_minor": amount,
                    "line_ids": item_line_ids,
                    "confidence": item_conf,
                }
            )

    issues = []
    if merchant is None:
        issues.append("MERCHANT_MISSING")
    if purchased_on is None:
        issues.append("DATE_MISSING")
    if total is None:
        issues.append("EXTRACTION_FAILED")
    if not items:
        issues.append("ITEMS_NOT_DETECTED")
    if total is not None and items:
        items_sum = sum(item["amount_minor"] for item in items)
        adjusted_sum = items_sum + tax_minor + service_minor - discount_minor
        tolerance = max(100, round(total * 0.005))
        if abs(items_sum - total) > tolerance and abs(adjusted_sum - total) > tolerance:
            issues.append("TOTAL_MISMATCH")

    return {
        "merchant": merchant,
        "merchant_line_ids": merchant_line_ids,
        "merchant_confidence": merchant_confidence,
        "purchased_on": purchased_on,
        "date_line_ids": date_line_ids,
        "date_confidence": date_confidence,
        "currency": currency,
        "total_minor": total,
        "total_line_ids": total_line_ids,
        "total_confidence": total_confidence,
        "items": items,
        "issues": issues,
    }
