-- The feeds now run to the end of November 2026. Purchase orders placed in the last weeks
-- have ETAs in early 2027, and feed uploads after the demo land in 2027 too, so the date
-- dimension and the yearly fact partitions need to cover 2027.
INSERT INTO core.dim_date (date_key, year, month, week, day_of_week, is_weekend)
SELECT d::date, EXTRACT(YEAR FROM d)::smallint, EXTRACT(MONTH FROM d)::smallint,
       EXTRACT(WEEK FROM d)::smallint, EXTRACT(ISODOW FROM d)::smallint,
       EXTRACT(ISODOW FROM d) IN (6, 7)
FROM generate_series('2027-01-01'::date, '2027-12-31'::date, '1 day') AS d
ON CONFLICT (date_key) DO NOTHING;

CREATE TABLE core.fact_sales_daily_2027 PARTITION OF core.fact_sales_daily FOR VALUES FROM ('2027-01-01') TO ('2028-01-01');
CREATE TABLE core.fact_inventory_daily_2027 PARTITION OF core.fact_inventory_daily FOR VALUES FROM ('2027-01-01') TO ('2028-01-01');
