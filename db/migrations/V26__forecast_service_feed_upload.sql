-- Uploaded sales and inventory feeds are checked and loaded by the forecast service
-- (POST /v1/feeds), because the AWS deployment has no ETL worker. It writes what the
-- worker writes: the run, the file, quarantined rows and the good rows. Inserts only,
-- so it cannot change or delete data that is already loaded.
GRANT USAGE ON SCHEMA ops TO forecast_service;
GRANT INSERT ON ops.etl_run, ops.etl_file, ops.quarantine_row TO forecast_service;
GRANT USAGE ON SEQUENCE ops.quarantine_row_id_seq TO forecast_service;
GRANT INSERT ON core.fact_sales_daily, core.fact_inventory_daily TO forecast_service;
