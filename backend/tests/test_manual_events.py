"""Tests for manual historical earnings events: CRUD, validation, proximity warnings, sync isolation, and ICS."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.storage import LocalStorage

SAMPLE_PDF = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n"
HEADER = "symbol,name,reportDate,fiscalDateEnding,estimate,currency,timeOfTheDay"


def _today(tz: str = "America/Toronto") -> date:
    return datetime.now(ZoneInfo(tz)).date()


def _make_client(
    database_url: str,
    tmp_path: Path,
    csv_body: str | None = None,
) -> tuple[TestClient, Path]:
    upload_dir = tmp_path / "uploads"
    today = _today()
    upcoming = today + timedelta(days=20)
    fiscal = today - timedelta(days=10)
    default_csv = "\n".join(
        [
            HEADER,
            f"NVDA,NVIDIA CORP,{upcoming.isoformat()},{fiscal.isoformat()},1.25,USD,post-market",
        ]
    )
    settings = Settings(
        alphavantage_api_key="test-key",
        database_url=database_url,
        refresh_cooldown_seconds=0,
        scheduler_enabled=False,
        storage_backend="local",
        local_storage_dir=upload_dir,
    )
    app = create_app(
        settings,
        fetcher=lambda _k, _h: csv_body if csv_body is not None else default_csv,
        storage=LocalStorage(upload_dir),
    )
    client = TestClient(app)
    resp = client.put(
        "/api/watchlist",
        json=[{"symbol": "NVDA", "name": "NVIDIA"}, {"symbol": "MSFT", "name": "Microsoft"}],
    )
    assert resp.status_code == 200
    return client, upload_dir


def test_create_edit_delete_manual_event_with_pdf_cascade(database_url: str, tmp_path: Path) -> None:
    client, upload_dir = _make_client(database_url, tmp_path)
    past_report = _today() - timedelta(days=95)
    past_fiscal = past_report - timedelta(days=25)

    # Create manual event
    created = client.post(
        "/api/reports",
        json={
            "symbol": "nvda",
            "report_date": past_report.isoformat(),
            "fiscal_date_ending": past_fiscal.isoformat(),
            "estimate": "0.89",
            "currency": "usd",
        },
    )
    assert created.status_code == 201
    event = created.json()
    assert event["source"] == "manual"
    assert event["symbol"] == "NVDA"
    assert event["name"] == "NVIDIA"
    assert event["estimate"] == "0.89"
    assert event["currency"] == "USD"
    event_id = event["id"]

    # Attach a PDF to the manual event
    up = client.post(
        f"/api/reports/{event_id}/attachments",
        files={"file": ("Q2-NVDA.pdf", SAMPLE_PDF, "application/pdf")},
    )
    assert up.status_code == 201
    att_id = up.json()["id"]
    stored_files = list(upload_dir.rglob("*.pdf"))
    assert len(stored_files) == 1

    # Edit manual event (change date and symbol; attachment stays linked)
    edited_date = past_report - timedelta(days=2)
    edited = client.put(
        f"/api/reports/{event_id}",
        json={
            "symbol": "MSFT",
            "report_date": edited_date.isoformat(),
            "fiscal_date_ending": past_fiscal.isoformat(),
            "estimate": "3.05",
            "currency": "USD",
        },
    )
    assert edited.status_code == 200
    edited_body = edited.json()
    assert edited_body["id"] == event_id
    assert edited_body["symbol"] == "MSFT"
    assert edited_body["name"] == "Microsoft"
    assert edited_body["report_date"] == edited_date.isoformat()
    assert [a["id"] for a in edited_body["attachments"]] == [att_id]

    # Delete manual event -> cascades DB row AND removes PDF from storage
    deleted = client.delete(f"/api/reports/{event_id}")
    assert deleted.status_code == 204
    assert client.get("/api/reports").json()["reports"] == []
    assert client.get(f"/api/attachments/{att_id}/file").status_code == 404
    assert list(upload_dir.rglob("*.pdf")) == []


def test_manual_event_validation_rules(database_url: str, tmp_path: Path) -> None:
    client, _ = _make_client(database_url, tmp_path)
    today = _today()
    yesterday = today - timedelta(days=1)

    # Today is rejected (strictly past)
    res_today = client.post(
        "/api/reports",
        json={
            "symbol": "NVDA",
            "report_date": today.isoformat(),
            "fiscal_date_ending": (today - timedelta(days=20)).isoformat(),
        },
    )
    assert res_today.status_code == 422

    # Future date is rejected
    res_future = client.post(
        "/api/reports",
        json={
            "symbol": "NVDA",
            "report_date": (today + timedelta(days=5)).isoformat(),
            "fiscal_date_ending": yesterday.isoformat(),
        },
    )
    assert res_future.status_code == 422

    # Fiscal date after report date is rejected
    res_bad_fiscal = client.post(
        "/api/reports",
        json={
            "symbol": "NVDA",
            "report_date": (today - timedelta(days=30)).isoformat(),
            "fiscal_date_ending": (today - timedelta(days=10)).isoformat(),
        },
    )
    assert res_bad_fiscal.status_code == 422

    # Symbol not on watchlist is rejected
    res_unwatched = client.post(
        "/api/reports",
        json={
            "symbol": "TSLA",
            "report_date": (today - timedelta(days=30)).isoformat(),
            "fiscal_date_ending": (today - timedelta(days=40)).isoformat(),
        },
    )
    assert res_unwatched.status_code == 400


def test_proximity_warning_duplicate_and_force_override(database_url: str, tmp_path: Path) -> None:
    client, _ = _make_client(database_url, tmp_path)
    assert client.post("/api/jobs/refresh").status_code == 202

    # Vantage event is today + 20 days. Adding an event today - 15 days is 35 days away (<= 60).
    near_date = _today() - timedelta(days=15)
    near_fiscal = near_date - timedelta(days=30)

    warn = client.post(
        "/api/reports",
        json={
            "symbol": "NVDA",
            "report_date": near_date.isoformat(),
            "fiscal_date_ending": near_fiscal.isoformat(),
        },
    )
    assert warn.status_code == 409
    detail = warn.json()["detail"]
    assert detail["code"] == "proximity_warning"
    assert detail["warnings"][0]["reason"] == "proximity"
    assert detail["warnings"][0]["days_apart"] == 35

    # Confirming with force=True succeeds
    forced = client.post(
        "/api/reports",
        json={
            "symbol": "NVDA",
            "report_date": near_date.isoformat(),
            "fiscal_date_ending": near_fiscal.isoformat(),
            "force": True,
        },
    )
    assert forced.status_code == 201

    # Exact same (symbol, report_date) is hard-blocked even with force=True
    dup = client.post(
        "/api/reports",
        json={
            "symbol": "NVDA",
            "report_date": near_date.isoformat(),
            "fiscal_date_ending": (near_fiscal - timedelta(days=1)).isoformat(),
            "force": True,
        },
    )
    assert dup.status_code == 409


def test_provider_events_cannot_be_edited_or_deleted(database_url: str, tmp_path: Path) -> None:
    client, _ = _make_client(database_url, tmp_path)
    assert client.post("/api/jobs/refresh").status_code == 202
    provider_event = client.get("/api/reports").json()["reports"][0]
    assert provider_event["source"] == "alpha_vantage"

    past = _today() - timedelta(days=90)
    edit_res = client.put(
        f"/api/reports/{provider_event['id']}",
        json={
            "symbol": "NVDA",
            "report_date": past.isoformat(),
            "fiscal_date_ending": (past - timedelta(days=20)).isoformat(),
        },
    )
    assert edit_res.status_code == 403

    del_res = client.delete(f"/api/reports/{provider_event['id']}")
    assert del_res.status_code == 403


def test_sync_skips_manual_and_ics_excludes_manual(database_url: str, tmp_path: Path) -> None:
    today = _today()
    upcoming = today + timedelta(days=20)
    shared_fiscal = today - timedelta(days=100)
    csv_body = "\n".join(
        [
            HEADER,
            f"NVDA,NVIDIA CORP,{upcoming.isoformat()},{shared_fiscal.isoformat()},1.25,USD,post-market",
        ]
    )
    client, _ = _make_client(database_url, tmp_path, csv_body=csv_body)

    # Add manual event BEFORE refresh with the same fiscal_date_ending
    manual_date = today - timedelta(days=80)
    manual_res = client.post(
        "/api/reports",
        json={
            "symbol": "NVDA",
            "report_date": manual_date.isoformat(),
            "fiscal_date_ending": shared_fiscal.isoformat(),
            "estimate": "0.75",
        },
    )
    assert manual_res.status_code == 201
    manual_id = manual_res.json()["id"]

    # Run provider sync: manual row must NOT be marked rescheduled_to or overwritten
    assert client.post("/api/jobs/refresh").status_code == 202
    reports = {r["id"]: r for r in client.get("/api/reports").json()["reports"]}
    assert reports[manual_id]["rescheduled_to"] is None
    assert reports[manual_id]["status"] == "active"
    assert reports[manual_id]["source"] == "manual"
    assert reports[manual_id]["estimate"] == "0.75"

    # ICS export should only contain the 1 Alpha Vantage event, not the manual event
    ics = client.get("/api/calendar.ics")
    assert ics.status_code == 200
    assert ics.text.count("BEGIN:VEVENT") == 1
    assert upcoming.strftime("%Y%m%d") in ics.text
    assert manual_date.strftime("%Y%m%d") not in ics.text
