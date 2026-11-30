from __future__ import annotations

import io
import json
import uuid

import httpx
import pytest
from app import create_app
from app.config import Settings
from app.db import connect, migrate
from app.extraction import process_photo_receipt
from app.ocr import OcrLine, grouped_rows
from app.receipt_llm import (
    GroqReceiptStructurer,
    ReceiptStructuringError,
    build_receipt_structurer,
    build_validated_llm_candidate,
)
from app.receipt_parser import parse_rule_candidate
from PIL import Image


def _make_line(line_id: str, text: str, y: int, score: float = 0.99) -> OcrLine:
    return OcrLine(
        line_id,
        text,
        [[0.0, float(y)], [300.0, float(y)], [300.0, float(y + 12)], [0.0, float(y + 12)]],
        score,
    )


INDOMARET_LINES = [
    _make_line("o1", "CV DAMAILESTARI JAIA", 0, 0.93),
    _make_line("o2", "JL TANTULAR PUREN NO106 CONDONGCATUR,KEC [Indowaret)", 20, 0.94),
    _make_line("o3", "NPWP:0211157318542000", 40, 0.98),
    _make_line("o4", "JL TANTULAR NO 106 DS PRINGWULUNG RT04RW03", 60, 0.97),
    _make_line("o5", "CONDONGCATUR KEC DEPOK KAB SLEHAN, 55283", 80, 0.99),
    _make_line("o6", "27.11.26-12:57/4.6.1/F79F-14315/ARNET/01", 100, 1.00),
    _make_line("o7", "INDOMIE GRG SPC 5S 1 16000 16,000", 120, 0.99),
    _make_line("o8", "INDOMI JB A.PG 127 G 1 4200 4,200", 140, 0.99),
    _make_line("o9", "HILO PRTEIN CHOCO190 1 16500 16,500", 160, 0.99),
    _make_line("o10", "IDM KTG PLSTK 1W SDG 1 300 300", 180, 0.98),
    _make_line("o11", "TOTAL BELANJA : 37,000", 200, 0.99),
    _make_line("o12", "TUNAI : 50,000", 220, 0.97),
    _make_line("o13", "KEMBALI: 13,000", 240, 1.00),
    _make_line("o14", "PPN : DPP= 30,556 PPN= 3,667", 260, 0.98),
    _make_line("o15", "HARGA JUAL : 33,333", 280, 0.99),
    _make_line("o16", "GRATIS ONGKIR 1 JAM SAMPAI", 300, 0.99),
]


def test_groq_structurer_uses_dedicated_ocr_model_and_maps_indomaret(monkeypatch):
    rows = grouped_rows(INDOMARET_LINES)
    captured: dict = {}

    class FakeResponse:
        def raise_for_status(self):
            return None

        def json(self):
            return {
                "usage": {"total_tokens": 412},
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                {
                                    "merchant": "Indomaret",
                                    "merchant_row_ids": ["r2"],
                                    "purchased_on": "2026-11-27",
                                    "date_row_ids": ["r6"],
                                    "currency": "IDR",
                                    "total_minor": 37000,
                                    "total_row_ids": ["r11"],
                                    "tax_minor": 3667,
                                    "service_minor": 0,
                                    "discount_minor": 0,
                                    "items": [
                                        {
                                            "name": "INDOMIE GRG SPC 5S",
                                            "qty_milli": 1000,
                                            "unit_price_minor": 16000,
                                            "amount_minor": 16000,
                                            "row_ids": ["r7"],
                                        },
                                        {
                                            "name": "INDOMI JB A.PG 127 G",
                                            "qty_milli": 1000,
                                            "unit_price_minor": 4200,
                                            "amount_minor": 4200,
                                            "row_ids": ["r8"],
                                        },
                                        {
                                            "name": "HILO PRTEIN CHOCO190",
                                            "qty_milli": 1000,
                                            "unit_price_minor": 16500,
                                            "amount_minor": 16500,
                                            "row_ids": ["r9"],
                                        },
                                        {
                                            "name": "IDM KTG PLSTK 1W SDG",
                                            "qty_milli": 1000,
                                            "unit_price_minor": 300,
                                            "amount_minor": 300,
                                            "row_ids": ["r10"],
                                        },
                                    ],
                                }
                            )
                        }
                    }
                ],
            }

    def fake_post(url, headers=None, json=None, timeout=None):
        captured["url"] = url
        captured["body"] = json
        return FakeResponse()

    monkeypatch.setattr(httpx, "post", fake_post)

    settings = Settings(
        llm_provider="groq",
        groq_api_key="test-key",
        groq_model="openai/gpt-oss-120b",
        groq_ocr_model="openai/gpt-oss-20b",
        ocr_llm_refine="always",
    )
    structurer = build_receipt_structurer(settings)
    assert isinstance(structurer, GroqReceiptStructurer)

    result = structurer.refine(rows, "IDR")

    assert captured["body"]["model"] == "openai/gpt-oss-20b"
    assert captured["body"]["temperature"] == 0.0
    assert captured["body"]["response_format"] == {"type": "json_object"}
    assert result.token_count == 412
    cand = result.candidate
    assert cand["merchant"] == "Indomaret"
    assert cand["merchant_line_ids"] == ["o2"]
    assert cand["purchased_on"] == "2026-11-27"
    assert cand["total_minor"] == 37000
    assert len(cand["items"]) == 4
    assert cand["issues"] == []


def test_validator_rejects_hallucinated_amount():
    rows = grouped_rows(INDOMARET_LINES)
    with pytest.raises(ReceiptStructuringError) as exc_info:
        build_validated_llm_candidate(
            {
                "merchant": "Indomaret",
                "merchant_row_ids": ["r2"],
                "purchased_on": "2026-11-27",
                "date_row_ids": ["r6"],
                "currency": "IDR",
                "total_minor": 999999,
                "total_row_ids": ["r11"],
                "items": [
                    {
                        "name": "Barang Palsu",
                        "qty_milli": 1000,
                        "unit_price_minor": 999999,
                        "amount_minor": 999999,
                        "row_ids": ["r7"],
                    }
                ],
            },
            rows,
            "IDR",
        )
    assert exc_info.value.code == "LLM_UNGROUNDED_AMOUNT"


def test_rule_fallback_excludes_indomaret_address_and_promo_lines():
    rows = grouped_rows(INDOMARET_LINES)
    candidate = parse_rule_candidate(rows, "IDR")
    assert candidate["purchased_on"] == "2026-11-27"
    assert candidate["total_minor"] == 37000
    assert len(candidate["items"]) == 4
    assert candidate["issues"] == []


def _make_jpeg_bytes() -> bytes:
    image = Image.new("RGB", (600, 900), color=(255, 255, 255))
    buf = io.BytesIO()
    image.save(buf, format="JPEG")
    return buf.getvalue()


def test_process_photo_receipt_uses_llm_and_falls_back_on_groq_error(tmp_path):
    settings = Settings(
        storage_dir=tmp_path / "storage",
        database_path=tmp_path / "storage" / "db.sqlite3",
        llm_provider="fake",
    )
    connection = connect(settings.database_path)
    migrate(connection)
    connection.close()
    app = create_app(settings)
    client = app.test_client()

    reg = client.post(
        "/api/v1/auth/register",
        json={"username": "ocruser", "password": "password-aman"},
    )
    csrf = reg.json["csrf_token"]
    personal_id = client.get("/api/v1/ledgers").json["ledgers"][0]["id"]

    class StaticOcr:
        def read(self, _path):
            return INDOMARET_LINES

    class GoodStructurer:
        def refine(self, rows, default_currency="IDR"):
            from app.receipt_llm import StructurerResult

            cand = build_validated_llm_candidate(
                {
                    "merchant": "Indomaret",
                    "merchant_row_ids": ["r2"],
                    "purchased_on": "2026-11-27",
                    "date_row_ids": ["r6"],
                    "currency": default_currency,
                    "total_minor": 37000,
                    "total_row_ids": ["r11"],
                    "items": [
                        {
                            "name": "INDOMIE GRG SPC 5S",
                            "qty_milli": 1000,
                            "unit_price_minor": 16000,
                            "amount_minor": 16000,
                            "row_ids": ["r7"],
                        },
                        {
                            "name": "INDOMI JB A.PG 127 G",
                            "qty_milli": 1000,
                            "unit_price_minor": 4200,
                            "amount_minor": 4200,
                            "row_ids": ["r8"],
                        },
                        {
                            "name": "HILO PRTEIN CHOCO190",
                            "qty_milli": 1000,
                            "unit_price_minor": 16500,
                            "amount_minor": 16500,
                            "row_ids": ["r9"],
                        },
                        {
                            "name": "IDM KTG PLSTK 1W SDG",
                            "qty_milli": 1000,
                            "unit_price_minor": 300,
                            "amount_minor": 300,
                            "row_ids": ["r10"],
                        },
                    ],
                },
                rows,
                default_currency,
            )
            return StructurerResult(candidate=cand, token_count=321, model="openai/gpt-oss-20b")

    class FailingStructurer:
        def refine(self, _rows, _default_currency="IDR"):
            raise ReceiptStructuringError("LLM_REQUEST_FAILED", "Groq busy 429")

    # 1. Happy path: LLM output stored & returned by API
    up1 = client.post(
        f"/api/v1/ledgers/{personal_id}/receipts/photo",
        data={"file": (io.BytesIO(_make_jpeg_bytes()), "receipt1.jpg")},
        content_type="multipart/form-data",
        headers={"Idempotency-Key": str(uuid.uuid4()), "X-CSRF-Token": csrf},
    )
    assert up1.status_code == 202
    rcpt1_id = up1.json["id"]

    res1 = process_photo_receipt(
        settings.database_path,
        settings.storage_dir,
        rcpt1_id,
        engine=StaticOcr(),
        structurer=GoodStructurer(),
        refine_mode="always",
    )
    assert res1["status"] == "ready"
    assert res1["candidate"]["merchant"] == "Indomaret"

    detail1 = client.get(f"/api/v1/receipts/{rcpt1_id}").json
    assert detail1["merchant_name"] == "Indomaret"
    assert detail1["extraction_candidate"]["merchant"] == "Indomaret"
    assert detail1["extraction_candidate"]["purchased_on"] == "2026-11-27"
    assert len(detail1["extraction_candidate"]["items"]) == 4

    # 2. Fallback path: Groq busy/error -> cleanly falls back to rule_candidate
    up2 = client.post(
        f"/api/v1/ledgers/{personal_id}/receipts/photo",
        data={"file": (io.BytesIO(_make_jpeg_bytes()), "receipt2.jpg")},
        content_type="multipart/form-data",
        headers={"Idempotency-Key": str(uuid.uuid4()), "X-CSRF-Token": csrf},
    )
    assert up2.status_code == 202
    rcpt2_id = up2.json["id"]

    res2 = process_photo_receipt(
        settings.database_path,
        settings.storage_dir,
        rcpt2_id,
        engine=StaticOcr(),
        structurer=FailingStructurer(),
        refine_mode="always",
    )
    assert res2["status"] == "ready"
    assert res2["candidate"]["total_minor"] == 37000
    assert len(res2["candidate"]["items"]) == 4

    conn = connect(settings.database_path)
    try:
        run2 = conn.execute(
            "SELECT llm_output, error_code, validation_result FROM extraction_runs WHERE receipt_id = ?",
            (rcpt2_id,),
        ).fetchone()
        assert run2["llm_output"] is None
        assert run2["error_code"] == "LLM_REQUEST_FAILED"
        assert json.loads(run2["validation_result"])["source"] == "rule"
    finally:
        conn.close()
