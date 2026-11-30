-- Demo history for the Truck orders page: eight hub-to-store trucks approved in the week before the demo.
-- Five have arrived and three are on the way (they left Nov 30 and arrive Dec 2), so the page shows
-- every status next to the trucks approved live. They belong to their own runs dated before today's data,
-- so the optimizer does not count them as stock still on the way. Safe to rerun: it replaces its own rows.
BEGIN;

CREATE TEMP TABLE seed_truck ON COMMIT DROP AS
SELECT t.n, t.created::timestamptz AS created, t.hub, t.store, t.lines, t.status, t.approver,
       md5('seed-truck-' || t.n)::uuid AS shipment_id,
       md5('seed-run-' || t.n)::uuid AS run_id
FROM (VALUES
    (1, '2026-11-24 09:40-08', 'HUB-N',  'ST-04', 6, 'ARRIVED',    'pat.planner'),
    (2, '2026-11-25 10:15-08', 'HUB-E',  'ST-06', 5, 'ARRIVED',    'max.manager'),
    (3, '2026-11-26 08:55-08', 'HUB-W',  'ST-18', 7, 'ARRIVED',    'pat.planner'),
    (4, '2026-11-27 11:20-08', 'HUB-S',  'ST-15', 4, 'ARRIVED',    'pat.planner'),
    (5, '2026-11-28 09:05-08', 'HUB-C',  'ST-21', 8, 'ARRIVED',    'max.manager'),
    (6, '2026-11-30 08:30-08', 'HUB-NW', 'ST-28', 6, 'IN_TRANSIT', 'pat.planner'),
    (7, '2026-11-30 09:10-08', 'HUB-N',  'ST-03', 5, 'IN_TRANSIT', 'max.manager'),
    (8, '2026-11-30 09:45-08', 'HUB-E',  'ST-09', 7, 'IN_TRANSIT', 'pat.planner')
) AS t(n, created, hub, store, lines, status, approver);

-- Remove an earlier copy of this seed.
DELETE FROM app.draft_order WHERE recommendation_id IN (
    SELECT recommendation_id FROM app.recommendation WHERE run_id IN (SELECT run_id FROM seed_truck));
DELETE FROM app.recommendation_event WHERE recommendation_id IN (
    SELECT recommendation_id FROM app.recommendation WHERE run_id IN (SELECT run_id FROM seed_truck));
DELETE FROM app.recommendation WHERE run_id IN (SELECT run_id FROM seed_truck);
DELETE FROM app.optimization_run WHERE run_id IN (SELECT run_id FROM seed_truck);

-- Route length and truck days (a day to load plus a day per 500 miles), as the optimizer computes them.
CREATE TEMP TABLE seed_route ON COMMIT DROP AS
SELECT s.*, m.miles::numeric AS miles, ceil(1 + m.miles / 500)::int AS lead_days,
       (s.created AT TIME ZONE 'America/Los_Angeles')::date + ceil(1 + m.miles / 500)::int AS arrival
FROM seed_truck s
JOIN core.dim_warehouse h ON h.warehouse_id = s.hub
JOIN core.dim_warehouse w ON w.warehouse_id = s.store
CROSS JOIN LATERAL (SELECT 3958.7613 * 2 * asin(sqrt(
    power(sin(radians(w.latitude - h.latitude) / 2), 2)
    + cos(radians(h.latitude)) * cos(radians(w.latitude)) * power(sin(radians(w.longitude - h.longitude) / 2), 2)
)) AS miles) m;

INSERT INTO app.optimization_run (run_id, as_of_date, model_version, status, requested_by, started_at, finished_at, result)
SELECT run_id, (created AT TIME ZONE 'America/Los_Angeles')::date - 1,
       COALESCE((SELECT model_version FROM ml.model_version WHERE status = 'ACTIVE' LIMIT 1), 'seed'),
       'SUCCEEDED', approver, created - interval '20 minutes', created - interval '19 minutes',
       jsonb_build_object('seed', true)
FROM seed_route;

-- Products: a fixed pick per truck, in whole cases of 12, and the truck's freight split by units.
CREATE TEMP TABLE seed_line ON COMMIT DROP AS
SELECT r.*, p.sku, p.unit_cost, 12 * (2 + (abs(hashtext(p.sku || r.store)) % 10)) AS quantity,
       row_number() OVER (PARTITION BY r.n ORDER BY md5(p.sku || r.n)) AS line_no
FROM seed_route r
CROSS JOIN LATERAL (
    SELECT sku, unit_cost FROM core.dim_product ORDER BY md5(sku || r.n) LIMIT r.lines
) p;

INSERT INTO app.recommendation
    (recommendation_id, run_id, kind, sku, warehouse_id, source_warehouse_id, supplier_id, quantity, unit_cost,
     freight_cost, distance_miles, lead_days, expected_arrival, risk_level, reason, status, decided_by, version,
     created_at, updated_at, shipment_id)
SELECT md5('seed-line-' || l.n || '-' || l.line_no)::uuid, l.run_id, 'TRANSFER', l.sku, l.store, l.hub, NULL,
       l.quantity, l.unit_cost,
       round(l.miles * 1.25 * l.quantity / sum(l.quantity) OVER (PARTITION BY l.n), 2),
       round(l.miles::numeric, 2), l.lead_days, l.arrival,
       CASE WHEN l.line_no <= 2 THEN 'HIGH' ELSE 'MEDIUM' END,
       'Restock the store from its hub before it runs out', 'APPROVED', l.approver, 2,
       l.created - interval '19 minutes', l.created, l.shipment_id
FROM seed_line l;

INSERT INTO app.recommendation_event
    (recommendation_id, from_status, to_status, actor, actor_roles, comment, quantity_before, quantity_after, created_at)
SELECT md5('seed-line-' || l.n || '-' || l.line_no)::uuid, 'PENDING_REVIEW', 'APPROVED', l.approver,
       CASE WHEN l.approver = 'max.manager' THEN '["SUPPLY_MANAGER"]' ELSE '["PLANNER"]' END::jsonb,
       NULL, l.quantity, l.quantity, l.created
FROM seed_line l;

-- One order per truck, numbered in approval order.
CREATE TEMP TABLE seed_order ON COMMIT DROP AS
SELECT n, 'DTO-' || lpad(nextval('app.transfer_order_number')::text, 6, '0') AS order_id
FROM (SELECT n FROM seed_route ORDER BY created) ordered;

INSERT INTO app.draft_order
    (order_id, line_no, kind, recommendation_id, sku, warehouse_id, source_warehouse_id, supplier_id, quantity,
     total_value, freight_cost, expected_arrival, status, created_by, created_at, started_at, arrived_at)
SELECT o.order_id, l.line_no, 'TRANSFER', md5('seed-line-' || l.n || '-' || l.line_no)::uuid, l.sku, l.store,
       l.hub, NULL, l.quantity, round(l.quantity * l.unit_cost, 2),
       round(l.miles * 1.25 * l.quantity / sum(l.quantity) OVER (PARTITION BY l.n), 2),
       l.arrival, l.status, l.approver, l.created,
       -- Left the hub the afternoon after loading; the Nov 30 trucks left the same afternoon.
       CASE WHEN l.status = 'IN_TRANSIT' THEN l.created + interval '6 hours'
            ELSE l.created + interval '1 day 6 hours' END,
       CASE WHEN l.status = 'ARRIVED'
            THEN ((l.arrival::timestamp + interval '10 hours') AT TIME ZONE 'America/Los_Angeles') END
FROM seed_line l JOIN seed_order o ON o.n = l.n;

SELECT o.order_id, r.hub || ' -> ' || r.store AS route, r.status, r.arrival, count(*) AS lines
FROM seed_route r JOIN seed_order o ON o.n = r.n JOIN seed_line l ON l.n = r.n
GROUP BY 1, 2, 3, 4 ORDER BY 1;

COMMIT;
