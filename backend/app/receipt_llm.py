from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import date
from typing import Protocol

import httpx
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .money import AmountParseError, parse_amount
from .receipt_parser import MONEY_RE

ZERO_DECIMAL_CURRENCIES = {"IDR", "JPY", "KRW"}


class ReceiptStructuringError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class LlmReceiptItem(BaseModel):
    model_config = ConfigDict(extra="ignore")

    name: str = Field(min_length=1, max_length=160)
    qty_milli: int = Field(default=1000, gt=0, le=9_223_372_036_854_775_807)
    unit_price_minor: int | None = Field(default=None, ge=0, le=9_223_372_036_854_775_807)
    amount_minor: int = Field(ge=0, le=9_223_372_036_854_775_807)
    row_ids: list[str] = Field(default_factory=list)


class LlmReceiptOutput(BaseModel):
    model_config = ConfigDict(extra="ignore")

    merchant: str | None = Field(default=None, max_length=160)
    merchant_row_ids: list[str] = Field(default_factory=list)
    purchased_on: str | None = None
    date_row_ids: list[str] = Field(default_factory=list)
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    total_minor: int | None = Field(default=None, ge=0, le=9_223_372_036_854_775_807)
    total_row_ids: list[str] = Field(default_factory=list)
    tax_minor: int = Field(default=0, ge=0)
    service_minor: int = Field(default=0, ge=0)
    discount_minor: int = Field(default=0, ge=0)
    items: list[LlmReceiptItem] = Field(default_factory=list)


@dataclass(frozen=True)
class StructurerResult:
    candidate: dict
    token_count: int | None
    model: str


class ReceiptStructurer(Protocol):
    def refine(self, rows: list[dict], default_currency: str = "IDR") -> StructurerResult: ...


def _collect_ocr_amounts(rows: list[dict], minor_unit: int) -> set[int]:
    amounts: set[int] = {0}
    for row in rows:
        text = str(row.get("text", ""))
        for match in MONEY_RE.finditer(text):
            raw = match.group(0)
            try:
                amounts.add(abs(parse_amount(raw, minor_unit)))
            except AmountParseError:
                pass
            digits = re.sub(r"\D", "", raw)
            if digits and len(digits) <= 12:
                amounts.add(int(digits))
    return amounts


def _resolve_rows(
    row_ids: list[str], rows_by_id: dict[str, dict]
) -> tuple[list[str], float | None]:
    line_ids: list[str] = []
    confs: list[float] = []
    for rid in row_ids:
        row = rows_by_id.get(str(rid))
        if not row:
            continue
        for lid in row.get("line_ids", [row.get("id")]):
            if lid is not None and str(lid) not in line_ids:
                line_ids.append(str(lid))
        if row.get("confidence") is not None:
            confs.append(float(row["confidence"]))
    avg_conf = sum(confs) / len(confs) if confs else None
    return line_ids, avg_conf


def _validate_iso_date(value: str | None) -> str | None:
    if not value:
        return None
    try:
        parsed = date.fromisoformat(value.strip())
    except ValueError:
        return None
    if parsed.year < 2000 or parsed.year > date.today().year + 1:
        return None
    return parsed.isoformat()


def _is_amount_grounded(
    amount_minor: int,
    ocr_amounts: set[int],
    *,
    qty_milli: int = 1000,
    unit_price_minor: int | None = None,
) -> bool:
    if amount_minor in ocr_amounts:
        return True
    if unit_price_minor is not None and unit_price_minor in ocr_amounts:
        expected = round((qty_milli / 1000.0) * unit_price_minor)
        tolerance = max(1, round(amount_minor * 0.01))
        if abs(expected - amount_minor) <= tolerance:
            return True
    return False


def build_validated_llm_candidate(
    raw_payload: dict, rows: list[dict], default_currency: str = "IDR"
) -> dict:
    try:
        parsed = LlmReceiptOutput.model_validate(raw_payload)
    except ValidationError as error:
        raise ReceiptStructuringError("LLM_SCHEMA_INVALID", f"Invalid JSON schema: {error}") from error

    currency = (parsed.currency or default_currency or "IDR").upper()
    minor_unit = 0 if currency in ZERO_DECIMAL_CURRENCIES else 2
    ocr_amounts = _collect_ocr_amounts(rows, minor_unit)
    rows_by_id = {str(row.get("id")): row for row in rows if row.get("id") is not None}

    items: list[dict] = []
    for item in parsed.items:
        clean_name = item.name.strip()
        if not clean_name:
            continue
        if not _is_amount_grounded(
            item.amount_minor,
            ocr_amounts,
            qty_milli=item.qty_milli,
            unit_price_minor=item.unit_price_minor,
        ):
            raise ReceiptStructuringError(
                "LLM_UNGROUNDED_AMOUNT",
                f"Item amount {item.amount_minor} for '{clean_name}' is not grounded in OCR rows",
            )
        unit_minor = item.unit_price_minor
        if unit_minor is not None and unit_minor not in ocr_amounts:
            unit_minor = None
        line_ids, conf = _resolve_rows(item.row_ids, rows_by_id)
        items.append(
            {
                "name": clean_name,
                "qty_milli": item.qty_milli,
                "unit_price_minor": unit_minor,
                "amount_minor": item.amount_minor,
                "line_ids": line_ids,
                "confidence": conf,
            }
        )

    total_minor = parsed.total_minor
    if total_minor is not None:
        items_sum = sum(i["amount_minor"] for i in items)
        adjusted_sum = items_sum + parsed.tax_minor + parsed.service_minor - parsed.discount_minor
        tol = max(100, round(total_minor * 0.005))
        total_grounded = (
            total_minor in ocr_amounts
            or (bool(items) and (abs(items_sum - total_minor) <= tol or abs(adjusted_sum - total_minor) <= tol))
        )
        if not total_grounded:
            raise ReceiptStructuringError(
                "LLM_UNGROUNDED_TOTAL",
                f"Total amount {total_minor} is not grounded in OCR rows",
            )

    merchant = parsed.merchant.strip() if parsed.merchant and parsed.merchant.strip() else None
    purchased_on = _validate_iso_date(parsed.purchased_on)
    merchant_line_ids, merchant_conf = _resolve_rows(parsed.merchant_row_ids, rows_by_id)
    date_line_ids, date_conf = _resolve_rows(parsed.date_row_ids, rows_by_id)
    total_line_ids, total_conf = _resolve_rows(parsed.total_row_ids, rows_by_id)

    issues: list[str] = []
    if merchant is None:
        issues.append("MERCHANT_MISSING")
    if purchased_on is None:
        issues.append("DATE_MISSING")
    if total_minor is None:
        issues.append("EXTRACTION_FAILED")
    if not items:
        issues.append("ITEMS_NOT_DETECTED")
    if total_minor is not None and items:
        items_sum = sum(i["amount_minor"] for i in items)
        adjusted_sum = items_sum + parsed.tax_minor + parsed.service_minor - parsed.discount_minor
        tolerance = max(100, round(total_minor * 0.005))
        if abs(items_sum - total_minor) > tolerance and abs(adjusted_sum - total_minor) > tolerance:
            issues.append("TOTAL_MISMATCH")

    return {
        "merchant": merchant,
        "merchant_line_ids": merchant_line_ids,
        "merchant_confidence": merchant_conf,
        "purchased_on": purchased_on,
        "date_line_ids": date_line_ids,
        "date_confidence": date_conf,
        "currency": currency,
        "total_minor": total_minor,
        "total_line_ids": total_line_ids,
        "total_confidence": total_conf,
        "items": items,
        "issues": issues,
    }


def _extract_json_object(text: str) -> dict:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned, flags=re.I)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        obj = json.loads(cleaned)
    except json.JSONDecodeError as error:
        raise ReceiptStructuringError("LLM_INVALID_JSON", f"Malformed JSON: {error}") from error
    if not isinstance(obj, dict):
        raise ReceiptStructuringError("LLM_INVALID_JSON", "Root JSON value must be an object")
    return obj


class GroqReceiptStructurer:
    def __init__(self, settings):
        self.settings = settings

    @property
    def model(self) -> str:
        return self.settings.groq_ocr_model or self.settings.groq_model

    def refine(self, rows: list[dict], default_currency: str = "IDR") -> StructurerResult:
        if not self.settings.groq_api_key:
            raise ReceiptStructuringError("LLM_UNAVAILABLE", "Groq API key is missing")
        if not rows:
            raise ReceiptStructuringError("OCR_EMPTY", "No OCR rows to structure")

        compact_rows = [
            {"id": str(row.get("id", f"r{idx + 1}")), "text": str(row.get("text", "")).strip()}
            for idx, row in enumerate(rows)
            if str(row.get("text", "")).strip()
        ]
        if not compact_rows:
            raise ReceiptStructuringError("OCR_EMPTY", "No non-empty OCR rows")

        today_str = date.today().isoformat()
        system_prompt = (
            "Kamu adalah parser struk belanja yang presisi. "
            "Tugasmu memetakan daftar baris OCR struk menjadi JSON terstruktur secara akurat.\n"
            "Aturan WAJIB:\n"
            "1. Kembalikan HANYA 1 objek JSON valid tanpa penjelasan tambahan.\n"
            "2. Gunakan struktur persis ini:\n"
            '{"merchant": string|null, "merchant_row_ids": [string], '
            '"purchased_on": "YYYY-MM-DD"|null, "date_row_ids": [string], '
            '"currency": "IDR", "total_minor": integer|null, "total_row_ids": [string], '
            '"tax_minor": integer, "service_minor": integer, "discount_minor": integer, '
            '"items": [{"name": string, "qty_milli": integer, "unit_price_minor": integer|null, '
            '"amount_minor": integer, "row_ids": [string]}]}\n'
            "3. Merchant: utamakan nama brand toko sebenarnya jika terlihat di struk "
            "(contoh: 'Indomaret', 'Alfamart', 'Superindo') dibanding nama badan usaha waralaba ('CV ...'/'PT ...'). "
            "Perbaiki typo OCR ringan pada brand terkenal (mis. '[Indowaret)' -> 'Indomaret').\n"
            "4. Items: HANYA masukkan barang/jasa yang benar-benar dibeli. "
            "DILARANG keras memasukkan alamat (JL, KEC, KAB, RT/RW, kode pos), NPWP, nomor bon/kasir, "
            "subtotal, total belanja, pembayaran (TUNAI, SHOPEEPAY, QRIS, DEBIT, KEMBALI), "
            "PPN/DPP/HARGA JUAL, poin member, nomor telp/WA/SMS, atau teks promo footer "
            "(seperti 'GRATIS ONGKIR 1 JAM SAMPAI', 'BELANJA LEBIH MUDAH', 'KLIKINDOMARET').\n"
            "5. Kuantitas: qty_milli = kuantitas × 1000 (contoh: 1 -> 1000, 2 -> 2000, 1.5 -> 1500).\n"
            "6. Nominal: untuk IDR/JPY/KRW gunakan bilangan bulat penuh tanpa titik/koma "
            "(contoh: '16,000' -> 16000, '300' -> 300). Untuk mata uang 2 desimal (USD/SGD/EUR) gunakan sen. "
            "JANGAN pernah mengarang angka yang tidak ada di baris OCR.\n"
            "7. Tanggal: ubah ke format YYYY-MM-DD (format Indonesia umumnya DD-MM-YYYY atau DD.MM.YY; "
            "abaikan nomor versi seperti V.2020.9.3 atau 4.6.1).\n"
            "8. Isi row_ids sesuai ID baris ('r1', 'r2', ...) yang menjadi sumber field tersebut.\n"
        )
        user_payload = {
            "today": today_str,
            "default_currency": default_currency,
            "rows": compact_rows,
        }

        headers = {
            "Authorization": f"Bearer {self.settings.groq_api_key}",
            "Content-Type": "application/json",
        }
        body = {
            "model": self.model,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": json.dumps(user_payload, ensure_ascii=False)},
            ],
            "temperature": 0.0,
            "max_tokens": 1000,
            "response_format": {"type": "json_object"},
        }

        try:
            response = httpx.post(
                f"{self.settings.groq_base_url}/chat/completions",
                headers=headers,
                json=body,
                timeout=self.settings.llm_timeout_s,
            )
            response.raise_for_status()
            data = response.json()
            raw_content = str(data["choices"][0]["message"].get("content") or "")
            usage = data.get("usage") or {}
            token_count = (
                int(usage["total_tokens"])
                if isinstance(usage.get("total_tokens"), (int, float))
                else None
            )
        except (httpx.HTTPError, KeyError, IndexError, TypeError, ValueError) as error:
            raise ReceiptStructuringError(
                "LLM_REQUEST_FAILED", f"Groq structuring request failed: {error}"
            ) from error

        parsed_obj = _extract_json_object(raw_content)
        candidate = build_validated_llm_candidate(parsed_obj, rows, default_currency)
        return StructurerResult(candidate=candidate, token_count=token_count, model=self.model)


def build_receipt_structurer(settings) -> ReceiptStructurer | None:
    mode = (getattr(settings, "ocr_llm_refine", "always") or "off").strip().lower()
    if mode == "off":
        return None
    if getattr(settings, "llm_provider", "fake") != "groq":
        return None
    if not getattr(settings, "groq_api_key", None):
        return None
    return GroqReceiptStructurer(settings)
