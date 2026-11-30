from __future__ import annotations

import argparse
import csv
import gzip
import hashlib
import io
import json
import math
import random
from collections import deque
from datetime import date, timedelta
from pathlib import Path

from .storage import make_store

SEED = 272
CATEGORIES = ["BEV", "SNK", "DAI", "FRZ", "PCR", "HHC", "PAP", "ELE", "PHA", "OUT", "WIN", "SCH"]
PRODUCT_WORDS = {
    "BEV": ["Sparkling Water Lime 12x355ml", "Cold Brew Coffee 6x250ml"],
    "SNK": ["Sea Salt Crisps 12x150g", "Honey Granola Bites 8x200g"],
    "DAI": ["Greek Yogurt Vanilla 6x150g", "Sharp Cheddar Block 400g"],
    "FRZ": ["Wild Berry Frozen Mix 1kg", "Margherita Pizza 2x400g"],
    "PCR": ["Laundry Pods Fresh 42ct", "Dishwasher Tablets 30ct"],
    "HHC": ["Cotton Bath Towel 2pk", "Bamboo Storage Basket Medium"],
    "PAP": ["Premium Paper Towels 6pk", "Recycled Copy Paper 500ct"],
    "ELE": ["USB-C Charging Cable 2m", "Wireless Desk Charger 15W"],
    "PHA": ["Daily Vitamin C 100ct", "First Aid Travel Kit 35pc"],
    "OUT": ["Trail Hydration Pack 2L", "Insulated Camp Mug 16oz"],
    "WIN": ["Fleece Winter Blanket Queen", "Thermal Hand Warmers 10pk"],
    "SCH": ["Graph Paper Notebook 3pk", "Colored Pencil Set 24ct"],
}
# Two-tier network: suppliers ship only to the six regional hubs; each hub trucks stock to the
# stores in its region (all within a day's drive). Sales happen only at stores.
# (hub id, region, city, latitude, longitude, summer scale, winter scale, stores)
NETWORK = [
    (
        "HUB-N",
        "NORTH",
        "Chicago",
        41.8781,
        -87.6298,
        0.95,
        1.25,
        [
            ("St. Louis", 38.6270, -90.1994, 0.90, 1.30),
            ("Detroit", 42.3314, -83.0458, 0.95, 1.25),
            ("Indianapolis", 39.7684, -86.1581, 1.00, 1.15),
            ("Minneapolis", 44.9778, -93.2650, 0.85, 1.35),
            ("Columbus", 39.9612, -82.9988, 1.00, 1.15),
        ],
    ),
    (
        "HUB-E",
        "EAST",
        "New York",
        40.7128,
        -74.0060,
        1.00,
        1.10,
        [
            ("Boston", 42.3601, -71.0589, 0.95, 1.25),
            ("Buffalo", 42.8864, -78.8784, 1.05, 1.10),
            ("Norfolk", 36.8508, -76.2859, 1.05, 1.05),
            ("Washington", 38.9072, -77.0369, 1.10, 1.00),
            ("Pittsburgh", 40.4406, -79.9959, 0.95, 1.20),
        ],
    ),
    (
        "HUB-S",
        "SOUTH",
        "Atlanta",
        33.7490,
        -84.3880,
        1.25,
        0.90,
        [
            ("Charlotte", 35.2271, -80.8431, 1.20, 0.95),
            ("Nashville", 36.1627, -86.7816, 1.15, 1.00),
            ("New Orleans", 29.9511, -90.0715, 1.25, 0.90),
            ("Jacksonville", 30.3322, -81.6557, 1.30, 0.85),
            ("Orlando", 28.5383, -81.3792, 1.35, 0.80),
        ],
    ),
    (
        "HUB-W",
        "WEST",
        "Los Angeles",
        34.0522,
        -118.2437,
        1.25,
        0.85,
        [
            ("Reno", 39.5296, -119.8138, 1.20, 0.80),
            ("Las Vegas", 36.1699, -115.1398, 1.40, 0.85),
            ("Phoenix", 33.4484, -112.0740, 1.40, 0.75),
            ("San Francisco", 37.7749, -122.4194, 0.95, 1.05),
            ("Fresno", 36.7378, -119.7871, 1.30, 0.90),
        ],
    ),
    (
        "HUB-C",
        "CENTRAL",
        "Dallas",
        32.7767,
        -96.7970,
        1.20,
        0.95,
        [
            ("Houston", 29.7604, -95.3698, 1.30, 0.80),
            ("Austin", 30.2672, -97.7431, 1.25, 0.85),
            ("San Antonio", 29.4241, -98.4936, 1.30, 0.80),
            ("Oklahoma City", 35.4676, -97.5164, 1.15, 1.05),
            ("Little Rock", 34.7465, -92.2896, 1.15, 1.00),
        ],
    ),
    # Listed last so the first 25 store ids keep their cities.
    (
        "HUB-NW",
        "NORTHWEST",
        "Seattle",
        47.6062,
        -122.3321,
        0.90,
        1.20,
        [
            ("Portland", 45.5152, -122.6784, 0.95, 1.15),
            ("Kennewick", 46.2112, -119.1372, 0.90, 1.20),
            ("Spokane", 47.6588, -117.4260, 1.00, 1.30),
            ("Eugene", 44.0521, -123.0868, 0.95, 1.10),
            ("Boise", 43.6150, -116.2023, 1.10, 1.20),
        ],
    ),
]
PRODUCT_COUNT = 200
# A store sells a fraction of what a regional distribution center used to.
STORE_DEMAND_SCALE = 0.4
STORE_SAFETY_DAYS = 1
STORE_REVIEW_DAYS = 3
LATE_TRUCK_PROBABILITY = 0.08
# Hubs hold the shared buffer for their stores, so they keep a few more days than a store would.
HUB_SAFETY_DAYS = 10
SUPPLIER_REGIONS = [
    ("US-WEST", 3, 6),
    ("US-CENTRAL", 3, 6),
    ("US-EAST", 3, 6),
    ("MEXICO", 8, 14),
    ("CHINA", 30, 45),
]

CATEGORY_BASE_DEMAND = {
    "BEV": 30.0,
    "SNK": 24.0,
    "DAI": 20.0,
    "FRZ": 14.0,
    "PCR": 12.0,
    "HHC": 8.0,
    "PAP": 16.0,
    "ELE": 6.0,
    "PHA": 10.0,
    "OUT": 7.0,
    "WIN": 6.0,
    "SCH": 9.0,
}
CATEGORY_SEASON = {
    "BEV": (0.30, 196, "summer"),
    "SNK": (0.08, 200, None),
    "DAI": (0.05, 30, None),
    "FRZ": (0.25, 205, "summer"),
    "PCR": (0.04, 30, None),
    "HHC": (0.10, 340, None),
    "PAP": (0.05, 20, None),
    "ELE": (0.08, 350, None),
    "PHA": (0.22, 15, "winter"),
    "OUT": (0.50, 175, "summer"),
    "WIN": (0.65, 10, "winter"),
    "SCH": (0.10, 240, None),
}
WEEKDAY_FACTORS = (0.92, 0.90, 0.93, 0.98, 1.08, 1.18, 1.01)
YEARLY_GROWTH = 0.06
DEMAND_SHAPE = 6.0
PROMO_WEEKLY_PROBABILITY = 0.06
PROMO_LIFT = 1.30
PROMO_DISCOUNT = 0.15
SAFETY_DAYS = 4
REVIEW_DAYS = 7
LATE_DELIVERY_PROBABILITY = 0.12
DISRUPTION_DAYS = {
    "SUPPLIER_DELAY": 14,
    "PORT_CLOSURE": 10,
    "HEAT_WAVE": 7,
    "COLD_SNAP": 7,
    "PANIC_BUYING": 5,
    "VIRAL_PRODUCT": 21,
}
SUPPLY_DELAY_DAYS = {"SUPPLIER_DELAY": 10, "PORT_CLOSURE": 14}
DEMAND_SHOCKS = {
    "HEAT_WAVE": ({"BEV", "FRZ", "OUT"}, 1.8),
    "COLD_SNAP": ({"WIN", "PHA"}, 1.8),
    "PANIC_BUYING": ({"PAP", "PCR", "PHA", "DAI"}, 2.2),
}
VIRAL_LIFT = 3.5
# Ocean freight from China lands at the West Coast ports.
PORT_HUBS = ("HUB-W", "HUB-NW")
OCEAN_REGION = "CHINA"
PO_EVENT_FIELDS = [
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
]
RECEIPT_FIELDS = ["receipt_id", "po_id", "receipt_date", "quantity", "warehouse_id"]


def _csv_bytes(rows: list[dict], fields: list[str], gz: bool = True) -> bytes:
    raw = io.StringIO(newline="")
    writer = csv.DictWriter(raw, fieldnames=fields, lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    data = raw.getvalue().encode()
    return gzip.compress(data, compresslevel=6, mtime=0) if gz else data


def catalog(rng: random.Random):
    suppliers = []
    for category in CATEGORIES:
        for region, lo, hi in SUPPLIER_REGIONS:
            suppliers.append(
                {
                    "supplier_id": f"SUP-{len(suppliers) + 1:03d}",
                    "supplier_name": f"Brookline {category} {region} Supply",
                    "category": category,
                    "region": region,
                    "lead_time_mean": round((lo + hi) / 2, 2),
                    "lead_time_sd": round((hi - lo) / 4, 2),
                }
            )
    products = []
    for i in range(PRODUCT_COUNT):
        category = CATEGORIES[i % len(CATEGORIES)]
        template = PRODUCT_WORDS[category][i % len(PRODUCT_WORDS[category])]
        supplier = suppliers[CATEGORIES.index(category) * 5 + (i // len(CATEGORIES)) % 5]
        unit_cost = round(rng.uniform(2, 120), 2)
        products.append(
            {
                "sku": f"SKU-{i + 1:04d}",
                "category": category,
                "product_name": f"Brookline {template} {i + 1:04d}",
                "supplier_id": supplier["supplier_id"],
                "case_pack": rng.choice([6, 12, 24]),
                "unit_cost": f"{unit_cost:.2f}",
                "unit_price": f"{unit_cost * rng.uniform(1.25, 2.4):.2f}",
            }
        )
    hubs, stores = [], []
    for hub_id, region, city, lat, lon, summer, winter, hub_stores in NETWORK:
        hubs.append(
            _location(
                hub_id,
                f"{city} {region.title()} Hub",
                city,
                lat,
                lon,
                summer,
                winter,
                "HUB",
                region,
                "",
            )
        )
        for store_city, store_lat, store_lon, store_summer, store_winter in hub_stores:
            stores.append(
                _location(
                    f"ST-{len(stores) + 1:02d}",
                    f"{store_city} Store",
                    store_city,
                    store_lat,
                    store_lon,
                    store_summer,
                    store_winter,
                    "STORE",
                    region,
                    hub_id,
                )
            )
    # Hubs first, so a store's hub_id always refers to a row that is already loaded.
    return products, suppliers, hubs + stores


def _location(location_id, name, city, lat, lon, summer, winter, kind, region, hub_id) -> dict:
    return {
        "warehouse_id": location_id,
        "warehouse_name": name,
        "city": city,
        "latitude": lat,
        "longitude": lon,
        "summer_scale": summer,
        "winter_scale": winter,
        "climate_scale": round((summer + winter) / 2, 3),
        "location_type": kind,
        "region": region,
        "hub_id": hub_id,
    }


def truck_days(a: dict, b: dict) -> int:
    """Whole days a truck needs between two locations: a day to load plus a day per 500 miles."""
    p1, l1, p2, l2 = map(
        math.radians, (a["latitude"], a["longitude"], b["latitude"], b["longitude"])
    )
    h = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin((l2 - l1) / 2) ** 2
    miles = 3958.7613 * 2 * math.atan2(math.sqrt(h), math.sqrt(1 - h))
    return math.ceil(1 + miles / 500)


def _disruptions(start: date, end: date) -> list[dict]:
    total_days = max(1, (end - start).days)
    kinds = [
        "SUPPLIER_DELAY",
        "PORT_CLOSURE",
        "HEAT_WAVE",
        "COLD_SNAP",
        "PANIC_BUYING",
        "VIRAL_PRODUCT",
    ]
    rows = []
    for i in range(40):
        offset = (
            total_days - 180 + ((i - 24) * 179 // 15)
            if i >= 24 and total_days >= 180
            else i * total_days // 40
        )
        event_date = start + timedelta(days=max(0, offset))
        kind = kinds[i % len(kinds)]
        rows.append(
            {
                "disruption_id": f"DIS-{i + 1:03d}",
                "disruption_type": kind,
                "start_date": event_date.isoformat(),
                "end_date": (event_date + timedelta(days=DISRUPTION_DAYS[kind] - 1)).isoformat(),
                "description": f"Planted {kind.lower().replace('_', ' ')} event",
            }
        )
    return rows


def black_friday(year: int) -> date:
    first_of_november = date(year, 11, 1)
    first_thursday = first_of_november + timedelta(days=(3 - first_of_november.weekday()) % 7)
    return first_thursday + timedelta(days=22)


def demand_multiplier(day: date, category: str, warehouse: dict) -> float:
    amplitude, peak_day, climate = CATEGORY_SEASON[category]
    if climate == "summer":
        amplitude *= warehouse["summer_scale"]
    elif climate == "winter":
        amplitude *= warehouse["winter_scale"]
    day_of_year = day.timetuple().tm_yday
    value = 1.0 + amplitude * math.cos(2 * math.pi * (day_of_year - peak_day) / 365.25)
    value *= (1.0 + YEARLY_GROWTH) ** ((day - date(2023, 1, 1)).days / 365.25)
    value *= WEEKDAY_FACTORS[day.weekday()]
    days_after_black_friday = (day - black_friday(day.year)).days
    if 0 <= days_after_black_friday <= 3:
        value *= 2.5 if category == "ELE" else 1.4
    if day.month == 12 and day.day <= 24:
        value *= 1.35 if category in ("ELE", "HHC", "WIN") else 1.12
    if category == "SCH" and date(day.year, 7, 25) <= day <= date(day.year, 9, 7):
        value *= 2.2
    if category == "ELE" and date(day.year, 9, 12) <= day <= date(day.year, 9, 30):
        value *= 1.6
    return value


def _assign_disruption_targets(
    disruptions: list[dict],
    products: list[dict],
    suppliers: list[dict],
    warehouses: list[dict],
    rng,
) -> None:
    ocean_suppliers = [s for s in suppliers if s["region"] == OCEAN_REGION]
    hubs = [w for w in warehouses if w["location_type"] == "HUB"]
    ports = [w for w in hubs if w["warehouse_id"] in PORT_HUBS]
    for disruption in disruptions:
        kind = disruption["disruption_type"]
        supplier_pool = ocean_suppliers if kind == "PORT_CLOSURE" else suppliers
        # Supply problems hit a hub's inbound orders; weather and panic buying hit a hub's whole region.
        warehouse_pool = ports if kind == "PORT_CLOSURE" else hubs
        disruption.update(
            {
                "supplier_id": supplier_pool[rng.randrange(len(supplier_pool))]["supplier_id"],
                "sku": products[rng.randrange(len(products))]["sku"],
                "warehouse_id": warehouse_pool[rng.randrange(len(warehouse_pool))]["warehouse_id"],
            }
        )


def _demand_shock(product: dict, hub_id: str, active: list[dict]) -> float:
    shock = 1.0
    for disruption in active:
        kind = disruption["disruption_type"]
        if kind == "VIRAL_PRODUCT" and disruption["sku"] == product["sku"]:
            shock *= VIRAL_LIFT
        elif kind in DEMAND_SHOCKS and disruption["warehouse_id"] == hub_id:
            categories, lift = DEMAND_SHOCKS[kind]
            if product["category"] in categories:
                shock *= lift
    return shock


def _supply_delay(supplier: dict, warehouse_id: str, active: list[dict]) -> int:
    delay = 0
    for disruption in active:
        kind = disruption["disruption_type"]
        if kind not in SUPPLY_DELAY_DAYS:
            continue
        if kind == "SUPPLIER_DELAY" and disruption["supplier_id"] == supplier["supplier_id"]:
            delay = max(delay, SUPPLY_DELAY_DAYS[kind])
        if (
            kind == "PORT_CLOSURE"
            and supplier["region"] == OCEAN_REGION
            and disruption["warehouse_id"] == warehouse_id
        ):
            delay = max(delay, SUPPLY_DELAY_DAYS[kind])
    return delay


def _affected_by(disruption: dict, order: dict, suppliers_by_id: dict[str, dict]) -> bool:
    if not order["supplier_id"]:
        return False
    if disruption["disruption_type"] == "SUPPLIER_DELAY":
        return order["supplier_id"] == disruption["supplier_id"]
    if disruption["disruption_type"] == "PORT_CLOSURE":
        return (
            suppliers_by_id[order["supplier_id"]]["region"] == OCEAN_REGION
            and order["warehouse_id"] == disruption["warehouse_id"]
        )
    return False


def _plant_row_defects(rows: list[dict], kind: str, file_key: str, planted: list[dict]) -> None:
    key = "sale_id" if kind == "sales" else "inventory_id"
    quantity_field = "units_sold" if kind == "sales" else "on_hand"
    for index in range(0, len(rows), 100):
        row = rows[index]
        mode = (index // 100) % 5
        if mode == 0:
            row["sku"] = ""
            reason, defect = "MISSING_FIELD:sku", "missing_sku"
        elif mode == 1:
            row[quantity_field] = "-7"
            reason, defect = f"NEGATIVE_VALUE:{quantity_field}", "negative_quantity"
        elif mode == 2:
            row["warehouse_id"] = "WH-UNKNOWN"
            reason, defect = "UNKNOWN_WAREHOUSE", "unknown_warehouse"
        elif mode == 3:
            row[quantity_field] = "not-a-number"
            reason, defect = f"BAD_TYPE:{quantity_field}", "non_numeric"
        else:
            row[key] = rows[index - 1][key]
            reason, defect = "DUPLICATE_KEY", "duplicate_row"
        planted.append(
            {
                "defect_id": f"DEF-{len(planted) + 1:06d}",
                "file_key": file_key,
                "line_number": index + 2,
                "defect_type": defect,
                "expected_reason": reason,
            }
        )


def generate(root: str | Path, start: date, end: date, seed: int = SEED) -> dict:
    rng = random.Random(seed)
    store = make_store(root)
    products, suppliers, warehouses = catalog(rng)
    store.put("catalog/products.csv", _csv_bytes(products, list(products[0]), False))
    store.put("catalog/suppliers.csv", _csv_bytes(suppliers, list(suppliers[0]), False))
    store.put("catalog/warehouses.csv", _csv_bytes(warehouses, list(warehouses[0]), False))
    disruptions = _disruptions(start, end)
    _assign_disruption_targets(disruptions, products, suppliers, warehouses, rng)
    suppliers_by_id = {supplier["supplier_id"]: supplier for supplier in suppliers}
    hubs = [w for w in warehouses if w["location_type"] == "HUB"]
    hubs_by_id = {hub["warehouse_id"]: hub for hub in hubs}
    store_size = {
        w["warehouse_id"]: rng.uniform(0.6, 1.4)
        for w in warehouses
        if w["location_type"] == "STORE"
    }
    store_cells, hub_cells = [], {}
    for warehouse in warehouses:
        if warehouse["location_type"] != "STORE":
            continue
        hub = hubs_by_id[warehouse["hub_id"]]
        transit = truck_days(hub, warehouse)
        for product in products:
            base = (
                CATEGORY_BASE_DEMAND[product["category"]]
                * STORE_DEMAND_SCALE
                * rng.lognormvariate(0.0, 0.5)
                * store_size[warehouse["warehouse_id"]]
            )
            store_cells.append(
                {
                    "warehouse": warehouse,
                    "hub_id": hub["warehouse_id"],
                    "product": product,
                    "base": base,
                    "transit": transit,
                    "on_hand": int(base * (transit + STORE_SAFETY_DAYS + STORE_REVIEW_DAYS)),
                    "open_orders": [],
                    "recent_sales": deque(maxlen=28),
                    "promo": False,
                }
            )
    for hub in hubs:
        for product in products:
            supplier = suppliers_by_id[product["supplier_id"]]
            base = sum(
                c["base"]
                for c in store_cells
                if c["hub_id"] == hub["warehouse_id"] and c["product"]["sku"] == product["sku"]
            )
            hub_cells[(hub["warehouse_id"], product["sku"])] = {
                "warehouse": hub,
                "product": product,
                "supplier": supplier,
                "base": base,
                "on_hand": int(base * (supplier["lead_time_mean"] + HUB_SAFETY_DAYS + REVIEW_DAYS)),
                "open_orders": [],
                "recent_requests": deque(maxlen=28),
            }
    planted, manifest = [], []
    open_orders_by_id: dict[str, dict] = {}
    po_sequence = 0
    shipment_sequence = 0
    day = start
    day_index = 0
    total_days = (end - start).days + 1

    def receive(cell: dict, datestr: str, receipts: list[dict]) -> None:
        still_open = []
        for order in cell["open_orders"]:
            if order["arrival"] <= day:
                cell["on_hand"] += order["quantity"]
                open_orders_by_id.pop(order["po_id"], None)
                receipts.append(
                    {
                        "receipt_id": f"RC-{order['po_id']}",
                        "po_id": order["po_id"],
                        "receipt_date": datestr,
                        "quantity": order["quantity"],
                        "warehouse_id": order["warehouse_id"],
                    }
                )
            else:
                still_open.append(order)
        cell["open_orders"] = still_open

    def created(order: dict, datestr: str) -> dict:
        return {
            "event_id": f"EV-{order['po_id']}",
            "po_id": order["po_id"],
            "event_type": "CREATED",
            "event_time": f"{datestr}T08:00:00Z",
            "supplier_id": order["supplier_id"],
            "source_warehouse_id": order["source_warehouse_id"],
            "warehouse_id": order["warehouse_id"],
            "sku": order["sku"],
            "quantity": order["quantity"],
            "eta": order["arrival"].isoformat(),
        }

    while day <= end:
        datestr = day.isoformat()
        sales, inventory, events, receipts = [], [], [], []
        active = [d for d in disruptions if d["start_date"] <= datestr <= d["end_date"]]
        for disruption in disruptions:
            if disruption["start_date"] != datestr or disruption["disruption_type"] not in (
                SUPPLY_DELAY_DAYS
            ):
                continue
            delay = SUPPLY_DELAY_DAYS[disruption["disruption_type"]]
            for order in open_orders_by_id.values():
                if order["arrival"] > day and _affected_by(disruption, order, suppliers_by_id):
                    order["arrival"] += timedelta(days=delay)
                    events.append(
                        {
                            "event_id": f"ETA-{order['po_id']}-{datestr}",
                            "po_id": order["po_id"],
                            "event_type": "ETA_UPDATED",
                            "event_time": f"{datestr}T12:00:00Z",
                            "supplier_id": order["supplier_id"],
                            "source_warehouse_id": order["source_warehouse_id"],
                            "warehouse_id": order["warehouse_id"],
                            "sku": order["sku"],
                            "quantity": order["quantity"],
                            "eta": order["arrival"].isoformat(),
                        }
                    )
        for hub_cell in hub_cells.values():
            receive(hub_cell, datestr, receipts)
        # Stores sell, then ask their hub for a truck when stock plus what is on the way runs low.
        requests: dict[tuple[str, str], list[tuple[dict, int]]] = {}
        store_rows = []
        for cell in store_cells:
            warehouse, product = cell["warehouse"], cell["product"]
            receive(cell, datestr, receipts)
            if day.weekday() == 0 or day_index == 0:
                cell["promo"] = rng.random() < PROMO_WEEKLY_PROBABILITY
            mean_demand = (
                cell["base"]
                * demand_multiplier(day, product["category"], warehouse)
                * (PROMO_LIFT if cell["promo"] else 1.0)
                * _demand_shock(product, cell["hub_id"], active)
            )
            potential_demand = round(rng.gammavariate(DEMAND_SHAPE, mean_demand / DEMAND_SHAPE))
            sold = min(potential_demand, cell["on_hand"])
            cell["on_hand"] -= sold
            cell["recent_sales"].append(sold)
            moving_average = (
                sum(cell["recent_sales"]) / len(cell["recent_sales"])
                if len(cell["recent_sales"]) >= 7
                else cell["base"]
            )
            reorder_point = max(
                1, math.ceil(moving_average * (cell["transit"] + STORE_SAFETY_DAYS))
            )
            order_up_to = moving_average * (cell["transit"] + STORE_SAFETY_DAYS + STORE_REVIEW_DAYS)
            in_transit = sum(order["quantity"] for order in cell["open_orders"])
            if cell["on_hand"] + in_transit <= reorder_point:
                case_pack = product["case_pack"]
                needed = max(case_pack, order_up_to - cell["on_hand"] - in_transit)
                requests.setdefault((cell["hub_id"], product["sku"]), []).append(
                    (cell, math.ceil(needed / case_pack) * case_pack)
                )
            store_rows.append((cell, sold, sold < potential_demand, reorder_point))
        # Each hub fills its stores' requests from its shelf; when it is short, every store gets the same share.
        for key, hub_cell in hub_cells.items():
            wanted = requests.get(key, [])
            total = sum(quantity for _, quantity in wanted)
            hub_cell["recent_requests"].append(total)
            hub_cell["short"] = total > hub_cell["on_hand"]
            if not total:
                continue
            share = min(1.0, hub_cell["on_hand"] / total)
            for cell, quantity in wanted:
                sent = int(quantity * share)
                if sent <= 0:
                    continue
                hub_cell["on_hand"] -= sent
                transit = cell["transit"] + (1 if rng.random() < LATE_TRUCK_PROBABILITY else 0)
                shipment_sequence += 1
                order = {
                    "po_id": f"SH-{shipment_sequence:07d}",
                    "supplier_id": "",
                    "source_warehouse_id": key[0],
                    "warehouse_id": cell["warehouse"]["warehouse_id"],
                    "sku": cell["product"]["sku"],
                    "quantity": sent,
                    "arrival": day + timedelta(days=transit),
                }
                cell["open_orders"].append(order)
                events.append(created(order, datestr))
        # Hubs buy from suppliers to cover what their stores ask for over the supplier lead time.
        for key, hub_cell in hub_cells.items():
            hub, product, supplier = (
                hub_cell["warehouse"],
                hub_cell["product"],
                hub_cell["supplier"],
            )
            moving_average = (
                sum(hub_cell["recent_requests"]) / len(hub_cell["recent_requests"])
                if len(hub_cell["recent_requests"]) >= 7
                else hub_cell["base"]
            )
            lead_mean = supplier["lead_time_mean"]
            reorder_point = max(1, math.ceil(moving_average * (lead_mean + HUB_SAFETY_DAYS)))
            order_up_to = moving_average * (lead_mean + HUB_SAFETY_DAYS + REVIEW_DAYS)
            on_order = sum(order["quantity"] for order in hub_cell["open_orders"])
            if hub_cell["on_hand"] + on_order <= reorder_point:
                case_pack = product["case_pack"]
                needed = max(case_pack, order_up_to - hub_cell["on_hand"] - on_order)
                quantity = math.ceil(needed / case_pack) * case_pack
                lead_time = max(1, round(rng.gauss(lead_mean, supplier["lead_time_sd"])))
                if rng.random() < LATE_DELIVERY_PROBABILITY:
                    lead_time += rng.randint(2, 10)
                lead_time += _supply_delay(supplier, hub["warehouse_id"], active)
                po_sequence += 1
                order = {
                    "po_id": f"PO-{po_sequence:07d}",
                    "supplier_id": supplier["supplier_id"],
                    "source_warehouse_id": "",
                    "warehouse_id": hub["warehouse_id"],
                    "sku": product["sku"],
                    "quantity": quantity,
                    "arrival": day + timedelta(days=lead_time),
                }
                hub_cell["open_orders"].append(order)
                open_orders_by_id[order["po_id"]] = order
                on_order += quantity
                events.append(created(order, datestr))
            inventory.append(
                {
                    "feed_date": datestr,
                    "inventory_id": f"I-{datestr}-{hub['warehouse_id']}-{product['sku']}",
                    "sku": product["sku"],
                    "warehouse_id": hub["warehouse_id"],
                    "on_hand": hub_cell["on_hand"],
                    "on_order": on_order,
                    "reorder_point": reorder_point,
                    "stockout_flag": hub_cell["short"],
                }
            )
        for cell, sold, stockout, reorder_point in store_rows:
            warehouse, product = cell["warehouse"], cell["product"]
            unit_price = float(product["unit_price"])
            if cell["promo"]:
                unit_price *= 1 - PROMO_DISCOUNT
            sales.append(
                {
                    "feed_date": datestr,
                    "sale_id": f"S-{datestr}-{warehouse['warehouse_id']}-{product['sku']}",
                    "sku": product["sku"],
                    "warehouse_id": warehouse["warehouse_id"],
                    "units_sold": sold,
                    "unit_price": f"{unit_price:.2f}",
                    "promo_flag": int(cell["promo"]),
                }
            )
            inventory.append(
                {
                    "feed_date": datestr,
                    "inventory_id": f"I-{datestr}-{warehouse['warehouse_id']}-{product['sku']}",
                    "sku": product["sku"],
                    "warehouse_id": warehouse["warehouse_id"],
                    "on_hand": cell["on_hand"],
                    "on_order": sum(order["quantity"] for order in cell["open_orders"]),
                    "reorder_point": reorder_point,
                    "stockout_flag": stockout,
                }
            )
        rows_by_kind = [
            ("sales", sales, list(sales[0])),
            ("inventory", inventory, list(inventory[0])),
            ("po_events", events, PO_EVENT_FIELDS),
            ("receipts", receipts, RECEIPT_FIELDS),
        ]
        if total_days > 2 and day_index in (total_days // 3, (2 * total_days) // 3):
            renamed_inventory = []
            for row in inventory:
                renamed = dict(row)
                renamed["onhand"] = renamed.pop("on_hand")
                renamed_inventory.append(renamed)
            inventory = renamed_inventory
            rows_by_kind[1] = (
                "inventory",
                inventory,
                [
                    "feed_date",
                    "inventory_id",
                    "sku",
                    "warehouse_id",
                    "onhand",
                    "on_order",
                    "reorder_point",
                    "stockout_flag",
                ],
            )
            planted.append(
                {
                    "defect_id": f"DEF-SCHEMA-{day_index:06d}",
                    "file_key": f"raw/inventory/{datestr}.csv.gz",
                    "line_number": 1,
                    "defect_type": "renamed_column",
                    "expected_reason": "FILE_SCHEMA_MISMATCH",
                }
            )
        for name, rows, fields in rows_by_kind:
            key = f"raw/{name}/{datestr}.csv.gz"
            if name == "sales" or (name == "inventory" and "on_hand" in fields):
                _plant_row_defects(rows, name, key, planted)
            data = _csv_bytes(rows, fields)
            store.put(key, data)
            manifest.append(
                {
                    "file_key": key,
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "row_count": len(rows),
                    "feed_date": datestr,
                }
            )
        day += timedelta(days=1)
        day_index += 1
    store.put(
        "raw/manifest.csv",
        _csv_bytes(manifest, ["file_key", "sha256", "row_count", "feed_date"], False),
    )
    store.put(
        "eval/erp/planted_defects.csv.gz",
        _csv_bytes(
            planted, ["defect_id", "file_key", "line_number", "defect_type", "expected_reason"]
        ),
    )
    store.put(
        "eval/erp/disruptions.csv",
        _csv_bytes(
            disruptions,
            [
                "disruption_id",
                "disruption_type",
                "start_date",
                "end_date",
                "description",
                "supplier_id",
                "sku",
                "warehouse_id",
            ],
            False,
        ),
    )
    return {
        "files": len(manifest),
        "rows": sum(int(x["row_count"]) for x in manifest),
        "seed": seed,
        "planted_defects": len(planted),
        "disruptions": len(disruptions),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Generate deterministic ERP feeds")
    parser.add_argument("--output", default="data")
    parser.add_argument("--start", type=date.fromisoformat, default=date(2023, 12, 1))
    parser.add_argument("--end", type=date.fromisoformat, default=date(2026, 11, 30))
    parser.add_argument("--seed", type=int, default=SEED)
    args = parser.parse_args()
    print(json.dumps(generate(args.output, args.start, args.end, args.seed)))


if __name__ == "__main__":
    main()
