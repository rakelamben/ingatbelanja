from app import create_app
from app.config import Settings
from app.db import connect, migrate


def make_app(tmp_path, provider="fake"):
    settings = Settings(
        storage_dir=tmp_path / "storage",
        database_path=tmp_path / "storage" / "db.sqlite3",
        llm_provider=provider,
    )
    connection = connect(settings.database_path)
    migrate(connection)
    connection.close()
    return create_app(settings)


def register(app):
    client = app.test_client()
    response = client.post(
        "/api/v1/auth/register", json={"username": "chatuser", "password": "password-aman"}
    )
    return client, response.json["csrf_token"]


def test_chat_requires_consent_and_fake_provider_is_read_only(tmp_path):
    app = make_app(tmp_path)
    client, csrf = register(app)
    thread = client.post("/api/v1/chat/threads", headers={"X-CSRF-Token": csrf}).json
    denied = client.post(
        f"/api/v1/chat/threads/{thread['id']}/messages",
        json={"content": "Berapa total belanja saya?"},
        headers={"X-CSRF-Token": csrf},
    )
    acknowledged = client.post("/api/v1/auth/ack-ai-notice", headers={"X-CSRF-Token": csrf})
    answer = client.post(
        f"/api/v1/chat/threads/{thread['id']}/messages",
        json={"content": "Berapa total belanja saya?"},
        headers={"X-CSRF-Token": csrf},
    )
    messages = client.get(f"/api/v1/chat/threads/{thread['id']}/messages")

    assert denied.status_code == 409
    assert denied.json["code"] == "AI_NOTICE_REQUIRED"
    assert acknowledged.status_code == 204
    assert answer.status_code == 200
    assert answer.json["verified"] is True
    assert messages.status_code == 200
    assert len(messages.json["messages"]) == 2


def test_chat_none_provider_and_private_thread_access(tmp_path):
    app = make_app(tmp_path, provider="none")
    client, csrf = register(app)
    client.post("/api/v1/auth/ack-ai-notice", headers={"X-CSRF-Token": csrf})
    thread = client.post("/api/v1/chat/threads", headers={"X-CSRF-Token": csrf}).json
    unavailable = client.post(
        f"/api/v1/chat/threads/{thread['id']}/messages",
        json={"content": "Total belanja?"},
        headers={"X-CSRF-Token": csrf},
    )

    assert unavailable.status_code == 503
    assert unavailable.json["code"] == "LLM_UNAVAILABLE"


def test_chat_watched_ledgers_filtering_and_budget_intent(tmp_path):
    app = make_app(tmp_path)
    client, csrf = register(app)
    client.post("/api/v1/auth/ack-ai-notice", headers={"X-CSRF-Token": csrf})
    ledgers = client.get("/api/v1/ledgers").json["ledgers"]
    personal_id = next(item["id"] for item in ledgers if item["type"] == "personal")

    tracker_a = client.post(
        "/api/v1/ledgers",
        json={"name": "Liburan", "currency": "IDR"},
        headers={"X-CSRF-Token": csrf},
    ).json
    tracker_b = client.post(
        "/api/v1/ledgers",
        json={"name": "Kantor", "currency": "IDR"},
        headers={"X-CSRF-Token": csrf},
    ).json

    client.post(
        f"/api/v1/ledgers/{tracker_a['id']}/receipts/manual",
        json={
            "purchased_on": "2026-11-20",
            "currency": "IDR",
            "amount_minor": 150000,
            "items": [{"name": "Tiket", "amount_minor": 150000}],
        },
        headers={"X-CSRF-Token": csrf},
    )
    client.post(
        f"/api/v1/ledgers/{tracker_b['id']}/receipts/manual",
        json={
            "purchased_on": "2026-11-20",
            "currency": "IDR",
            "amount_minor": 99000,
            "items": [{"name": "Printer", "amount_minor": 99000}],
        },
        headers={"X-CSRF-Token": csrf},
    )
    client.put(
        f"/api/v1/ledgers/{tracker_a['id']}/budgets/CUSTOM",
        json={"limit_minor": 500000, "start_date": "2026-11-01", "end_date": "2026-11-30"},
        headers={"X-CSRF-Token": csrf},
    )

    thread = client.post("/api/v1/chat/threads", headers={"X-CSRF-Token": csrf}).json

    # Only watch tracker_a (personal is always enforced on server too)
    list_res = client.post(
        f"/api/v1/chat/threads/{thread['id']}/messages",
        json={"content": "Daftar buku apa saja yang diawasi?", "ledger_ids": [tracker_a["id"]]},
        headers={"X-CSRF-Token": csrf},
    )
    assert list_res.status_code == 200
    assert "Liburan" in list_res.json["content"]
    assert "Kantor" not in list_res.json["content"]
    assert personal_id

    budget_res = client.post(
        f"/api/v1/chat/threads/{thread['id']}/messages",
        json={"content": "Bagaimana status anggaran saya?", "ledger_ids": [tracker_a["id"]]},
        headers={"X-CSRF-Token": csrf},
    )
    assert budget_res.status_code == 200
    assert budget_res.json["verified"] is True
    assert any(b["title"] == "Status Anggaran" for b in budget_res.json["blocks"])

    oos_res = client.post(
        f"/api/v1/chat/threads/{thread['id']}/messages",
        json={"content": "Siapa penemu lampu pijar?", "ledger_ids": [tracker_a["id"]]},
        headers={"X-CSRF-Token": csrf},
    )
    assert oos_res.status_code == 200
    assert "pengeluaran" in oos_res.json["content"].lower()


def test_verify_answer_handles_date_leading_zeros_and_keeps_clean_content():
    from app.chat_verifier import verify_answer

    content, verified = verify_answer(
        "Periode 1-30 November 2026 di Buku Pribadi: Rp 0.",
        {"2026-11-01", "2026-11-30", "0"},
        "Berapa rata-rata belanja bulan ini?",
    )
    assert verified is True
    assert not content.startswith("Ini data yang kutemukan:")

    unverified_content, verified_false = verify_answer(
        "Total belanja kamu Rp 999.999.",
        {"0"},
        "Berapa total belanja?",
    )
    assert verified_false is False
    assert unverified_content == "Total belanja kamu Rp 999.999."

    _, decimal_ok = verify_answer(
        "Naik 12,5% (total 10% di buku pribadi).",
        {"12.5", "10.0"},
        "Bandingkan bulan ini vs bulan lalu",
    )
    assert decimal_ok is True


def test_read_only_tools_all_time_search_compare_recent_and_members(tmp_path):
    from app.chat_tools import ReadOnlyTools

    app = make_app(tmp_path)
    client, csrf = register(app)
    ledgers = client.get("/api/v1/ledgers").json["ledgers"]
    personal_id = next(item["id"] for item in ledgers if item["type"] == "personal")
    tracker = client.post(
        "/api/v1/ledgers",
        json={"name": "Kos Bersama", "currency": "IDR"},
        headers={"X-CSRF-Token": csrf},
    ).json

    # Receipt 1 in Oct (personal): 3 Indomie Goreng
    r1 = client.post(
        f"/api/v1/ledgers/{personal_id}/receipts/manual",
        json={
            "merchant_name": "Indomaret Sudirman",
            "purchased_on": "2026-10-05",
            "currency": "IDR",
            "amount_minor": 10500,
            "items": [
                {
                    "name": "Indomie Goreng",
                    "qty_milli": 3000,
                    "unit_price_minor": 3500,
                    "amount_minor": 10500,
                }
            ],
        },
        headers={"X-CSRF-Token": csrf},
    )
    assert r1.status_code == 201
    # Receipt 2 in Nov (personal): 2 Indomie Ayam Bawang
    r2 = client.post(
        f"/api/v1/ledgers/{personal_id}/receipts/manual",
        json={
            "merchant_name": "Alfamart Thamrin",
            "purchased_on": "2026-11-12",
            "currency": "IDR",
            "amount_minor": 7000,
            "items": [
                {
                    "name": "Indomie Ayam Bawang",
                    "qty_milli": 2000,
                    "unit_price_minor": 3500,
                    "amount_minor": 7000,
                }
            ],
        },
        headers={"X-CSRF-Token": csrf},
    )
    assert r2.status_code == 201
    # Receipt 3 in Nov (tracker): 1 Indomie Soto + Kopi
    r3 = client.post(
        f"/api/v1/ledgers/{tracker['id']}/receipts/manual",
        json={
            "merchant_name": "Indomaret Sudirman",
            "purchased_on": "2026-11-20",
            "currency": "IDR",
            "amount_minor": 23500,
            "items": [
                {
                    "name": "Indomie Soto",
                    "qty_milli": 1000,
                    "unit_price_minor": 3500,
                    "amount_minor": 3500,
                },
                {
                    "name": "Kopi Susu",
                    "qty_milli": 1000,
                    "unit_price_minor": 20000,
                    "amount_minor": 20000,
                },
            ],
        },
        headers={"X-CSRF-Token": csrf},
    )
    assert r3.status_code == 201

    user_id = client.get("/api/v1/auth/me").json["user"]["id"]
    tools = ReadOnlyTools(app.config["SETTINGS"].database_path, user_id)

    search = tools.search_items(ledger="all", keyword="indomie", period="all_time")
    assert search["receipt_count"] == 3
    assert search["line_count"] == 3
    assert search["total_qty"] == 6
    assert search["total_amount_minor"] == 21000
    assert search["min_amount_minor"] == 3500
    assert search["max_amount_minor"] == 10500
    assert search["first_purchased_on"] == "2026-10-05"
    assert search["last_purchased_on"] == "2026-11-20"
    assert len(search["by_ledger"]) == 2

    monthly = tools.summary(ledger="all", period="all_time", group_by="month")
    assert [g["label"] for g in monthly["groups"]] == ["2026-10", "2026-11"]
    assert monthly["total_minor"] == 41000

    top_items = tools.summary(ledger="all", period="all_time", group_by="item")
    assert top_items["groups"][0]["label"] == "Kopi Susu"
    assert top_items["groups"][0]["total_qty"] == 1

    compared = tools.compare_periods(
        ledger="all",
        current_period="custom",
        current_from="2026-11-01",
        current_to="2026-11-30",
        previous_period="custom",
        previous_from="2026-10-01",
        previous_to="2026-10-31",
    )
    assert compared["current"]["total_minor"] == 30500
    assert compared["previous"]["total_minor"] == 10500
    assert compared["diff_minor"] == 20000
    assert compared["direction"] == "up"

    priciest = tools.recent_receipts(
        ledger="all", period="all_time", merchant="indomaret", sort_by="amount_desc", limit=5
    )
    assert priciest["total_matching_count"] == 2
    assert priciest["receipts"][0]["total_minor"] == 23500

    members = tools.ledger_members(ledger="all", period="all_time")
    assert len(members["ledgers"]) == 1
    assert members["ledgers"][0]["ledger_name"] == "Kos Bersama"
    assert members["ledgers"][0]["members"][0]["total_spent_minor"] == 23500


def test_groq_llm_tool_first_handles_indomie_all_time_and_respects_watched_ledgers(
    tmp_path, monkeypatch
):
    import json as json_lib

    import httpx

    settings = Settings(
        storage_dir=tmp_path / "storage",
        database_path=tmp_path / "storage" / "db.sqlite3",
        llm_provider="groq",
        groq_api_key="test-key",
    )
    connection = connect(settings.database_path)
    migrate(connection)
    connection.close()
    app = create_app(settings)

    client, csrf = register(app)
    client.post("/api/v1/auth/ack-ai-notice", headers={"X-CSRF-Token": csrf})
    ledgers = client.get("/api/v1/ledgers").json["ledgers"]
    personal_id = next(item["id"] for item in ledgers if item["type"] == "personal")
    unwatched_tracker = client.post(
        "/api/v1/ledgers",
        json={"name": "Rahasia", "currency": "IDR"},
        headers={"X-CSRF-Token": csrf},
    ).json

    g1 = client.post(
        f"/api/v1/ledgers/{personal_id}/receipts/manual",
        json={
            "merchant_name": "Indomaret",
            "purchased_on": "2026-09-10",
            "currency": "IDR",
            "amount_minor": 7000,
            "items": [
                {
                    "name": "Indomie Goreng",
                    "qty_milli": 2000,
                    "unit_price_minor": 3500,
                    "amount_minor": 7000,
                }
            ],
        },
        headers={"X-CSRF-Token": csrf},
    )
    assert g1.status_code == 201
    g2 = client.post(
        f"/api/v1/ledgers/{unwatched_tracker['id']}/receipts/manual",
        json={
            "merchant_name": "Alfamart",
            "purchased_on": "2026-09-15",
            "currency": "IDR",
            "amount_minor": 3500,
            "items": [
                {
                    "name": "Indomie Goreng",
                    "qty_milli": 1000,
                    "unit_price_minor": 3500,
                    "amount_minor": 3500,
                }
            ],
        },
        headers={"X-CSRF-Token": csrf},
    )
    assert g2.status_code == 201

    class FakeResponse:
        def __init__(self, payload):
            self._payload = payload

        def raise_for_status(self):
            return None

        def json(self):
            return self._payload

    calls_seen = []

    def fake_post(url, headers=None, json=None, timeout=None):
        calls_seen.append(json)
        if len(calls_seen) == 1:
            return FakeResponse(
                {
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": None,
                                "tool_calls": [
                                    {
                                        "id": "call_1",
                                        "type": "function",
                                        "function": {
                                            "name": "search_items",
                                            "arguments": json_lib.dumps(
                                                {
                                                    "ledger": "all",
                                                    "keyword": "indomie",
                                                    "period": "all_time",
                                                }
                                            ),
                                        },
                                    }
                                ],
                            }
                        }
                    ]
                }
            )
        # Inspect tool result passed back to Groq on round 2
        tool_msg = next(m for m in json["messages"] if m.get("role") == "tool")
        tool_data = json_lib.loads(tool_msg["content"])
        assert tool_data["receipt_count"] == 1
        assert tool_data["total_qty"] == 2
        assert tool_data["total_amount_minor"] == 7000
        return FakeResponse(
            {
                "choices": [
                    {
                        "message": {
                            "role": "assistant",
                            "content": "Kamu pernah membeli Indomie sebanyak 1 transaksi (2 pcs) dengan total Rp 7.000.",
                        }
                    }
                ]
            }
        )

    monkeypatch.setattr(httpx, "post", fake_post)

    thread = client.post("/api/v1/chat/threads", headers={"X-CSRF-Token": csrf}).json
    res = client.post(
        f"/api/v1/chat/threads/{thread['id']}/messages",
        json={
            "content": "berapa kali aku beli indomie selama ini",
            "ledger_ids": [personal_id],
        },
        headers={"X-CSRF-Token": csrf},
    )

    assert res.status_code == 200
    assert len(calls_seen) == 2
    assert res.json["verified"] is True
    assert "Rp 7.000" in res.json["content"]
    assert any("Daftar Item" in b["title"] and "Qty" in b["columns"] for b in res.json["blocks"])


