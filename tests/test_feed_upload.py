"""Uploaded feeds: POST /v1/feeds and ingest_upload run the worker's checks and write its tables."""

import os
from datetime import date

import pytest
from test_forecast_api import AUTH, _client, offline  # noqa: F401  (offline is a fixture)

from pipeline.upload import MAX_UPLOAD_BYTES, ingest_upload
from pipeline.validation import SPECS

FEED_DATE = date(2026, 12, 30)
SUPPLIER, WAREHOUSE, SKU = "SUP-UPL", "WH-UPL", "UPL-001"
HEADER = ",".join(SPECS["sales"][0])
URL = "/v1/feeds?kind=sales&feed_date=2026-12-30&requested_by=admin1"


def _sales(rows: int, bad: bool = True) -> bytes:
    """rows lines of sales; with bad, the last three have a missing SKU, a repeated key and a wrong date."""
    lines = [HEADER]
    for i in range(rows - (3 if bad else 0)):
        lines.append(f"2026-12-30,S-UPL-{i},{SKU},{WAREHOUSE},{i % 7},2.50,0")
    if bad:
        lines.append(f"2026-12-30,S-UPL-X1,,{WAREHOUSE},1,2.50,0")
        lines.append(f"2026-12-30,S-UPL-0,{SKU},{WAREHOUSE},1,2.50,0")
        lines.append(f"2026-12-31,S-UPL-X3,{SKU},{WAREHOUSE},1,2.50,0")
    return ("\r\n".join(lines) + "\r\n").encode()


def test_upload_needs_the_service_token(offline):  # noqa: F811
    assert offline.post(URL, content=_sales(10)).status_code == 401


def test_upload_accepts_only_sales_and_inventory(offline):  # noqa: F811
    response = offline.post(URL.replace("kind=sales", "kind=receipts"), content=b"x", headers=AUTH)
    assert response.status_code == 422


def test_upload_rejects_empty_and_oversized_bodies(offline):  # noqa: F811
    assert offline.post(URL, content=b"", headers=AUTH).status_code == 422
    too_big = offline.post(URL, content=b"a" * (MAX_UPLOAD_BYTES + 1), headers=AUTH)
    assert too_big.status_code == 413


class _NoDatabase:
    """Stands in for a connection: header and encoding checks must not touch the database."""

    def execute(self, *args, **kwargs):
        raise AssertionError("the database was used")

    cursor = commit = execute


def test_wrong_columns_are_rejected_without_writing_anything():
    result = ingest_upload(_NoDatabase(), "sales", FEED_DATE, b"sku,qty\nA,1\n", "admin1")
    assert result["status"] == "REJECTED"
    assert result["reason"] == "FILE_SCHEMA_MISMATCH"
    assert result["header"] == ["sku", "qty"]
    assert result["expected_header"] == SPECS["sales"][0]


def test_non_utf8_and_header_only_files_are_rejected():
    assert (
        ingest_upload(_NoDatabase(), "sales", FEED_DATE, b"\xff\xfe\x00", "a")["reason"]
        == "FILE_ENCODING"
    )
    header_only = (HEADER + "\n").encode()
    assert (
        ingest_upload(_NoDatabase(), "sales", FEED_DATE, header_only, "a")["reason"] == "FILE_EMPTY"
    )


@pytest.fixture
def database_url():
    url = os.getenv("TEST_DATABASE_URL")
    if not url:
        pytest.skip("TEST_DATABASE_URL is not configured")
    return url


def _cleanup(connection):
    connection.execute("DELETE FROM ops.quarantine_row WHERE file_key LIKE 'upload/%%'")
    connection.execute("DELETE FROM ops.etl_file WHERE file_key LIKE 'upload/%%'")
    connection.execute("DELETE FROM core.fact_sales_daily WHERE sale_id LIKE 'S-UPL-%%'")
    connection.execute("DELETE FROM ops.etl_run WHERE source LIKE 'upload by %%'")
    connection.commit()


@pytest.fixture
def catalog(database_url):
    import psycopg

    with psycopg.connect(database_url) as connection:
        connection.execute(
            "INSERT INTO core.dim_supplier VALUES (%s, 'Upload test', 'US-WEST', 4, 1) ON CONFLICT DO NOTHING",
            (SUPPLIER,),
        )
        connection.execute(
            "INSERT INTO core.dim_warehouse VALUES (%s, 'Upload test', 'Test', 0, 0, 1) ON CONFLICT DO NOTHING",
            (WAREHOUSE,),
        )
        connection.execute(
            "INSERT INTO core.dim_product VALUES (%s, 'TEST', 'Upload test', %s, 1, 1, 2) ON CONFLICT DO NOTHING",
            (SKU, SUPPLIER),
        )
        _cleanup(connection)
        yield connection
        _cleanup(connection)


@pytest.mark.integration
def test_bad_rows_are_quarantined_with_reasons_and_the_rest_loaded(database_url, catalog):
    # FEED_UPLOAD_DATABASE_URL lets the test run as forecast_service, to prove its grants suffice.
    url = os.getenv("FEED_UPLOAD_DATABASE_URL", database_url)
    with _client(url) as client:
        response = client.post(URL, content=_sales(60), headers=AUTH)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["status"] == "QUARANTINED"
    assert (
        body["row_count"],
        body["good_rows"],
        body["inserted_rows"],
        body["quarantined_rows"],
    ) == (60, 57, 57, 3)
    assert {r["reason_code"] for r in body["reasons"]} == {
        "MISSING_FIELD:sku",
        "DUPLICATE_KEY",
        "FEED_DATE_MISMATCH",
    }
    assert [r["line_number"] for r in body["bad_rows"]] == [59, 60, 61]
    stored = catalog.execute(
        "SELECT good_count, bad_count, status FROM ops.etl_file WHERE file_key = %s",
        (body["file_key"],),
    ).fetchone()
    assert stored == (57, 3, "QUARANTINED")
    quarantined = catalog.execute(
        "SELECT count(*) FROM ops.quarantine_row WHERE file_key = %s", (body["file_key"],)
    ).fetchone()[0]
    assert quarantined == 3
    loaded = catalog.execute(
        "SELECT count(*) FROM core.fact_sales_daily WHERE sale_id LIKE 'S-UPL-%%'"
    ).fetchone()[0]
    assert loaded == 57
    run = catalog.execute(
        "SELECT status, finished_at IS NOT NULL FROM ops.etl_run WHERE etl_run_id = %s",
        (body["etl_run_id"],),
    ).fetchone()
    assert run == ("SUCCEEDED", True)


@pytest.mark.integration
def test_more_than_five_percent_bad_rejects_the_file_and_uploading_again_adds_nothing(
    database_url, catalog
):
    url = os.getenv("FEED_UPLOAD_DATABASE_URL", database_url)
    with _client(url) as client:
        rejected = client.post(URL, content=_sales(10), headers=AUTH).json()
        clean = client.post(URL, content=_sales(20, bad=False), headers=AUTH).json()
        again = client.post(URL, content=_sales(20, bad=False), headers=AUTH).json()
    assert rejected["status"] == "REJECTED"
    assert rejected["reason"] == "QUALITY_GATE_REJECTED"
    assert (rejected["good_rows"], rejected["quarantined_rows"]) == (0, 3)
    assert (clean["status"], clean["inserted_rows"]) == ("LOADED", 20)
    assert (again["status"], again["good_rows"], again["inserted_rows"]) == ("LOADED", 20, 0)
    assert again["file_key"] != clean["file_key"]


@pytest.mark.integration
def test_a_day_outside_the_calendar_is_rejected_before_anything_is_written(database_url, catalog):
    url = os.getenv("FEED_UPLOAD_DATABASE_URL", database_url)
    with _client(url) as client:
        body = client.post(
            URL.replace("2026-12-30", "2031-01-01"), content=_sales(20, bad=False), headers=AUTH
        ).json()
    assert (body["status"], body["reason"]) == ("REJECTED", "FEED_DATE_OUT_OF_RANGE")
    assert "2027-12-31" in body["detail"]
    assert (
        catalog.execute(
            "SELECT count(*) FROM ops.etl_file WHERE file_key LIKE 'upload/%%'"
        ).fetchone()[0]
        == 0
    )
