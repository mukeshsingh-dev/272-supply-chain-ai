-- Lets an admin cap how many products are flagged HIGH (and get a suggestion) per optimization run.
-- 0 keeps every high risk, which is the behaviour before this setting existed.
INSERT INTO app.setting (key, value, min, max, description) VALUES
    ('high_risk_limit', 0, 0, 5000, 'Most urgent products kept as high risk, each with a suggestion, per optimization run (0 = no limit)')
ON CONFLICT (key) DO NOTHING;
