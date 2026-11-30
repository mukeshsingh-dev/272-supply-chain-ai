# ADR 0008: Two-tier network of regional hubs and stores

- Status: Accepted
- Date: 2026-11-29

## Context

Until now the network was eight distribution centers. Each bought from
suppliers on its own, and the planner fixed shortages by trucking spare stock
from one center to another. That meant many small trucks criss-crossing the
country, and every center held a full safety buffer of its own. Real retail
networks are two-tier: suppliers deliver to a few regional hubs, and each hub
restocks the stores near it.

## Decision

Model a two-tier network:

- **Locations.** Six regional hubs (North: Chicago, East: New York, South:
  Atlanta, West: Los Angeles, Central: Dallas, Northwest: Seattle) and 30
  stores, five per hub,
  each within a day's drive (two truck days) of its hub. `core.dim_warehouse`
  gains `location_type` (`HUB` or `STORE`), `region` and `hub_id` (V28).
  The data is 200 products, down from 500, to keep the data a manageable size.
  Hubs keep 10 days of safety stock and stores 1, because the hub holds the
  shared buffer.
- **Flows.** Suppliers deliver only to hubs. Hubs truck stock to their own
  stores. These trucks are orders in the purchase-order feed with a
  `source_warehouse_id` and no supplier. Only stores sell.
- **Forecasting.** One series per product per store. A hub's demand and
  forecast are the sums over its stores. Because those sums smooth out,
  a hub's safety stock is set from the pooled demand (risk pooling).
- **Planning.** A store's lead time is the truck ride from its hub; a hub's
  is its supplier's. The rules are:
  - A short store gets a truck from its own hub. The hub can give everything
    above its own safety stock.
  - If its own hub cannot cover the store in time, a neighboring hub can send
    stock, but only stock above that hub's reorder point.
  - A short hub takes spare stock from another hub only when the truck beats
    the supplier. The app suggests trucks only: supplier buying is left to the
    normal buying cycle, so no supplier reorders are suggested.
  - A risk stays High only if a truck is planned for it: a risk that a late
    delivery already covers, or that no hub can reach with spare stock, drops
    to Medium, so every High risk comes with a card.
  - Besides urgent cases, each store gets a routine restock: every product
    that would run out before a later truck could land goes on one truck
    from its hub, so a planner approves one multi-product card per store.
  - When the high-risk list is capped, stores a truck can still save rank
    ahead of hubs: the store shelf is where a customer finds it empty.
  - Suppliers never deliver to stores, and stores never send trucks.
- **Approved orders.** Orders approved in the app against the current data
  count as on the way, and transfers are taken off their source hub, so
  rerunning the optimizer does not suggest the same truck again.

## Consequences

- Trucks follow a clear structure: hub to its stores, plus occasional hub to
  hub. The map shows the hub-to-store links.
- The disruption evaluation now treats weather and panic-buying events as
  regional: they hit every store of one hub. Supply problems hit hubs.
- The previous eight-center data and database are kept outside the repository
  in `272-supply-chain-ai-backup-8wh/` for comparison.
