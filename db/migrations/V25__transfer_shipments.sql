-- Transfers on the same route in one optimization run travel on one truck: a shipment.
-- The shipment is approved or rejected as a whole and pays for the truck once.
ALTER TABLE app.recommendation ADD COLUMN shipment_id uuid;
CREATE INDEX recommendation_shipment ON app.recommendation (shipment_id) WHERE shipment_id IS NOT NULL;

-- An approved shipment becomes one draft transfer order with a line per product.
ALTER TABLE app.draft_order ADD COLUMN line_no integer NOT NULL DEFAULT 1 CHECK (line_no > 0);
ALTER TABLE app.draft_order DROP CONSTRAINT draft_order_pkey;
ALTER TABLE app.draft_order ADD PRIMARY KEY (order_id, line_no);
