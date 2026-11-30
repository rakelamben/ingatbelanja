from __future__ import annotations

import json
import logging
from pathlib import Path

from .db import connect, tx
from .ocr import FakeOcrEngine, OcrEngine, grouped_rows
from .receipt_llm import ReceiptStructurer, ReceiptStructuringError
from .receipt_parser import parse_rule_candidate
from .utils import new_id, utc_now

LOGGER = logging.getLogger(__name__)


def process_photo_receipt(
    database_path,
    storage_dir,
    receipt_id: str,
    engine: OcrEngine | None = None,
    min_mean_conf: float = 0.80,
    structurer: ReceiptStructurer | None = None,
    refine_mode: str = "always",
) -> dict:
    """Run the deterministic S2-S4 pipeline for one queued photo receipt.

    The worker can call this function later; it deliberately has no HTTP or Flask dependency.
    """
    connection = connect(database_path)
    try:
        receipt = connection.execute(
            "SELECT * FROM receipts WHERE id = ? AND source = 'photo'", (receipt_id,)
        ).fetchone()
        image = connection.execute(
            "SELECT processed_path FROM receipt_images WHERE receipt_id = ?", (receipt_id,)
        ).fetchone()
        if not receipt or not image:
            raise ValueError("photo receipt not found")
        if receipt["deleted_at"] is not None:
            now = utc_now()
            with tx(connection, write=True):
                connection.execute(
                    "UPDATE jobs SET status = 'dead', last_error = 'cancelled by user', updated_at = ? "
                    "WHERE receipt_id = ? AND status IN ('queued', 'running')",
                    (now, receipt_id),
                )
            return {
                "receipt_id": receipt_id,
                "status": "cancelled",
                "issues": [],
                "candidate": None,
            }
        path = Path(storage_dir) / image["processed_path"]
        ocr = engine or FakeOcrEngine()
        lines = ocr.read(path)
        rows = grouped_rows(lines)
        rule_candidate = parse_rule_candidate(rows, receipt["currency_code"])
        candidate = rule_candidate
        llm_output: dict | None = None
        token_count: int | None = None
        error_code: str | None = None
        source = "rule"
        fallback_reason: str | None = None

        mode = (refine_mode or "always").strip().lower()
        should_refine = (
            structurer is not None
            and bool(rows)
            and (mode == "always" or (mode == "fallback" and bool(rule_candidate["issues"])))
        )
        if should_refine:
            try:
                structured = structurer.refine(rows, receipt["currency_code"])
                llm_output = structured.candidate
                token_count = structured.token_count
                candidate = llm_output
                source = "llm"
            except ReceiptStructuringError as err:
                error_code = err.code
                fallback_reason = str(err)
                LOGGER.warning(
                    "LLM receipt structuring failed (%s), falling back to rule parser: %s",
                    err.code,
                    err,
                )
            except Exception as err:  # Fallback safely on any unexpected structuring error
                error_code = "LLM_UNEXPECTED_ERROR"
                fallback_reason = str(err)
                LOGGER.warning(
                    "Unexpected LLM structuring error, falling back to rule parser: %s", err
                )

        mean_conf = sum(line.score for line in lines) / len(lines) if lines else 0.0
        existing_issues = json.loads(receipt["issues"] or "[]")
        issues = list(
            dict.fromkeys(
                [issue for issue in existing_issues if issue == "HANDWRITTEN"]
                + candidate["issues"]
            )
        )
        if mean_conf < min_mean_conf:
            issues.append("LOW_OCR_CONF")
        status = (
            "ready" if candidate["total_minor"] is not None and not issues else "needs_attention"
        )
        now = utc_now()
        with tx(connection, write=True):
            current = connection.execute(
                "SELECT deleted_at FROM receipts WHERE id = ?", (receipt_id,)
            ).fetchone()
            if not current or current["deleted_at"] is not None:
                connection.execute(
                    "UPDATE jobs SET status = 'dead', last_error = 'cancelled by user', updated_at = ? "
                    "WHERE receipt_id = ? AND status IN ('queued', 'running')",
                    (now, receipt_id),
                )
                return {
                    "receipt_id": receipt_id,
                    "status": "cancelled",
                    "issues": [],
                    "candidate": None,
                }
            next_attempt = connection.execute(
                "SELECT COALESCE(MAX(attempt), 0) + 1 FROM extraction_runs WHERE receipt_id = ?",
                (receipt_id,),
            ).fetchone()[0]
            merchant = candidate.get("merchant")
            validation_payload: dict[str, object] = {"source": source, "issues": issues}
            if fallback_reason:
                validation_payload["fallback_reason"] = fallback_reason
            connection.execute(
                "INSERT INTO extraction_runs(id, receipt_id, attempt, pipeline_version, ocr_engine, stage_ms, "
                "mean_ocr_conf, ocr_lines, rule_candidate, llm_output, validation_result, token_count, error_code, created_at) "
                "VALUES (?, ?, ?, 'phase9', ?, '{}', ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    new_id(),
                    receipt_id,
                    next_attempt,
                    type(ocr).__name__,
                    mean_conf,
                    json.dumps([line.__dict__ for line in lines]),
                    json.dumps(rule_candidate),
                    json.dumps(llm_output) if llm_output is not None else None,
                    json.dumps(validation_payload),
                    token_count,
                    error_code,
                    now,
                ),
            )
            connection.execute(
                "UPDATE receipts SET status = ?, merchant = COALESCE(merchant, ?), "
                "merchant_norm = COALESCE(merchant_norm, ?), "
                "purchased_on = COALESCE(purchased_on, ?), "
                "total_minor = COALESCE(total_minor, ?), issues = ?, updated_at = ? WHERE id = ?",
                (
                    status,
                    merchant,
                    merchant.casefold() if merchant else None,
                    candidate.get("purchased_on"),
                    candidate.get("total_minor"),
                    json.dumps(issues),
                    now,
                    receipt_id,
                ),
            )
            connection.execute(
                "UPDATE jobs SET status = 'succeeded', updated_at = ? WHERE receipt_id = ? AND status IN ('queued', 'running')",
                (now, receipt_id),
            )
        return {
            "receipt_id": receipt_id,
            "status": status,
            "issues": issues,
            "candidate": candidate,
        }
    finally:
        connection.close()
