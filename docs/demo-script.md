# Demo script

A 7 to 8 minute walkthrough of the full flow: data in, forecast, risk, recommendation, approval, truck order tracking, audit and monitoring. On 2026-11-29 the network became two-tier: suppliers deliver to **6 regional hubs** (North: Chicago, East: New York, South: Atlanta, West: Los Angeles, Central: Dallas, Northwest: Seattle), and each hub trucks stock to the **5 stores** in its region, 30 stores in all ([ADR 0008](adr/0008-hubs-and-stores.md)). The feeds run from Dec 1, 2023 to **Nov 30, 2026**, so on demo day the app's "today" is yesterday. The numbers below were checked on the local stack after that reload.

`DEMO_URL` is `https://localhost` for the local stack, or the CloudFront URL when the AWS stack is up.

## Before the demo (30 minutes ahead)

1. Start the stack and wait until every service is healthy:
   - Local: `docker compose up -d --build`, then `docker compose ps`.
   - AWS, if the stack is paused: `aws login --region us-east-2`, then `infra/aws/scripts/resume.sh` (about 5 minutes). Sign-in works a few minutes after that, once Keycloak has set the demo passwords. A first deploy is in [infra/aws/README.md](../infra/aws/README.md).
2. Make sure the data is loaded and a model is active. Overview should show about 17.4M rows loaded and an active model.
3. Run one optimization as `pat.planner` **on demo morning** so the inbox is fresh: about 30 trucks, one per store from its own hub, each with up to about 10 products, every one landing on or before the day its products run out. Two kinds of line share a store's truck: the store's high-risk products (only the 35 most urgent products are High, because the `high_risk_limit` setting is 35 in Admin), and its routine restock, up to 8 products that would run out before a later truck could land. It must be run that day: the optimizer plans each truck from the day it can leave (today, or the data's last day if later), and cards count arrivals from today, so a run from an earlier day shows trucks a day late.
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

> A retailer sells 200 products in 30 stores. Suppliers deliver to 6 regional hubs, and each hub restocks the stores in its region by truck. Daily ERP feeds come in from all 36 locations. Planners need to know where stock will run out or pile up, and what to do about it, with controls on who can spend money.

### 2. Data platform (1 min) — signed in as `pat.planner`, Overview page

- **Show:** the five-step strip across the top of Overview (Feeds → Quality → Risk → Approvals → Orders). It is the story of the whole demo on one line; each step opens its page.
- **Show:** the Feeds step (about 17.4M rows loaded) and the Quality step (about 145k rows quarantined). Rehearsal uploads add a few rows to both, so don't quote exact counts from the screen.
- **Say:** the generator plants 144,530 known defects in three years of feeds. The ETL quarantined all 144,530 with the expected reason and missed none, checked by `eval.v_quality_gate_check`.
- **Say:** the feeds include the hub-to-store trucks: about 1,300 a day, each an order with a source hub instead of a supplier.
- **Say:** loads are idempotent. Re-running a day doesn't duplicate rows, and bad files go to quarantine instead of stopping the pipeline.

**Live quality gate (1 min, optional), as `ada.admin` on Admin → Upload a feed.** Check that the feed date says **2026-12-01** for every upload: the page suggests the day after the newest feed, so after the first inventory upload it suggests Dec 2. With any other date every row fails "Date differs from the feed date" and the file is rejected; set the date and upload again.

1. Pick **Sales** and drop [`docs/demo/sales-2026-12-01-3-bad-rows.csv`](demo/sales-2026-12-01-3-bad-rows.csv). The preview shows the first 10 rows and that the columns match.
2. Click **Upload and check**. The result reads "3 of 60 rows quarantined, 57 loaded", with one row each for a missing product, a negative quantity and an unknown store (`ST-99`). The good rows are Phoenix store sales for Dec 1.
3. **Say:** these are the same checks, quarantine tables and 5% rule as the nightly ETL. If more than 3 of these 60 rows were bad, the whole file would be rejected. The upload is recorded in the audit log, with counts but not row contents.
4. **Risk goes up: the Phoenix store runs low.** Before uploading, open Risks, filter to **ST-18 · Phoenix**, and search SKU-0157, SKU-0146 and SKU-0039: all three are **Low**, and Approvals (filter to ST-18) shows no truck for Phoenix yet. Pick **Inventory**, set the date to **2026-12-01**, and drop [`docs/demo/inventory-2026-12-01-phoenix-store-stock-drop.csv`](demo/inventory-2026-12-01-phoenix-store-stock-drop.csv): 3 rows load. **Say:** the Phoenix store's count came in far lower than expected for three fast sellers (Sparkling Water Lime, Honey Granola Bites, Greek Yogurt), about a day and a half of sales left. Click **Run optimization** on Overview. All three are now **High**, each projected to run out Dec 3. Approvals (filter to ST-18) shows one truck, **Restock from hub · Los Angeles → Phoenix**, 2 days away, arriving **Dec 3**, on time: the three products (288, 276 and 240 units) plus Phoenix's routine restock, 11 products on one truck. **Say:** the store's own hub sends it, on the store's one truck for the day.
5. **Risk goes down: the Seattle hub gets an expedited delivery.** Filter Risks to **HUB-NW · Seattle**: about 5 High and 15 Medium, products waiting on late supplier deliveries (Seattle takes ocean freight from China). Back on Admin, pick **Inventory**, set the date to **2026-12-01** again (the page now suggests Dec 2), and drop [`docs/demo/inventory-2026-12-01-seattle-hub-delivery-2-bad-rows.csv`](demo/inventory-2026-12-01-seattle-hub-delivery-2-bad-rows.csv): 45 rows load and 2 are quarantined (negative stock, unknown location `HUB-X`). **Say:** an expedited delivery brought two weeks of stock for the 45 Seattle hub products that were lowest. Click **Run optimization**. HUB-NW drops to about **1 High and 1 Medium**, and its stores' trucks (Portland, Kennewick, Spokane, Eugene, Boise) can now carry more.

Both inventory files were checked on the local stack on Nov 29, with the optimizer planning from Dec 1 as it will on demo day: every truck in both runs lands on or before the stockout. They were built from the local stack's Nov 30 numbers; after the AWS reload, check them against AWS's own numbers (same seed, so they should match) before the demo.

The rows stay loaded, so **don't rehearse the upload on AWS**: each upload uses up that date. Rehearse on the local stack. A second upload of the same file shows its rows as "Already loaded" and adds nothing. A clean copy of the local database from before the uploads is in `272-supply-chain-ai-backup-8wh/supplychain-6hubs-clean-2026-11-30.dump` (restore it with `pg_restore --clean`) to rehearse again.

### 3. Forecasting (1 min) — Admin, Forecast models

- **Show:** the Forecast models table on the Admin page (sign in as `ada.admin`): the active model's weekly WAPE of 14.6% against 19.4% for the seasonal-naive baseline, and "Passed" in the Gate column. That is about 85% weekly accuracy. Older versions can be rolled back from the same table.
- **Say:** one global XGBoost model covers all 6,000 product-store series (200 products at 30 stores). A hub's forecast is the sum of its stores', which is smoother, so a hub needs less safety stock than its five stores would on their own. A model can only go live if it beats the baseline and stays under 25% error; Postgres enforces this, and rolling back means activating an older version.
- **Say:** a forecast run goes through RabbitMQ to a worker and writes 168,000 forecast rows in about 20 seconds.

### 4. Risk and recommendations (1.5 min) — Risks, then Supply map

- **Show:** Risks filtered to one location (the filter lists the hubs, then each region's stores). The bar in each row is days of stock left; the dark tick is the lead time (for a store, the 2-day truck from its hub; for a hub, its supplier), so a red bar runs out before a resupply could arrive. Click a column header to sort.
- **Show:** open one high-risk item. "When does it run out?" projects stock day by day from the forecast, with and without the suggested truck, and the suggestion itself can be approved right there. For a hub, the chart is the total of its five stores' sales.
- **Show:** Supply map: the five hub rings, the 25 store dots joined to their hub, and the pending trucks.
- **Say:** the optimizer checked about 7,100 product–location cells. About 260 run out before resupply could land; up to the 35 most urgent ones that a truck can still save stay **High**, and every High one gets a truck, stores first, because a store shelf is where a customer finds it empty; the rest show as **Medium** (the `high_risk_limit` setting caps the list). The rules: a store is restocked by its own hub, on one truck a day carrying its urgent products and its routine restock; a hub only helps a neighbor within three truck days (no coast-to-coast trucks), and only with stock above its own reorder point; the app suggests trucks only, and supplier buying stays with the normal buying cycle. Hubs keep a bigger buffer than stores, so most High products are at stores.
- **Expect the question: why does every store get a truck?** A store holds a day or two of safety stock and restocks every few days, so on any day most stores have a few products that would run out before tomorrow's truck. The planner groups them into one truck per store, at most 8 routine products plus anything urgent.
- **Expect the question: what about products that run out tomorrow?** A product that runs out before any truck can arrive (even its own hub is 2 days away) gets no truck, because it would land after the shelf is empty; it stays **Medium** on the Risks page, for an expedited order. A suggestion is only made when it prevents the stockout.

### 5. Approval workflow (2 min) — Approvals

1. As `pat.planner`, approve an order **under $10,000**: store trucks carry double the top-up and are worth about $40–90k (median about $56k), so untick products until the card's **Ticked** total is under $10,000 and approve just those (the rest stay waiting on their own truck), or pick a small truck. The toast says a draft order was created (`DTO-…`). Transfers on the same route share a truck (`TRK-…`); untick a product to approve only part of a truck, and the rest waits on a new truck. Rejecting asks for a reason, which goes to the audit log.
   - No truck card should show the red **Arrives after stockout** chip. If one does, the optimization was run on an earlier day; run it again.
   - The arrival on a card is "if approved today": the truck or supplier days are counted from the day you click Approve, and the draft order keeps that date.
2. Still as the planner, open an order **over $10,000**. The button says **Endorse for manager**, not Approve. Endorse it.
3. In the private window, sign in as `max.manager`, open **Waiting for manager** (only endorsed trucks are there), and approve it.
4. Open **Orders** (Truck orders): the approved truck is on top as **Not started**, with its truck id, route, miles and days. Below it are last week's trucks: three **On the way** (left Nov 30, arrive Dec 2) and five **Arrived**. Click **Mark on the way** on the new truck, then **Mark arrived**; each step goes to the audit log. **Say:** the status also moves forward by date on its own, so a truck reads On the way the day after approval and Arrived on its arrival date.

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

- **Why one global model instead of one per product?** It shares patterns across categories and handles short histories; 6,000 separate models would be weaker and slower (ADR 0005).
- **Why hubs and stores?** Suppliers deliver full loads to six hubs instead of 30 stores, and a hub's buffer covers its stores' combined demand, which swings less than each store's (risk pooling). Stores get short, cheap truck runs. Hub-to-hub trucks are for emergencies between neighbors only (ADR 0008).
- **How do you know the ETL is correct?** The generator writes an answer key of every planted defect, and the quality-gate view joins against it (ADR 0001).
- **What stops a planner from approving a $50k order?** The API checks the limit and the role on every approval, and the second approver must be a different person (ADR 0006).
- **What would you do next?** Use the ML forecast in the disruption evaluation (today it catches supply-side disruptions but not demand spikes), make the evaluation a background job, and move RabbitMQ to Amazon MQ.
