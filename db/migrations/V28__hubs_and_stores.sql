-- Two-tier network: suppliers ship to regional hubs, and each hub trucks stock to the stores in its
-- region. A location row is either a HUB or a STORE; a store names the hub that restocks it.
ALTER TABLE core.dim_warehouse
    ADD COLUMN location_type text NOT NULL DEFAULT 'STORE' CHECK (location_type IN ('HUB', 'STORE')),
    ADD COLUMN region text,
    ADD COLUMN hub_id text REFERENCES core.dim_warehouse (warehouse_id);

-- A hub-to-store truck is an order with a source location instead of a supplier.
ALTER TABLE core.fact_po_event
    ADD COLUMN source_warehouse_id text REFERENCES core.dim_warehouse (warehouse_id);

CREATE OR REPLACE VIEW core.v_purchase_order AS
WITH latest AS (
    SELECT DISTINCT ON (po_id) *
    FROM core.fact_po_event
    ORDER BY po_id, (event_type = 'ETA_UPDATED') DESC, event_time DESC, event_id DESC
)
SELECT l.po_id, l.sku, l.supplier_id, l.warehouse_id, l.quantity,
       CASE WHEN EXISTS (SELECT 1 FROM core.fact_receipt r WHERE r.po_id = l.po_id)
            THEN 'RECEIVED' ELSE l.event_type END AS status,
       l.eta,
       l.source_warehouse_id
FROM latest l;
