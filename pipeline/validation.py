"""Row-level validation rules for the ERP feed files.

``SPECS`` lists the required columns and type parsers for each feed kind. ``validate`` checks one
CSV row and returns a reason code such as ``MISSING_FIELD:sku`` or ``UNKNOWN_WAREHOUSE`` (or None if
the row is good). The ETL worker and feed uploads (``pipeline.upload``) both call it through
``etl.check_rows``, and rows that fail are reported with that code instead of being loaded.
"""

from __future__ import annotations

from datetime import date


def _boolean(value: str) -> bool:
    """Parse a CSV boolean, accepting only True/False/1/0; anything else raises ValueError."""
    if value not in {"True", "False", "0", "1"}:
        raise ValueError(value)
    return value in {"True", "1"}


# kind -> (required columns, {column: parser}). A parser that raises marks the row BAD_TYPE.
SPECS = {
    "sales": (
        ["feed_date", "sale_id", "sku", "warehouse_id", "units_sold", "unit_price", "promo_flag"],
        {"units_sold": int, "unit_price": float, "promo_flag": int},
    ),
    "inventory": (
        [
            "feed_date",
            "inventory_id",
            "sku",
            "warehouse_id",
            "on_hand",
            "on_order",
            "reorder_point",
            "stockout_flag",
        ],
        {"on_hand": int, "on_order": int, "reorder_point": int, "stockout_flag": _boolean},
    ),
    "po_events": (
        [
            "event_id",
            "po_id",
            "event_type",
            "event_time",
            "supplier_id",
            "source_warehouse_id",
            "warehouse_id",
            "sku",
            "quantity",
            "eta",
        ],
        {"quantity": int},
    ),
    "receipts": (
        ["receipt_id", "po_id", "receipt_date", "quantity", "warehouse_id"],
        {"quantity": int},
    ),
}


# Columns that may be blank. An order comes either from a supplier (to a hub) or from a hub (to a
# store), so exactly one of supplier_id and source_warehouse_id is set.
OPTIONAL = {"po_events": {"supplier_id", "source_warehouse_id"}}


def feed_type(file_key: str) -> str:
    """Infer the feed kind from its storage key, e.g. ``raw/sales/...`` -> ``sales``; "" if unknown."""
    return next((x for x in SPECS if f"/{x}/" in file_key), "")


def validate(row: dict, kind: str, known: dict[str, set[str]] | None = None) -> str | None:
    """Return the first problem found in ``row`` as a reason code, or None if it is valid.

    Checks run in order: required fields, types, negative quantities, dates, then (if ``known`` is
    given) that sku, warehouse and supplier ids exist in the master data.
    """
    fields, types = SPECS[kind]
    optional = OPTIONAL.get(kind, set())
    for field in fields:
        if field not in row or (row[field] == "" and field not in optional):
            return f"MISSING_FIELD:{field}"
    # Both set or both blank breaks the exactly-one rule described above OPTIONAL.
    if kind == "po_events" and bool(row["supplier_id"]) == bool(row["source_warehouse_id"]):
        return "MISSING_FIELD:supplier_id"
    for field, typ in types.items():
        try:
            typ(row[field])
        except (ValueError, TypeError):
            return f"BAD_TYPE:{field}"
    for field in ("units_sold", "on_hand", "reorder_point", "quantity"):
        if field in row:
            try:
                if int(row[field]) < 0:
                    return f"NEGATIVE_VALUE:{field}"
            except ValueError:
                pass
    for field in ("feed_date", "receipt_date", "eta"):
        if row.get(field):
            try:
                # Only the date part is checked, so full timestamps are accepted too.
                date.fromisoformat(row[field][:10])
            except ValueError:
                return f"BAD_DATE:{field}"
    if known:
        if row.get("sku") and row["sku"] not in known.get("sku", set()):
            return "UNKNOWN_SKU"
        for field in ("warehouse_id", "source_warehouse_id"):
            if row.get(field) and row[field] not in known.get("warehouse_id", set()):
                return "UNKNOWN_WAREHOUSE"
        if row.get("supplier_id") and row["supplier_id"] not in known.get("supplier_id", set()):
            return "UNKNOWN_SUPPLIER"
    return None
