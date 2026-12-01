"""History, backtest and forecast of one series for the series endpoint."""

from __future__ import annotations


class SeriesNotFound(LookupError):
    """Raised when the sku or warehouse is unknown."""


# A store's own series, or for a hub the sum over the stores it restocks: a hub sells nothing itself,
# its demand is what its stores sell. Stock on hand and stockouts are the location's own.
HISTORY_QUERY = """
WITH sales AS (
    SELECT feed_date, sum(units_sold)::int AS units_sold, bool_or(promo_flag) AS promo_flag
    FROM core.fact_sales_daily
    WHERE sku = %(sku)s AND warehouse_id = ANY(%(stores)s)
    GROUP BY feed_date
),
latest AS (
    SELECT max(feed_date) AS last_day FROM sales
)
SELECT s.feed_date, s.units_sold, s.promo_flag, i.stockout_flag, i.on_hand
FROM sales s
CROSS JOIN latest
LEFT JOIN core.fact_inventory_daily i
    ON i.feed_date = s.feed_date AND i.sku = %(sku)s AND i.warehouse_id = %(warehouse_id)s
WHERE s.feed_date > latest.last_day - %(history_days)s
ORDER BY s.feed_date
"""

BACKTEST_QUERY = """
SELECT b.target_date, sum(b.actual), sum(b.yhat), sum(b.baseline)
FROM ml.backtest b
JOIN ml.model_version m ON m.model_version = b.model_version AND m.status = 'ACTIVE'
WHERE b.sku = %(sku)s AND b.warehouse_id = ANY(%(stores)s)
GROUP BY b.origin_date, b.target_date
ORDER BY b.target_date
"""

FORECAST_QUERY = """
SELECT target_date, sum(yhat), min(model_version)
FROM ml.v_current_forecast
WHERE sku = %(sku)s AND warehouse_id = ANY(%(stores)s)
GROUP BY target_date
ORDER BY target_date
"""

STORES_QUERY = """
SELECT warehouse_id FROM core.dim_warehouse
WHERE warehouse_id = %(warehouse_id)s AND location_type = 'STORE'
   OR hub_id = %(warehouse_id)s
ORDER BY warehouse_id
"""


def fetch_series(connection, sku: str, warehouse_id: str, history_days: int) -> dict:
    """History, backtest of the ACTIVE model and current forecast for one series."""
    parameters = {"sku": sku, "warehouse_id": warehouse_id, "history_days": history_days}
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT EXISTS (SELECT 1 FROM core.dim_product WHERE sku = %(sku)s), "
            "EXISTS (SELECT 1 FROM core.dim_warehouse WHERE warehouse_id = %(warehouse_id)s)",
            parameters,
        )
        known_sku, known_warehouse = cursor.fetchone()
        if not (known_sku and known_warehouse):
            raise SeriesNotFound(f"{sku} at {warehouse_id}")
        cursor.execute(STORES_QUERY, parameters)
        parameters["stores"] = [row[0] for row in cursor.fetchall()]
        cursor.execute(HISTORY_QUERY, parameters)
        history = [
            {
                "date": day,
                "units_sold": units,
                "promo_flag": bool(promo),
                "stockout_flag": bool(stockout) if stockout is not None else None,
                "on_hand": on_hand,
            }
            for day, units, promo, stockout, on_hand in cursor.fetchall()
        ]
        cursor.execute(BACKTEST_QUERY, parameters)
        backtest = [
            {"date": day, "actual": actual, "yhat": round(yhat, 3), "baseline": baseline}
            for day, actual, yhat, baseline in cursor.fetchall()
        ]
        cursor.execute(FORECAST_QUERY, parameters)
        forecast = [
            {"date": day, "yhat": round(yhat, 3), "model_version": version}
            for day, yhat, version in cursor.fetchall()
        ]
    return {
        "sku": sku,
        "warehouse_id": warehouse_id,
        "history": history,
        "backtest": backtest,
        "forecast": forecast,
    }
