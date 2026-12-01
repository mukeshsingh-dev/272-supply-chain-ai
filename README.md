# AI-Powered Supply Chain Optimization

CMPE 272 (Enterprise Software Platforms), Fall 2026, San José State University.

An enterprise system that takes in daily ERP feeds, forecasts demand for every product at every location, flags stockout and overstock risk, and routes hub-to-store truck and supplier reorder recommendations through role-based approval into tracked orders. The network is two-tier: suppliers deliver to six regional hubs, and each hub restocks the five stores in its region, 30 stores in all ([ADR 0008](docs/adr/0008-hubs-and-stores.md)).

| Team member | Area | Main components |
|---|---|---|
| Mukesh Singh | Data platform | ERP feed generator, validation and quarantine, idempotent ETL, RabbitMQ ETL worker, Flyway schema |
| Sai Vineetha Tirumalla | Forecasting, CI and monitoring | XGBoost forecaster, backtest and quality gate, model registry, forecast API and worker, GitHub Actions CI, Prometheus and Grafana |
| Shivani Naikoti | Platform API and identity | Spring Boot resource server, Keycloak realm and roles, approval workflow and audit, risk and transfer logic |
| Ranadhir Reddy Rikkala | Dashboard, cloud and integration | React dashboard and Caddy edge, AWS deployment with Terraform, feed upload, hub-and-store network, end-to-end integration |

**Contents:** [Features](#features) · [Architecture](#architecture) · [Repository layout](#repository-layout) · [Quick start](#quick-start) · [Tests and results](#tests-and-results) · [Component guides](#component-guides) · [AWS deployment](#aws-deployment) · [Documentation](#documentation)

## Features

### Core features

These are the functional requirements from the project report (Table 10). All of them are implemented and covered by tests.

| # | Feature | What it does | Where |
|---|---|---|---|
| FR-1 | Feed ingestion | Validates each daily CSV feed (manifest, checksum, schema, types, dates, keys, ranges), skips files already loaded, and quarantines bad rows with a reason. A file is rejected if more than 5% of its rows are bad. | `pipeline/etl.py`, `pipeline/validation.py` |
| FR-2 | Feed upload | Admins upload one day of sales or inventory from the dashboard, preview it, and get loaded and quarantined counts. The upload runs the same checks as FR-1. | `pipeline/upload.py`, `dashboard/src/pages/FeedUpload.tsx` |
| FR-3 | Model training and quality gate | Trains one global XGBoost model, backtests it on the last 184 days against a seasonal-naive baseline, and accepts it only if it passes the gate. | `pipeline/forecast/` |
| FR-4 | Forecast runs | Queues a forecast job; a worker predicts 28 days for all 6,000 product-store series. | `pipeline/forecast/worker.py` |
| FR-5 | Model activation and rollback | Only gate-passing models can become ACTIVE. Activating an older version rolls back, and every change is kept in history. | `pipeline/forecast/registry.py` |
| FR-6 | Risk assessment | Safety stock, reorder point, day-by-day stock projection, stockout date, days of cover and a risk level for every product at every hub and store. | `services/platform-api/.../risk/` |
| FR-7 | Recommendations | Ranks risks by urgency and plans one truck a day from each hub to each of its stores, hub-to-hub help when it arrives on time, or a supplier reorder for the hub. | `services/platform-api/.../service/` |
| FR-8 | Approval workflow | Role checks, a $10,000 planner limit, segregation of duties (a second person approves above the limit), optimistic locking with ETags and `Idempotency-Key` on every POST. | [ADR 0006](docs/adr/0006-platform-api-approval-and-audit.md) |
| FR-9 | Truck orders | An approved recommendation becomes a draft transfer or purchase order that moves from NOT_STARTED to IN_TRANSIT to ARRIVED. | Orders page |
| FR-10 | Audit trail | An append-only log of every decision and setting change with before and after values. UPDATE, DELETE and TRUNCATE are blocked in the database. | Audit page, `db/migrations/V20__platform_api_schema.sql` |
| FR-11 | Settings | Admin settings with range checks; each change gets a version and an audit entry. | Admin page |
| FR-12 | Dashboard | Role-aware pages: Overview, Supply map, Risks, Approvals, Orders, Audit and Admin. | `dashboard/` |
| FR-13 | Monitoring | Prometheus scrapes every 15 seconds; dashboards in Grafana and CloudWatch. | `monitoring/` |

### Additional features

Beyond the requirements:

- **Cloud deployment on AWS.** ECS Fargate, RDS PostgreSQL, S3, Secrets Manager and CloudFront, all in Terraform, with pause, resume and destroy scripts ([infra/aws](infra/aws/README.md)).
- **Single sign-on with Keycloak.** OAuth2 PKCE (S256), four realm roles (Viewer, Planner, Supply manager, Admin), and least-privilege database roles for each service.
- **Interactive supply map.** Hubs, stores and pending trucks drawn as flows on a US map.
- **Data answer key.** The generator plants 144,530 known defects and disruptions. `eval.v_quality_gate_check` checks that the ETL catches every one, and the Admin page scores the risk flags against the planted disruptions ([ADR 0001](docs/adr/0001-generated-data-answer-key.md)).
- **Deterministic, byte-identical data.** The same seed always gives the same feeds, so results can be reproduced.
- **Dead-letter queues.** Failed jobs retry after 1, 2 and 4 seconds, then go to a DLQ instead of looping, and the run is marked FAILED.
- **No-leakage tests.** The tests change every value after a forecast origin and assert that the forecast does not change.
- **Resilience.** If Postgres stops, the API answers 503 with `Retry-After` instead of 500, and recovers by itself.
- **Risk alerts.** On AWS, new high risks are published to SNS.
- **Security scanning in CI.** CI fails on dependencies listed in CISA's Known Exploited Vulnerabilities catalog, critical npm advisories, committed secrets, and fixable critical image vulnerabilities (Trivy).
- **Demo mode.** `npm run dev:mock` runs the whole dashboard on mock data that enforces the same approval rules as the real API, with no backend.

## Architecture

```
ERP CSV feeds ──► ETL (Python) ──► PostgreSQL ◄── Forecast API + worker (Python, XGBoost)
                     ▲                 ▲                       ▲
                 RabbitMQ          Platform API (Java, Spring Boot) ── RabbitMQ jobs
                                       ▲
Browser ──► Caddy (HTTPS) ──► Dashboard (React) ──► /api ──┘     Keycloak (/auth)
                                                                Prometheus + Grafana (/grafana)
```

Locally, 13 containers run under Docker Compose; on AWS, 8 ECS services run behind CloudFront. The C4 context and container diagrams are in [docs/architecture](docs/architecture/README.md), and design decisions are recorded as ADRs in [docs/adr](docs/adr).

| Layer | Technology |
|---|---|
| Data platform | Python 3.12, pandas, psycopg 3, RabbitMQ (pika), Flyway migrations |
| Forecasting | XGBoost (Tweedie objective), FastAPI, Prometheus client |
| Platform API | Java 21, Spring Boot 4, Spring Security OAuth2 resource server, Keycloak |
| Dashboard | React 18, TypeScript, Vite, TanStack Query, Recharts, d3-geo (US map) |
| Infrastructure | Docker Compose, Caddy, Prometheus, Grafana, Terraform, AWS ECS Fargate, RDS, CloudFront |
| Quality | pytest, JUnit 5 with Testcontainers, Vitest, Playwright, ruff, ESLint, GitHub Actions |

## Repository layout

```
pipeline/              Python data platform: generator.py, etl.py, validation.py, upload.py, messaging.py
pipeline/forecast/     Forecasting: features, model, backtest, registry, API (FastAPI) and worker
services/platform-api/ Java Spring Boot API: risk engine, optimizer, approvals, audit, alerts
dashboard/             React + TypeScript web app (src/), Playwright tests (e2e/), Caddy config
db/migrations/         Flyway SQL migrations (shared schema for all services)
tests/                 Python unit and integration tests
infra/                 Dockerfiles and AWS Terraform (infra/aws)
keycloak/              Keycloak realm import
monitoring/            Prometheus config and Grafana dashboards
docs/                  ADRs, architecture diagrams, demo script, submission and test screenshots
compose.yaml           The full local stack
```

## Quick start

**Prerequisites:** Docker Desktop (or Colima), Python 3.12, Node.js 22, and on macOS `brew install libomp` (XGBoost needs OpenMP).

```bash
# 1. Configuration: copy the template and replace every "change-me" value
cp .env.example .env

# 2. Python environment and data
make venv                          # installs the package with the dev, forecast and service extras
make up                            # postgres, flyway, rabbitmq and the ETL workers
export DATABASE_URL=postgresql://supplychain:supplychain@localhost:5432/supplychain   # match .env
make generate && make load         # three years of ERP feeds into PostgreSQL

# 3. Train and activate a forecast model, then forecast
.venv/bin/scforecast train --requested-by you          # prints the version and WAPE
.venv/bin/scforecast activate <version> --reason "first release"
.venv/bin/scforecast predict --requested-by you

# 4. Start everything else
docker compose up -d --build
docker compose ps                  # wait until every service is healthy
```

Open **https://localhost** and sign in as one of the demo users. All four use the password in `DEMO_USER_PASSWORD` (`admin321` in the template).

| User | Role | Can do |
|---|---|---|
| `vic.viewer` | Viewer | Read only |
| `pat.planner` | Planner | Run optimization, approve up to $10,000 |
| `max.manager` | Supply manager | Final approval above $10,000, audit log |
| `ada.admin` | Admin | Feed uploads, models, settings (cannot approve) |

Then click **Run optimization** on the Overview page as `pat.planner` to create the day's recommendations. Grafana is at https://localhost/grafana/ and the API docs are at https://localhost/swagger-ui.html. The full walkthrough is in [docs/demo-script.md](docs/demo-script.md).

**Dashboard only, no backend:** `cd dashboard && npm ci && npm run dev:mock`.

## Tests and results

212 automated tests across four suites, all passing. Screenshots of each run are in [docs/submission/test-screenshots](docs/submission/test-screenshots/README.md).

| Suite | Tests | What it covers | Command | Screenshot |
|---|---|---|---|---|
| Python (pytest) | 116 | Generator determinism and defect rates, validation, quarantine, idempotent reruns, feed upload, forecasting features and model, no-leakage backtest, registry and quality gate, forecast API and RabbitMQ worker against real PostgreSQL and RabbitMQ | `pytest` | [test_python.png](docs/submission/test-screenshots/test_python.png) |
| Platform API (JUnit 5 + Testcontainers) | 48 | Risk engine, optimizer, approval rules and limits, segregation of duties, ETags and idempotency, append-only audit, role-based access, alerts | `mvn test` | [test_java.png](docs/submission/test-screenshots/test_java.png) |
| Dashboard (Vitest + Testing Library) | 46 | Pages, approvals, risk filters, feed CSV parsing, stock projection | `npm test` | [test_dashboard.png](docs/submission/test-screenshots/test_dashboard.png) |
| End-to-end (Playwright) | 2 | A planner signs in and approves an order; a viewer cannot see admin or audit pages | `npm run e2e` | [test_e2e.png](docs/submission/test-screenshots/test_e2e.png) |
| Static checks | – | ruff lint and format, ESLint with zero warnings | `make lint`, `npm run lint` | [test_lint.png](docs/submission/test-screenshots/test_lint.png) |

How to run each suite:

```bash
# Python: unit tests run anywhere; integration tests skip unless these two variables are set
make lint && make test
docker compose run --rm -e FLYWAY_URL=jdbc:postgresql://postgres:5432/supplychain_test flyway   # once
TEST_DATABASE_URL=postgresql://supplychain:supplychain@localhost:5432/supplychain_test \
TEST_AMQP_URL=amqp://supplychain:supplychain@localhost:5672/ \
.venv/bin/pytest

# Platform API (needs Docker for Testcontainers)
docker run --rm -v "$PWD":/workspace -v "$HOME/.m2":/root/.m2 \
  -v /var/run/docker.sock:/var/run/docker.sock \
  -w /workspace/services/platform-api maven:3.9.9-eclipse-temurin-21 mvn test

# Dashboard
cd dashboard && npm ci && npm run lint && npm test && npm run e2e
```

CI (`.github/workflows/ci.yml`) runs on every push and pull request:
- ruff and the full pytest suite against Postgres and RabbitMQ
- Flyway migrate and validate on a clean database
- the platform API build and tests (`mvn verify`), and the dashboard lint, test and build
- a dependency scan
- Docker image builds with a Trivy scan, pushed to GHCR from `main`

## Component guides

### Data platform (`pipeline/`)

The data platform produces deterministic ERP feeds and loads them through PostgreSQL. Start the dependencies with `cp .env.example .env && make up`, install the package with `make venv`, then run `make generate` and `make load`. `scgen` accepts `--start`, `--end`, and `--seed`; the default seed is 272, and gzip output uses a fixed timestamp so reruns are byte-identical. `scetl load-master` validates manifests, schemas, types, dates, keys, and quality gates; rejected files and rows are kept under `data/quarantine/`. Set `DATABASE_URL` to load accepted catalog and fact rows into the Flyway-owned schema. `make load` then runs `scetl load-eval`, which loads the answer key (planted defects and disruptions) into `eval.*`, so that `eval.v_quality_gate_check` and the admin risk-flag evaluation have something to compare against. `scetl worker` starts the RabbitMQ consumer with manual acknowledgements and bounded retry/DLQ handling.

The schema is available to Forecasting and the Platform API as soon as `flyway` completes. Contract tables include `core.dim_date`, product/supplier/warehouse dimensions, partitioned sales and inventory facts, purchase-order events/receipts, `ops.etl_*`, and `eval.v_quality_gate_check`.

`make test` runs the deterministic generator, defect-rate, feed-header, validation-line, checksum, quarantine, and rerun tests. Set `TEST_DATABASE_URL` and run `pytest -m integration` after `make up` to verify that every planted defect matches `eval.v_quality_gate_check` in PostgreSQL.

### Forecasting, CI and monitoring (`pipeline/forecast/`)

One global XGBoost model with a Tweedie objective forecasts 28 days of daily demand for all 6,000 product and store series (200 products at 30 stores; a hub's forecast is the sum of its stores'), one week at a time. Every model is backtested on the last 184 days against a seasonal-naive baseline (the same weekday 364 days earlier). It must pass a quality gate before it can become ACTIVE: weekly WAPE below 25% and below the baseline. On the hubs-and-stores data the active model has weekly WAPE 14.6% against 19.4% for the baseline, and daily WAPE 33.3% against 45.2%; the method is in [ADR 0005](docs/adr/0005-demand-forecasting.md).

Set `FORECAST_SERVICE_TOKEN` (16+ characters), `FORECAST_DB_PASSWORD`, `GRAFANA_ADMIN_PASSWORD` and `GRAFANA_DB_PASSWORD` in `.env`.

**Train a model and forecast**
```bash
export DATABASE_URL=postgresql://supplychain:supplychain@localhost:5432/supplychain
scforecast train --requested-by you                       # train, backtest, gate, register; prints WAPE
scforecast activate <version> --reason "first release"    # only gate-passing models; an older version rolls back
scforecast predict --requested-by you                     # writes 168,000 rows to ml.forecast
```

**Run the API and worker**
```bash
docker compose up -d --build forecast-api forecast-worker
set -a; source .env; set +a
curl -H "Authorization: Bearer $FORECAST_SERVICE_TOKEN" -H "Content-Type: application/json" \
     -d '{"requested_by":"you"}' http://127.0.0.1:8001/v1/forecast-runs      # 202 with a Location header
curl -H "Authorization: Bearer $FORECAST_SERVICE_TOKEN" http://127.0.0.1:8001/v1/models/active
```
`forecast-api` serves the internal API on `127.0.0.1:8001`:
- `/health/live`, `/health/ready`
- `/v1/models`, `/v1/models/active`, `/v1/models/{version}`, `POST /v1/models/{version}/activation`
- `POST /v1/training-runs`, `POST /v1/forecast-runs`, `GET /v1/forecast-runs/{id}`
- `/v1/series/{sku}/{warehouse_id}`
- `/metrics`, and OpenAPI docs at `/docs`

Every `/v1` call needs the service bearer token. Errors are `application/problem+json` with a `requestId`, and `X-Request-ID` is echoed back. `forecast-worker` consumes `forecast.jobs` on the `ml` exchange. Both services connect as the least-privilege role `forecast_service`. Model files are stored at `models/demand/<version>/model.ubj` with a `metadata.json`.

Only a model that passes the gate can be ACTIVE; Postgres enforces this with a check constraint and a single-ACTIVE index, and every status change is recorded in `ml.model_status_history`.

**Open Grafana**
```bash
docker compose up -d prometheus grafana
```
Open http://127.0.0.1:3000/grafana/ (or https://localhost/grafana/ behind Caddy) and sign in as `admin` with `GRAFANA_ADMIN_PASSWORD`. The **Supply chain operations** dashboard shows:
- API p95 latency and error rate
- the forecast circuit breaker
- queue depth and dead-letter depth
- ETL rows loaded vs quarantined per feed day
- model weekly WAPE vs the baseline

Prometheus is at http://127.0.0.1:9090. To see the queue at work: `docker compose stop forecast-worker`, request a few forecast runs, and watch `forecast.jobs` rise with 0 consumers. Then `docker compose start forecast-worker` and watch it drain.

### Platform API and identity (`services/platform-api/`)

Java 21 / Spring Boot 4. It is a stateless OAuth2 resource server; Keycloak imports the `supplychain` realm under `/auth`, with `VIEWER`, `PLANNER`, `SUPPLY_MANAGER` and `ADMIN` roles. The dashboard client uses PKCE S256, and tokens include the `platform-api` audience. Demo users and the confidential `smoke-test` client are created from environment variables when Keycloak starts.

Set `API_DB_PASSWORD`, `KEYCLOAK_DB_PASSWORD`, `KEYCLOAK_ADMIN_PASSWORD`, `DEMO_USER_PASSWORD` (at least 8 characters with a digit; the demo uses `admin321`), `SMOKE_CLIENT_SECRET`, and `FORECAST_SERVICE_TOKEN` in `.env`, then run:

```bash
docker compose up -d --build platform-api keycloak
curl -i https://localhost/api/v1/me
bash scripts/token.sh
```

The API is served behind Caddy at `/api/v1`; Keycloak is at `https://localhost/auth`. Direct local Keycloak access is bound to `127.0.0.1:8180`. OpenAPI documentation is at `https://localhost/swagger-ui.html`; liveness/readiness and Prometheus metrics are at `/actuator/health` and `/actuator/prometheus` inside the compose network.

Endpoints include `/me`, `/dashboard/summary`, `/warehouses`, `/risks`, `/series`, `/recommendations`, `/orders`, `/audit`, `/settings`, `/optimization-runs`, `/jobs`, `/quality`, `/models`, `/forecast-runs` and `/evaluation/risk-flags`. Reads require a valid dashboard token; audit is restricted to managers and admins, settings and model operations to admins, optimization and forecast runs to planners or admins, and recommendations to planners or supply managers. Admins cannot approve. Approval actions use ETags with `If-Match`, and all POST requests require `Idempotency-Key`. The approval limit defaults to $10,000; larger planner approvals need a different supply manager to make the final decision. Every decision and setting change is recorded in the append-only audit log. See [ADR 0006](docs/adr/0006-platform-api-approval-and-audit.md) for the workflow and security decisions.

The Platform API's Flyway migrations begin at V20. They create the `app` schema and a least-privilege `platform_api` role; the database password is passed to Flyway as a placeholder. Keycloak runs against its own `keycloak-db` volume.

If Testcontainers cannot reach Docker, the integration tests can use an empty disposable PostgreSQL database instead: set `PLATFORM_TEST_DATABASE_URL`, `PLATFORM_TEST_DATABASE_USERNAME` and `PLATFORM_TEST_DATABASE_PASSWORD`, and the test suite applies the Flyway migrations to that database.

### Dashboard (`dashboard/`)

React 18 + TypeScript + Vite. Keycloak sign-in with PKCE, and role-aware pages for overview, supply map with pending transfers, risks with forecast charts, approvals, orders, audit and admin. Served by Caddy over HTTPS with the API and Keycloak behind the same origin.

```bash
cd dashboard
npm ci
npm run dev:mock      # demo data, pick a demo user; no backend needed
npm run dev           # real mode: proxies /api to :8080 and /auth to :8180
npm run lint && npm test && npm run build
npm run e2e           # Playwright smoke tests (demo data); set E2E_BASE_URL and DEMO_USER_PASSWORD to run against a live stack
docker compose up -d caddy   # https://localhost
```

The mock API in `src/mocks` enforces the same approval rules as the platform API, and `src/api/types.ts` lists the exact response shapes the dashboard expects.

## AWS deployment

The same containers run on AWS with ECS Fargate, RDS PostgreSQL, S3, Secrets Manager and CloudFront, all defined in Terraform. See [infra/aws/README.md](infra/aws/README.md) for the steps and costs, and [ADR 0007](docs/adr/0007-aws-deployment.md) for the design.

## Documentation

- [Architecture (C4 diagrams)](docs/architecture/README.md)
- Architecture decision records: [0001 answer key](docs/adr/0001-generated-data-answer-key.md) · [0002 Flyway schema](docs/adr/0002-flyway-schema.md) · [0003 PO events](docs/adr/0003-po-events.md) · [0004 idempotent ETL](docs/adr/0004-idempotent-etl.md) · [0005 forecasting](docs/adr/0005-demand-forecasting.md) · [0006 approvals and audit](docs/adr/0006-platform-api-approval-and-audit.md) · [0007 AWS](docs/adr/0007-aws-deployment.md) · [0008 hubs and stores](docs/adr/0008-hubs-and-stores.md)
- [Demo script](docs/demo-script.md)
- [AWS deployment guide](infra/aws/README.md)
- [Test screenshots](docs/submission/test-screenshots/README.md)
