-- Track where an approved truck is: not started (loading at the hub), on the way, or arrived.
-- The stored status only moves forward. The API also moves it forward by date, so an order whose
-- leave or arrival day has passed reads as on the way or arrived even if nobody marked it.
UPDATE app.draft_order SET status = 'NOT_STARTED' WHERE status = 'DRAFT';
ALTER TABLE app.draft_order ALTER COLUMN status SET DEFAULT 'NOT_STARTED';
ALTER TABLE app.draft_order ADD CONSTRAINT draft_order_status
    CHECK (status IN ('NOT_STARTED', 'IN_TRANSIT', 'ARRIVED'));
ALTER TABLE app.draft_order ADD COLUMN started_at timestamptz;
ALTER TABLE app.draft_order ADD COLUMN arrived_at timestamptz;
