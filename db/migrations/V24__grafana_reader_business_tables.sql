-- Lets Grafana's read-only role chart the business side: risks, recommendations, orders,
-- decisions over time, demand and quarantine reasons. Sensitive columns stay hidden:
-- the audit log's before/after values and comments, and quarantined rows' raw contents.
GRANT USAGE ON SCHEMA app, core TO grafana_reader;

GRANT SELECT ON app.optimization_run, app.risk_assessment, app.recommendation, app.draft_order TO grafana_reader;
GRANT SELECT (audit_id, occurred_at, actor, action, entity_type) ON app.audit_log TO grafana_reader;

GRANT SELECT ON core.dim_product, core.dim_warehouse, core.fact_sales_daily TO grafana_reader;
GRANT SELECT ON ml.forecast, ml.v_current_forecast TO grafana_reader;
GRANT SELECT (id, file_key, reason_code, created_at) ON ops.quarantine_row TO grafana_reader;
