# Demo script

A 7 to 8 minute walkthrough of the full flow: data in, forecast, risk, recommendation, approval, purchase order, audit and monitoring. Every step was run end to end on 2026-11-26; the numbers below were checked against the live AWS stack on 2026-11-28.

`DEMO_URL` is `https://localhost` for the local stack, or the CloudFront URL when the AWS stack is up.

## Before the demo (30 minutes ahead)

1. Start the stack and wait until every service is healthy:
   - Local: `docker compose up -d --build`, then `docker compose ps`.
   - AWS, if the stack is paused: `aws login --region us-east-2`, then `infra/aws/scripts/resume.sh` (about 5 minutes). Sign-in works a few minutes after that, once Keycloak has set the demo passwords. A first deploy is in [infra/aws/README.md](../infra/aws/README.md).
2. Make sure the data is loaded and a model is active. Overview should show about 9.7M rows loaded and an active model.
3. Run one optimization as `pat.planner` so the inbox is fresh: about 17 trucks (24 transfers). Only the 35 most urgent products get a suggestion, because the `high_risk_limit` setting is 35 (Admin).
4. Open these tabs in one browser window:
   - `DEMO_URL` (dashboard, signed out)
   - `DEMO_URL/grafana/` (signed in as `admin`)
   - `DEMO_URL/swagger-ui.html`
5. Use a private window for the second user, so the two sessions don't share cookies.
6. All four demo users sign in with the same password, `DEMO_USER_PASSWORD`. Locally it is in `.env`; on AWS, read it from Secrets Manager:

   ```bash
   aws secretsmanager get-secret-value --region us-east-2 --secret-id supplychain-ai/app \
     --query SecretString --output text | python3 -c 'import json,sys; print(json.load(sys.stdin)["DEMO_USER_PASSWORD"])'
   ```

   Grafana is a separate login: `admin` with `GRAFANA_ADMIN_PASSWORD` (on AWS, the `grafana_admin_password` value in `terraform.tfvars`).

| User | Role | What they can do |
|---|---|---|
| `vic.viewer` | Viewer | Read only |
| `pat.planner` | Planner | Run optimization, approve up to $10,000 |
| `max.manager` | Supply manager | Final approval above $10,000, audit log |
| `ada.admin` | Admin | Models, settings, evaluation; cannot approve |

## The walkthrough

### 1. The problem (30 s)

> A retailer with 500 products in 8 warehouses gets daily ERP feeds. Planners need to know where stock will run out or pile up, and what to do about it, with controls on who can spend money.

### 2. Data platform (1 min) — signed in as `pat.planner`, Overview page

- **Show:** the six-step strip across the top of Overview (Feeds → Quality → Forecast → Risk → Approvals → Orders). It is the story of the whole demo on one line; each step opens its page.
- **Show:** the Feeds step (about 9.7M rows loaded) and the Quality step (about 87.6k rows quarantined). Rehearsal uploads on Nov 28 added a few rows to both, so don't quote exact counts from the screen.
- **Say:** the generator plants 87,602 known defects in three years of feeds. The ETL quarantined all 87,602 with the expected reason and missed none, checked by `eval.v_quality_gate_check`.
- **Say:** loads are idempotent. Re-running a day doesn't duplicate rows, and bad files go to quarantine instead of stopping the pipeline.

**Live quality gate (1 min, optional), as `ada.admin` on Admin → Upload a feed.** Check that the feed date says **2026-01-03** (it suggests the day after the newest feed, and Jan 1 and Jan 2 were used in rehearsal). Upload both files without leaving the page, so the date stays put. With any other date every row fails "Date differs from the feed date" and the file is rejected; set the date and upload again.

1. Pick **Sales** and drop [`docs/demo/sales-2026-01-03-3-bad-rows.csv`](demo/sales-2026-01-03-3-bad-rows.csv). The preview shows the first 10 rows and that the columns match.
2. Click **Upload and check**. The result reads "3 of 60 rows quarantined, 57 loaded", with one row each for a missing product, a sale ID used twice and a date that isn't the feed date.
3. **Say:** these are the same checks, quarantine tables and 5% rule as the nightly ETL. If more than 3 of these 60 rows were bad, the whole file would be rejected. The upload is recorded in the audit log, with counts but not row contents.
4. **For an effect on risk:** before uploading, filter Risks to WH-01 and Risk to High: 4 products (SKU-0065 Laundry Pods, SKU-0235 Paper Towels, SKU-0327 and SKU-0471 Greek Yogurt). In Approvals, filter to WH-01: the first three share one truck from WH-08; SKU-0471 has no suggestion because purchase orders from Jan 16 already cover it. Then pick **Inventory** and drop [`docs/demo/inventory-2026-01-03-wh01-restock-2-bad-rows.csv`](demo/inventory-2026-01-03-wh01-restock-2-bad-rows.csv): 44 rows load and 2 are quarantined (negative stock, unknown warehouse). **Say:** a delivery reached WH-01; the feed shows those four restocked, everything else unchanged. Click **Run optimization** on Overview. WH-01 now has **0 High**, those four are Low, and the WH-08 truck is gone from Approvals. The total stays at 35 High, because the cap gives the free slots to the next most urgent products elsewhere (WH-05, WH-06, WH-08). Checked against the Nov 28 data; if the data changes before the demo, rerun this check.

The rows stay loaded, so **don't rehearse the upload on AWS**: each upload, even a rejected one, uses up that date. Rehearse on the local stack. A second upload of the same file shows its rows as "Already loaded" and adds nothing. If Jan 3 gets used up before the demo, regenerate both files for the next day. After the inventory upload, the risk counts in step 4 below are slightly higher than the numbers quoted there.

### 3. Forecasting (1 min) — Overview, Forecast step

- **Show:** the Forecast step in the strip: weekly WAPE of 14.9%, against 22.5% for the seasonal-naive baseline, and "Passed gate". The model versions, and rolling back, are on the Admin page (sign in as `ada.admin`).
- **Say:** one global XGBoost model covers all 4,000 product-warehouse series. A model can only go live if it beats the baseline and stays under 25% error; Postgres enforces this, and rolling back means activating an older version.
- **Say:** a forecast run goes through RabbitMQ to a worker and writes 112,000 forecast rows in about 20 seconds.

### 4. Risk and recommendations (1.5 min) — Risks, then Supply map

- **Show:** Risks filtered to one warehouse. The bar in each row is days of stock left; the dark tick is the supplier lead time, so a red bar runs out before a reorder could arrive. Click a column header to sort.
- **Show:** open one high-risk item. "When does it run out?" projects stock day by day from the forecast, with and without the suggested truck or reorder, and the suggestion itself can be approved right there.
- **Show:** Supply map with pending transfers between warehouses.
- **Say:** the optimizer checked 3,960 product–warehouse cells. 610 run out before the supplier could deliver; the 35 most urgent stay **High** and each gets a suggestion, and the rest show as **Medium** without one, so planners get a short list (the `high_risk_limit` setting). It suggests a transfer when another warehouse has spare stock and can deliver faster than the supplier, otherwise a reorder. In this run every one of the 35 could be covered by a transfer: 24 transfers on 17 trucks, no reorders.
- **Expect the question about the red "Already out" chip** (it is on most cards). Each card counts from the run's "today": a product projected to run out on or before today shows "already out, truck refills Jan 6"; one that runs out later but before the truck lands shows "Arrives after stockout" and by how many days. Either way the transfer is the fastest way back in stock: a transfer is only suggested when it beats the supplier.

### 5. Approval workflow (2 min) — Approvals

1. As `pat.planner`, approve an order **under $10,000**. The toast says a draft order was created (`DPO-…` or `DTO-…`). Transfers on the same route share a truck (`TRK-…`); untick a product to approve only part of a truck, and the rest waits on a new truck. Rejecting asks for a reason, which goes to the audit log.
   - A red **Arrives after stockout** chip means the delivery lands after the product runs out. Be ready to say why it is still suggested: it is the fastest option, so it shortens the gap.
2. Still as the planner, open an order **over $10,000**. The button says **Endorse for manager**, not Approve. Endorse it.
3. In the private window, sign in as `max.manager`, open **Needs manager**, and approve it.
4. Open **Orders**: both draft orders are there.

- **Say:** the limit is enforced by the API, not just the UI. The person who endorses an order can't also give it final approval, and admins can't approve at all.
- **Say:** every approval needs the record's current version (`If-Match`), so two people can't approve over each other's changes, and every POST needs an `Idempotency-Key`, so a double-click doesn't create two orders.

### 6. Audit and security (45 s) — Audit, as `max.manager`

- **Show:** the audit entries for the approvals you just made.
- **Say:** the audit log is append-only. The API's own database role is denied UPDATE and DELETE on it.
- **Show (optional):** sign in as `vic.viewer` and open `/admin`: "Not available for your role".

### 7. Monitoring (1 min) — Grafana tab

- **Show:** API latency and error rate, the forecast circuit breaker, queue depth, ETL loaded against quarantined, and model WAPE against the baseline.
- **Optional live moment:** stop the forecast worker, request two forecast runs, and watch `forecast.jobs` rise with 0 consumers; start it again and watch the queue drain.
  - Local: `docker compose stop forecast-worker` and `docker compose start forecast-worker`.
  - AWS: set the `forecast-worker` service's desired count to 0, then back to 1.

### 8. Close (30 s)

> CI runs lint, unit and integration tests, migration checks and security scans (including the CISA Known Exploited Vulnerabilities list and Trivy image scans) on every pull request. The whole system runs from one Compose file locally, or from Terraform on AWS.

## After the demo

- AWS: `infra/aws/scripts/pause.sh` stops the services but keeps the data. `infra/aws/scripts/destroy.sh` deletes everything, so nothing more is billed.
- Local: `docker compose down`.

## If something goes wrong

| Problem | What to do |
|---|---|
| Sign-in loops or fails | Use a fresh private window. On AWS, check that the Keycloak service is healthy. |
| Approvals inbox is empty | Run an optimization as `pat.planner` (Overview, or `POST /api/v1/optimization-runs`). |
| AWS stack is down | Switch to the local stack at `https://localhost`. It runs the same code with the same data. |
| A page shows an error | Refresh once, then show the same step in Swagger. |

**Don't run the disruption evaluation live.** It takes about 80 seconds and, on AWS, runs past CloudFront's 60-second limit. Show its last result on the Admin page instead.

## Likely questions

- **Why one global model instead of one per product?** It shares patterns across categories and handles short histories; 4,000 separate models would be weaker and slower (ADR 0005).
- **How do you know the ETL is correct?** The generator writes an answer key of every planted defect, and the quality-gate view joins against it (ADR 0001).
- **What stops a planner from approving a $50k order?** The API checks the limit and the role on every approval, and the second approver must be a different person (ADR 0006).
- **What would you do next?** Use the ML forecast in the disruption evaluation (today it catches supply-side disruptions but not demand spikes), make the evaluation a background job, and move RabbitMQ to Amazon MQ.
