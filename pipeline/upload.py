"""Load one uploaded sales or inventory feed through the same checks as the ETL worker.

The worker reads files from a data directory, which the AWS deployment does not have,
so uploads are checked and loaded in-process by the forecast service instead. The row
checks, the 5% quality gate and the tables written are the worker's.
"""

from __future__ import annotations

import csv
import hashlib
import io
import json
import uuid
from collections import Counter
from datetime import date

from .etl import _load_with_copy, check_rows
from .validation import SPECS

UPLOAD_KINDS = ("sales", "inventory")
MAX_UPLOAD_BYTES = 1_048_576
# Enough lines for the screen to show what went wrong without returning a whole file.
MAX_RETURNED_ROWS = 100
MAX_CELL_CHARS = 80


def _catalog(conn) -> dict[str, set[str]]:
    return {
        "sku": {r[0] for r in conn.execute("SELECT sku FROM core.dim_product")},
        "warehouse_id": {r[0] for r in conn.execute("SELECT warehouse_id FROM core.dim_warehouse")},
        "supplier_id": {r[0] for r in conn.execute("SELECT supplier_id FROM core.dim_supplier")},
    }


def _shown(row: dict) -> dict:
    """The row as sent, minus overflow columns, with long cells cut short."""
    return {
        k: ("" if v is None else str(v))[:MAX_CELL_CHARS]
        for k, v in row.items()
        if isinstance(k, str)
    }


def _rejected(base: dict, reason: str, detail: str, **extra) -> dict:
    return {
        **base,
        "status": "REJECTED",
        "row_count": extra.pop("row_count", 0),
        "good_rows": 0,
        "inserted_rows": 0,
        "quarantined_rows": 0,
        "reason": reason,
        "detail": detail,
        "reasons": [],
        "bad_rows": [],
        **extra,
    }


def ingest_upload(conn, kind: str, feed_date: date, data: bytes, requested_by: str) -> dict:
    """Check and load one uploaded CSV in a single transaction; returns what happened to each row.

    Status is LOADED (every row good), QUARANTINED (bad rows set aside, the rest loaded)
    or REJECTED (nothing loaded: wrong columns, empty file, a day outside the calendar,
    or over 5% bad rows).
    Only files that reach the row checks are recorded in ops.etl_file and ops.quarantine_row.
    """
    if kind not in UPLOAD_KINDS:
        raise ValueError(f"kind must be one of {UPLOAD_KINDS}")
    expected_header = SPECS[kind][0]
    run_id = str(uuid.uuid4())
    sha256 = hashlib.sha256(data).hexdigest()
    file_key = f"upload/{kind}/{feed_date.isoformat()}-{run_id[:8]}.csv"
    base = {
        "file_key": file_key,
        "etl_run_id": run_id,
        "kind": kind,
        "feed_date": feed_date.isoformat(),
        "sha256": sha256,
        "expected_header": expected_header,
    }
    try:
        text = data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return _rejected(base, "FILE_ENCODING", "the file is not UTF-8 text")
    reader = csv.DictReader(io.StringIO(text, newline=""))
    header = [name.strip() for name in reader.fieldnames or []]
    if header != expected_header:
        return _rejected(
            base,
            "FILE_SCHEMA_MISMATCH",
            f"the columns do not match {'an' if kind == 'inventory' else 'a'} {kind} feed",
            header=header[:30],
        )
    reader.fieldnames = header
    rows = list(reader)
    if not rows:
        return _rejected(base, "FILE_EMPTY", "the file has a header but no rows")
    # Fact rows reference the calendar, so a day outside it could not be stored.
    first, last, known_day = conn.execute(
        "SELECT min(date_key), max(date_key), bool_or(date_key = %s) FROM core.dim_date",
        (feed_date,),
    ).fetchone()
    if not known_day:
        return _rejected(
            base,
            "FEED_DATE_OUT_OF_RANGE",
            f"the feed date must be between {first} and {last}",
            row_count=len(rows),
        )

    good, errors = check_rows(kind, rows, _catalog(conn), feed_date.isoformat())
    gate = next((e for e in errors if e["reason_code"] == "QUALITY_GATE_REJECTED"), None)
    bad = [e for e in errors if e["line_number"] > 0]

    # One transaction, so the run is written as finished: a failure leaves no trace at all.
    conn.execute(
        "INSERT INTO ops.etl_run (etl_run_id, source, finished_at, status)"
        " VALUES (%s, %s, now(), 'SUCCEEDED')",
        (run_id, f"upload by {requested_by}"),
    )
    conn.execute(
        "INSERT INTO ops.etl_file (file_key, sha256, feed_date, row_count, good_count, bad_count,"
        " status, etl_run_id) VALUES (%s,%s,%s,%s,%s,%s,%s,%s)",
        (
            file_key,
            sha256,
            feed_date,
            len(rows),
            len(good),
            len(errors),
            "QUARANTINED" if errors else "LOADED",
            run_id,
        ),
    )
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO ops.quarantine_row (file_key, line_number, raw_row, reason_code, etl_run_id)"
            " VALUES (%s,%s,%s::jsonb,%s,%s)",
            [
                (file_key, e["line_number"], json.dumps(_shown(e["raw"])), e["reason_code"], run_id)
                for e in errors
            ],
        )
    inserted = _load_with_copy(conn, kind, good, run_id)
    conn.commit()

    result = {
        **base,
        "status": "REJECTED" if gate else ("QUARANTINED" if bad else "LOADED"),
        "row_count": len(rows),
        "good_rows": len(good),
        "inserted_rows": inserted,
        "quarantined_rows": len(bad),
        "reasons": [
            {"reason_code": code, "count": count}
            for code, count in Counter(e["reason_code"] for e in bad).most_common()
        ],
        "bad_rows": [
            {
                "line_number": e["line_number"],
                "reason_code": e["reason_code"],
                "row": _shown(e["raw"]),
            }
            for e in bad[:MAX_RETURNED_ROWS]
        ],
    }
    if gate:
        result["reason"] = "QUALITY_GATE_REJECTED"
        result["detail"] = (
            f"{len(bad)} of {len(rows)} rows are bad, over the 5% limit, so no rows were loaded"
        )
    return result
