from app.ocr import OcrLine, grouped_rows
from app.receipt_parser import parse_rule_candidate


def line(identifier, text, y, score=0.95):
    return OcrLine(
        identifier,
        text,
        [[0, y], [200, y], [200, y + 10], [0, y + 10]],
        score,
    )


def test_parser_extracts_receipt_fields_and_explicit_item_quantity():
    rows = grouped_rows(
        [
            line("l1", "TOKO BERKAH", 0),
            line("l2", "Tanggal 25/11/2026", 20, 0.9),
            line("l3", "BERAS 2 x 12.500 25.000", 40, 0.88),
            line("l4", "GRAND TOTAL Rp 25.000", 60, 0.99),
        ]
    )

    candidate = parse_rule_candidate(rows, "IDR")

    assert candidate["merchant"] == "TOKO BERKAH"
    assert candidate["merchant_line_ids"] == ["l1"]
    assert candidate["purchased_on"] == "2026-11-25"
    assert candidate["date_line_ids"] == ["l2"]
    assert candidate["total_minor"] == 25000
    assert candidate["total_line_ids"] == ["l4"]
    assert candidate["items"] == [
        {
            "name": "BERAS",
            "qty_milli": 2000,
            "unit_price_minor": 12500,
            "amount_minor": 25000,
            "line_ids": ["l3"],
            "confidence": 0.88,
        }
    ]
    assert candidate["issues"] == []


def test_parser_flags_missing_fields_and_total_mismatch():
    rows = grouped_rows(
        [
            line("l1", "ROTI 10.000", 0),
            line("l2", "TOTAL 12.000", 20),
        ]
    )

    candidate = parse_rule_candidate(rows, "IDR")

    assert candidate["merchant"] is None
    assert candidate["purchased_on"] is None
    assert candidate["issues"] == [
        "MERCHANT_MISSING",
        "DATE_MISSING",
        "TOTAL_MISMATCH",
    ]


def test_parser_marks_missing_items_for_manual_entry():
    candidate = parse_rule_candidate([], "IDR")

    assert candidate["issues"] == [
        "MERCHANT_MISSING",
        "DATE_MISSING",
        "EXTRACTION_FAILED",
        "ITEMS_NOT_DETECTED",
    ]


def test_parser_handles_multiline_items_payment_lines_and_numbered_merchant():
    rows = grouped_rows(
        [
            line("l1", "INDOMARET 24", 0, 0.96),
            line("l2", "25.11.2026 14:30", 20, 0.92),
            line("l3", "INDOMIE GORENG", 40, 0.91),
            line("l4", "2 x 3.100  6.200", 60, 0.90),
            line("l5", "AIR MINERAL 600ML 4.000", 80, 0.93),
            line("l6", "TOTAL ITEM 2", 100, 0.95),
            line("l7", "SUB TOTAL 10.200", 120, 0.95),
            line("l8", "TOTAL BELANJA Rp 10.200", 140, 0.98),
            line("l9", "TUNAI 20.000", 160, 0.97),
            line("l10", "KEMBALIAN 9.800", 180, 0.97),
        ]
    )

    candidate = parse_rule_candidate(rows, "IDR")

    assert candidate["merchant"] == "INDOMARET 24"
    assert candidate["purchased_on"] == "2026-11-25"
    assert candidate["total_minor"] == 10200
    assert candidate["total_line_ids"] == ["l8"]
    assert len(candidate["items"]) == 2
    assert candidate["items"][0] == {
        "name": "INDOMIE GORENG",
        "qty_milli": 2000,
        "unit_price_minor": 3100,
        "amount_minor": 6200,
        "line_ids": ["l3", "l4"],
        "confidence": 0.905,
    }
    assert candidate["items"][1]["name"] == "AIR MINERAL 600ML"
    assert candidate["items"][1]["amount_minor"] == 4000
    assert candidate["issues"] == []


def test_parser_accounts_for_tax_and_service_without_false_total_mismatch():
    rows = grouped_rows(
        [
            line("l1", "KOPI KENANGAN", 0),
            line("l2", "2026-11-25", 20),
            line("l3", "ES KOPI SUSU 20.000", 40),
            line("l4", "SUBTOTAL 20.000", 60),
            line("l5", "PB1 10% 2.000", 80),
            line("l6", "SERVICE CHARGE 1.000", 100),
            line("l7", "GRAND TOTAL 23.000", 120),
        ]
    )

    candidate = parse_rule_candidate(rows, "IDR")

    assert candidate["total_minor"] == 23000
    assert len(candidate["items"]) == 1
    assert candidate["issues"] == []


def test_parser_handles_alfamart_columnar_items_footer_and_version_date():
    rows = grouped_rows(
        [
            line("o1", "ALFAMART PERMATA GARDENIA", 0, 0.99),
            line("o2", "081294660223", 20, 1.0),
            line("o3", "NPWP : -", 40, 0.93),
            line("o4", "Bon CE35-203-2011VM24 Kasir : HERTI HE", 60, 0.99),
            line("o5", "ALFA K.HJ 250G 1 9,600 9,600", 80, 0.99),
            line("o6", "INDOMIE KOYA75G 1 2,600 2,600", 100, 0.99),
            line("o7", "Total Item 2 12,200", 120, 1.0),
            line("o8", "SHOPEEPAY 12,200", 140, 1.0),
            line("o9", "Kémbalian 0", 160, 0.98),
            line("o10", "PPN ( 1,109)", 180, 0.94),
            line("o11", "Tgl. 20-11-2020 12:29:58 V.2020.9.3", 200, 0.99),
            line("o12", "Member : ROSALYA WIDIANAWATI", 220, 0.99),
            line("o13", "POIN MEMBER ANDA 15075", 240, 0.98),
            line("o14", "Selamat Poin Member Anda Bertambah 55", 260, 0.99),
            line("o15", "Kritik&Saran:1500959, SMS: 0817111234", 280, 0.99),
            line("o16", "I 505", 300, 0.65),
        ]
    )

    candidate = parse_rule_candidate(rows, "IDR")

    assert candidate["merchant"] == "ALFAMART PERMATA GARDENIA"
    assert candidate["purchased_on"] == "2020-11-20"
    assert candidate["date_line_ids"] == ["o11"]
    assert candidate["total_minor"] == 12200
    assert candidate["total_line_ids"] == ["o7"]
    assert candidate["items"] == [
        {
            "name": "ALFA K.HJ 250G",
            "qty_milli": 1000,
            "unit_price_minor": 9600,
            "amount_minor": 9600,
            "line_ids": ["o5"],
            "confidence": 0.99,
        },
        {
            "name": "INDOMIE KOYA75G",
            "qty_milli": 1000,
            "unit_price_minor": 2600,
            "amount_minor": 2600,
            "line_ids": ["o6"],
            "confidence": 0.99,
        },
    ]
    assert candidate["issues"] == []


def test_parser_columnar_guard_avoids_false_splits_and_explicit_total_wins():
    rows = grouped_rows(
        [
            line("l1", "MINIMARKET TEST", 0),
            line("l2", "2026-11-30", 20),
            line("l3", "SUSU UHT 2 250 15.000", 40),
            line("l4", "INDOMIE GORENG 3 3,500 10,500", 60),
            line("l5", "Total Item 4 25,500", 80),
            line("l6", "GRAND TOTAL 25,500", 100),
        ]
    )

    candidate = parse_rule_candidate(rows, "IDR")

    assert candidate["total_minor"] == 25500
    assert candidate["total_line_ids"] == ["l6"]
    assert candidate["items"][0]["name"] == "SUSU UHT 2 250"
    assert candidate["items"][0]["qty_milli"] == 1000
    assert candidate["items"][0]["unit_price_minor"] is None
    assert candidate["items"][1]["name"] == "INDOMIE GORENG"
    assert candidate["items"][1]["qty_milli"] == 3000
    assert candidate["items"][1]["unit_price_minor"] == 3500
    assert candidate["items"][1]["amount_minor"] == 10500
    assert candidate["issues"] == []
