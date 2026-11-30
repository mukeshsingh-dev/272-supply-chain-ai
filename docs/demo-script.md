# Demo script

A 7 to 8 minute walkthrough of the full flow: data in, forecast, risk, recommendation, approval, purchase order, audit and monitoring. Every step was run end to end on 2026-11-26. On 2026-11-28 the feeds were regenerated to run from Dec 1, 2023 to **Nov 30, 2026**, so on demo day the app's "today" is yesterday; the numbers below were checked on the local stack and on AWS after both were reloaded that day.

`DEMO_URL` is `https://localhost` for the local stack, or the CloudFront URL when the AWS stack is up.

## Before the demo (30 minutes ahead)

1. Start the stack and wait until every service is healthy:
   - Local: `docker compose up -d --build`, then `docker compose ps`.
   - AWS, if the stack is paused: `aws login --region us-east-2`, then `infra/aws/scripts/resume.sh` (about 5 minutes). Sign-in works a few minutes after that, once Keycloak has set the demo passwords. A first deploy is in [infra/aws/README.md](../infra/aws/README.md).
2. Make sure the data is loaded and a model is active. Overview should show about 9.7M rows loaded and an active model.
3. Run one optimization as `pat.planner` **on demo morning** so the inbox is fresh: about 10 trucks (about 40 transfers), each landing on or before the day its products run out. Only the 35 most urgent products get a suggestion, because the `high_risk_limit` setting is 35 (Admin). It must be run that day: the optimizer plans each truck from the day it can leave (today, or the data's last day if later), and cards count arrivals from today, so a run from an earlier day shows trucks a day late.
   - After a data reload, check the Admin settings first: `safety_days` 0 and `high_risk_limit` 35. A fresh database starts at 7 and 0.
4. Open these tabs in one browser window:
   - `DEMO_URL` (dashboard, signed out)
   - `DEMO_URL/grafana/` (signed in as `admin`)
   - `DEMO_URL/swagger-ui.html`
5. Use a private window for the second user, so the two sessions don't share cookies.
6. All four demo users sign in with the same password, `admin321` (shown on the sign-in page). Pick the user in the sign-in page's dropdown; Keycloak's login form opens with that username filled in. The password comes from `DEMO_USER_PASSWORD`: locally in `.env`; on AWS, `demo_user_password` in `terraform.tfvars`, stored in Secrets Manager:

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
| `ada.admin` | Admin | Feed uploads, models, settings; cannot approve |

## The walkthrough

### 1. The problem (30 s)

> A retailer with 500 products in 8 warehouses gets daily ERP feeds. Planners need to know where stock will run out or pile up, and what to do about it, with controls on who can spend money.

### 2. Data platform (1 min) — signed in as `pat.planner`, Overview page

- **Show:** the five-step strip across the top of Overview (Feeds → Quality → Risk → Approvals → Orders). It is the story of the whole demo on one line; each step opens its page.
- **Show:** the Feeds step (about 9.7M rows loaded) and the Quality step (about 87.6k rows quarantined). Rehearsal uploads on Nov 28 added a few rows to both, so don't quote exact counts from the screen.
- **Say:** the generator plants 87,602 known defects in three years of feeds. The ETL quarantined all 87,602 with the expected reason and missed none, checked by `eval.v_quality_gate_check`.
- **Say:** loads are idempotent. Re-running a day doesn't duplicate rows, and bad files go to quarantine instead of stopping the pipeline.

**Live quality gate (1 min, optional), as `ada.admin` on Admin → Upload a feed.** Check that the feed date says **2026-12-01** for every upload: the page suggests the day after the newest feed, so after the first inventory upload it suggests Dec 2. With any other date every row fails "Date differs from the feed date" and the file is rejected; set the date and upload again.

1. Pick **Sales** and drop [`docs/demo/sales-2026-12-01-3-bad-rows.csv`](demo/sales-2026-12-01-3-bad-rows.csv). The preview shows the first 10 rows and that the columns match.
2. Click **Upload and check**. The result reads "3 of 60 rows quarantined, 57 loaded", with one row each for a missing product, a sale ID used twice and a date that isn't the feed date.
3. **Say:** these are the same checks, quarantine tables and 5% rule as the nightly ETL. If more than 3 of these 60 rows were bad, the whole file would be rejected. The upload is recorded in the audit log, with counts but not row contents.
4. **Risk goes up: a low stock count at Phoenix.** Before uploading, open Risks and search SKU-0241, SKU-0125 and SKU-0483 at WH-08: all three are **Low**. Pick **Inventory**, set the date to **2026-12-01**, and drop [`docs/demo/inventory-2026-12-01-wh08-stock-drop.csv`](demo/inventory-2026-12-01-wh08-stock-drop.csv): 3 rows load. **Say:** the Phoenix count came in far lower than expected for three fast sellers (Sparkling Water Lime, Laundry Pods, Greek Yogurt), about a day and a half of sales left. Click **Run optimization** on Overview. All three are now **High**, each projected to run out Dec 3, and Approvals (filter to WH-08) shows a truck from WH-01 Los Angeles, 2 days away, arriving **Dec 3**, on time: about 306, 217 and 189 units. The total stays at 35 High: the cap makes room by dropping the least urgent ones.
5. **Risk goes down: Los Angeles gets its delivery.** Filter Risks to WH-01 and Risk to High: about a dozen products, with trucks from Phoenix in Approvals. Back on Admin, pick **Inventory**, set the date to **2026-12-01** again (the page now suggests Dec 2), and drop [`docs/demo/inventory-2026-12-01-wh01-restock-2-bad-rows.csv`](demo/inventory-2026-12-01-wh01-restock-2-bad-rows.csv): 65 rows load and 2 are quarantined (negative stock, unknown warehouse WH-99). **Say:** a delivery restocked the 65 Los Angeles products that were due to run out this week. Click **Run optimization**. WH-01 now has **0 High** (13 → 0 on the local stack), its Medium count falls by about 40, and its trucks are gone from Approvals. The total stays at 35 High: the free slots go to the next most urgent products a truck can still save, many of them at Phoenix, which Los Angeles can now supply. The three Phoenix products from step 4 stay High.

Both inventory files were checked on the local stack on Nov 28, with the optimizer planning from Dec 1 as it will on demo day: every truck in both runs lands on or before the stockout. They were built from the AWS stack's own Nov 30 numbers. If the data changes before the demo, rebuild and recheck them.

The rows stay loaded, so **don't rehearse the upload on AWS**: each upload, even a rejected one, uses up that date. Rehearse on the local stack. A second upload of the same file shows its rows as "Already loaded" and adds nothing. If Dec 1 gets used up before the demo, regenerate both files for the next day. After the inventory upload, the risk counts in step 4 below are slightly higher than the numbers quoted there.

### 3. Forecasting (1 min) — Admin, Forecast models

- **Show:** the Forecast models table on the Admin page (sign in as `ada.admin`): the active model's weekly WAPE of 14.9% (15.0% on the local stack) against 22.5% for the seasonal-naive baseline, and "Passed" in the Gate column. That is about 85% weekly accuracy. Older versions can be rolled back from the same table.
- **Say:** one global XGBoost model covers all 4,000 product-warehouse series. A model can only go live if it beats the baseline and stays under 25% error; Postgres enforces this, and rolling back means activating an older version.
- **Say:** a forecast run goes through RabbitMQ to a worker and writes 112,000 forecast rows in about 20 seconds.

### 4. Risk and recommendations (1.5 min) — Risks, then Supply map

- **Show:** Risks filtered to one warehouse. The bar in each row is days of stock left; the dark tick is the supplier lead time, so a red bar runs out before a reorder could arrive. Click a column header to sort.
- **Show:** open one high-risk item. "When does it run out?" projects stock day by day from the forecast, with and without the suggested truck or reorder, and the suggestion itself can be approved right there.
- **Show:** Supply map with pending transfers between warehouses.
- **Say:** the optimizer checked 3,960 product–warehouse cells. 1,254 run out before the supplier could deliver (the data ends just after Black Friday, going into December); the 35 most urgent ones that a truck can still save stay **High** and each gets a suggestion, and the rest show as **Medium** without one, so planners get a short list (the `high_risk_limit` setting). It suggests a transfer only from a warehouse whose truck lands on or before the stockout, otherwise a reorder. In this run every High product is covered by an on-time truck: about 40 transfers on about 10 trucks, no reorders.
- **Expect the question: what about products that run out tomorrow?** About 570 products are projected to run out Dec 1 or 2, sooner than any truck can arrive (the fastest route, Phoenix to Los Angeles, takes 2 days). A transfer would land after the shelf is empty, so the optimizer doesn't suggest one; they stay **Medium** on the Risks page, for an expedited supplier order. A suggestion is only made when it prevents the stockout.

### 5. Approval workflow (2 min) — Approvals

1. As `pat.planner`, approve an order **under $10,000**. The toast says a draft order was created (`DPO-…` or `DTO-…`). Transfers on the same route share a truck (`TRK-…`); untick a product to approve only part of a truck, and the rest waits on a new truck. Rejecting asks for a reason, which goes to the audit log.
   - No card should show the red **Arrives after stockout** chip. If one does, the optimization was run on an earlier day; run it again.
   - The arrival on a card is "if approved today": the truck or supplier days are counted from the day you click Approve, and the draft order keeps that date.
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

## Likely questions

- **Why one global model instead of one per product?** It shares patterns across categories and handles short histories; 4,000 separate models would be weaker and slower (ADR 0005).
- **How do you know the ETL is correct?** The generator writes an answer key of every planted defect, and the quality-gate view joins against it (ADR 0001).
- **What stops a planner from approving a $50k order?** The API checks the limit and the role on every approval, and the second approver must be a different person (ADR 0006).
- **What would you do next?** Use the ML forecast in the disruption evaluation (today it catches supply-side disruptions but not demand spikes), make the evaluation a background job, and move RabbitMQ to Amazon MQ.
