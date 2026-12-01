ALTER TABLE app.optimization_run DROP CONSTRAINT optimization_run_status_check;
ALTER TABLE app.optimization_run
    ADD CONSTRAINT optimization_run_status_check CHECK (status IN ('RUNNING', 'SUCCEEDED', 'FAILED'));

ALTER TABLE app.optimization_run ALTER COLUMN as_of_date DROP NOT NULL;
ALTER TABLE app.optimization_run ALTER COLUMN model_version DROP NOT NULL;
ALTER TABLE app.optimization_run ALTER COLUMN finished_at DROP NOT NULL;

ALTER TABLE app.optimization_run
    ADD CONSTRAINT optimization_run_finished_when_done CHECK ((status = 'RUNNING') = (finished_at IS NULL));
ALTER TABLE app.optimization_run
    ADD CONSTRAINT optimization_run_succeeded_has_position
    CHECK (status <> 'SUCCEEDED' OR (as_of_date IS NOT NULL AND model_version IS NOT NULL));

CREATE UNIQUE INDEX optimization_run_single_running ON app.optimization_run ((true)) WHERE status = 'RUNNING';
