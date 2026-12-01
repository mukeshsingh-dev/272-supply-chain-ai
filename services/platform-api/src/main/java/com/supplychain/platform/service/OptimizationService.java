package com.supplychain.platform.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.supplychain.platform.alerts.RiskAlert;
import com.supplychain.platform.alerts.RiskAlertsRaised;
import com.supplychain.platform.api.Actor;
import com.supplychain.platform.api.ApiException;
import com.supplychain.platform.risk.RiskEngine;
import com.supplychain.platform.risk.TransferPlanner;
import java.sql.Array;
import java.sql.SQLException;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.context.event.EventListener;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class OptimizationService {
    private static final Logger log = LoggerFactory.getLogger(OptimizationService.class);

    private final JdbcClient jdbc;
    private final JdbcTemplate jdbcTemplate;
    private final AuditService audit;
    private final ObjectMapper objectMapper;
    private final ApplicationEventPublisher events;
    private final java.time.Clock clock;
    private final TransactionTemplate transactions;
    private final ExecutorService executor =
            Executors.newSingleThreadExecutor(Thread.ofVirtual().name("optimization").factory());

    public OptimizationService(
            JdbcClient jdbc,
            JdbcTemplate jdbcTemplate,
            AuditService audit,
            ObjectMapper objectMapper,
            ApplicationEventPublisher events,
            java.time.Clock clock,
            PlatformTransactionManager transactionManager) {
        this.jdbc = jdbc;
        this.jdbcTemplate = jdbcTemplate;
        this.audit = audit;
        this.objectMapper = objectMapper;
        this.events = events;
        this.clock = clock;
        this.transactions = new TransactionTemplate(transactionManager);
    }

    @EventListener(ApplicationReadyEvent.class)
    public void failInterruptedRuns() {
        jdbc.sql("""
                UPDATE app.optimization_run
                SET status = 'FAILED', finished_at = now(), error = 'interrupted by a platform restart'
                WHERE status = 'RUNNING'
                """)
                .update();
    }

    @PreDestroy
    public void stop() {
        executor.shutdownNow();
    }

    public Map<String, Object> start() {
        ForecastRun forecast = latestForecast();
        RunContext run = new RunContext(UUID.randomUUID(), forecast, Actor.current(), audit.currentRequestId());
        try {
            jdbc.sql("""
                    INSERT INTO app.optimization_run (run_id, model_version, status, requested_by, finished_at)
                    VALUES (:runId, :modelVersion, 'RUNNING', :actor, NULL)
                    """)
                    .param("runId", run.runId())
                    .param("modelVersion", forecast.modelVersion())
                    .param("actor", run.actor().username())
                    .update();
        } catch (DuplicateKeyException exception) {
            throw ApiException.conflict("an optimization run is already in progress; wait for it to finish");
        }
        executor.execute(() -> execute(run));
        return status(run.runId());
    }

    public Map<String, Object> status(UUID runId) {
        return jdbc.sql("""
                SELECT run_id, status, requested_by, started_at, finished_at, result::text AS result, error
                FROM app.optimization_run WHERE run_id = :runId
                """)
                .param("runId", runId)
                .query((rs, row) -> {
                    String status = rs.getString("status");
                    Map<String, Object> value = new LinkedHashMap<>();
                    value.put("runId", rs.getObject("run_id", UUID.class));
                    value.put("status", status);
                    value.put("requestedBy", rs.getString("requested_by"));
                    value.put("startedAt", rs.getObject("started_at"));
                    value.put("finishedAt", rs.getObject("finished_at"));
                    value.put("result", "SUCCEEDED".equals(status) ? readJson(rs.getString("result")) : null);
                    value.put("error", rs.getString("error"));
                    return value;
                })
                .optional()
                .orElseThrow(() -> ApiException.notFound("optimization run " + runId + " was not found"));
    }

    private void execute(RunContext run) {
        try {
            transactions.executeWithoutResult(status -> optimize(run));
        } catch (RuntimeException exception) {
            log.error("optimization run {} failed", run.runId(), exception);
            String error = exception instanceof ApiException
                    ? exception.getMessage()
                    : "the optimization run failed; the platform log has the details";
            jdbc.sql("""
                    UPDATE app.optimization_run SET status = 'FAILED', finished_at = now(), error = :error
                    WHERE run_id = :runId
                    """)
                    .param("error", error)
                    .param("runId", run.runId())
                    .update();
        }
    }

    private void optimize(RunContext run) {
        ForecastRun forecast = run.forecast();
        List<Cell> cells = loadCells();
        if (cells.isEmpty()) {
            throw ApiException.conflict("no inventory and demand cells are available for optimization");
        }
        LocalDate asOfDate = cells.stream().map(Cell::asOfDate).max(LocalDate::compareTo).orElseThrow();
        // A truck can leave no earlier than today or the data's date, whichever is later; the inbox counts
        // arrivals from the same day, so a suggestion that is on time here is on time on the card.
        LocalDate today = LocalDate.now(clock);
        LocalDate dispatchDate = today.isAfter(asOfDate) ? today : asOfDate;
        double safetyDays = setting("safety_days", 7);
        int overstockDays = (int) setting("overstock_days", 90);
        double freightRate = setting("freight_cost_per_mile", 1.25);
        int highRiskLimit = (int) setting("high_risk_limit", 0);
        Map<CellKey, EvaluatedCell> evaluated = new LinkedHashMap<>();
        long high = 0;
        long medium = 0;
        long overstocked = 0;
        for (Cell cell : cells) {
            RiskEngine.Assessment assessment = RiskEngine.assess(new RiskEngine.Input(
                    cell.asOfDate(),
                    cell.onHand(),
                    cell.arrivals(),
                    cell.forecastDemand(),
                    cell.meanDailyDemand(),
                    cell.sdDailyDemand(),
                    cell.leadTimeDays(),
                    cell.leadTimeSdDays(),
                    cell.casePack(),
                    cell.shelfLifeDays(),
                    (int) safetyDays,
                    overstockDays,
                    1.65,
                    cell.isHub() ? HUB_REVIEW_DAYS : STORE_REVIEW_DAYS));
            evaluated.put(new CellKey(cell.sku(), cell.warehouseId()), new EvaluatedCell(cell, assessment));
        }
        if (highRiskLimit > 0) {
            limitHighRisks(evaluated, highRiskLimit, dispatchDate, freightRate);
        }
        UUID runId = run.runId();
        String actor = run.actor().username();

        int superseded = supersedePendingRecommendations(run);
        List<String> recommendedLevels = highRiskLimit > 0 ? List.of("HIGH") : List.of("HIGH", "MEDIUM");
        List<NewRecommendation> recommendations =
                buildRecommendations(runId, evaluated, freightRate, dispatchDate, recommendedLevels);
        insertRecommendations(recommendations);
        if (highRiskLimit > 0) {
            // Whatever the ranking guessed, High is only kept where a card was actually planned.
            demoteHighWithoutCard(evaluated, recommendations);
        }
        for (EvaluatedCell result : evaluated.values()) {
            RiskEngine.Assessment assessment = result.assessment();
            if ("HIGH".equals(assessment.riskLevel())) {
                high++;
            } else if ("MEDIUM".equals(assessment.riskLevel())) {
                medium++;
            }
            if (assessment.overstocked()) {
                overstocked++;
            }
        }

        jdbcTemplate.batchUpdate("""
                INSERT INTO app.risk_assessment
                    (run_id, sku, warehouse_id, as_of_date, on_hand, on_order, mean_daily_demand,
                     sd_daily_demand, lead_time_days, days_of_cover, projected_stockout_date,
                     risk_level, overstocked, safety_stock, reorder_point)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, evaluated.values(), 500, (statement, value) -> {
            Cell cell = value.cell();
            RiskEngine.Assessment assessment = value.assessment();
            statement.setObject(1, runId);
            statement.setString(2, cell.sku());
            statement.setString(3, cell.warehouseId());
            statement.setObject(4, cell.asOfDate());
            statement.setInt(5, cell.onHand());
            statement.setInt(6, cell.onOrder());
            statement.setDouble(7, cell.meanDailyDemand());
            statement.setDouble(8, cell.sdDailyDemand());
            statement.setDouble(9, cell.leadTimeDays());
            if (assessment.daysOfCover() == null) {
                statement.setNull(10, java.sql.Types.DOUBLE);
            } else {
                statement.setDouble(10, assessment.daysOfCover());
            }
            statement.setObject(11, assessment.projectedStockoutDate());
            statement.setString(12, assessment.riskLevel());
            statement.setBoolean(13, assessment.overstocked());
            statement.setInt(14, assessment.safetyStock());
            statement.setInt(15, assessment.reorderPoint());
        });
        long reorders = recommendations.stream().filter(value -> "REORDER".equals(value.kind())).count();
        long transfers = recommendations.stream().filter(value -> "TRANSFER".equals(value.kind())).count();
        Map<String, Object> summary = Map.of(
                "runId", runId,
                "asOfDate", asOfDate.toString(),
                "modelVersion", forecast.modelVersion(),
                "cells", cells.size(),
                "high", high,
                "medium", medium,
                "overstocked", overstocked,
                "reorders", reorders,
                "transfers", transfers,
                "superseded", superseded);
        jdbc.sql("""
                UPDATE app.optimization_run
                SET status = 'SUCCEEDED', as_of_date = :asOfDate, model_version = :modelVersion,
                    result = CAST(:result AS jsonb), finished_at = clock_timestamp()
                WHERE run_id = :runId
                """)
                .param("asOfDate", asOfDate)
                .param("modelVersion", forecast.modelVersion())
                .param("result", writeJson(summary))
                .param("runId", runId)
                .update();
        audit.record(run.actor(), run.requestId(), "OPTIMIZATION_RUN", "optimization_run", runId.toString(), null, summary);
        events.publishEvent(new RiskAlertsRaised(runId, asOfDate, forecast.modelVersion(), actor, highRiskAlerts(evaluated)));
    }

    private static List<RiskAlert> highRiskAlerts(Map<CellKey, EvaluatedCell> evaluated) {
        return evaluated.values().stream()
                .filter(value -> "HIGH".equals(value.assessment().riskLevel()))
                .map(value -> new RiskAlert(
                        value.cell().sku(),
                        value.cell().warehouseId(),
                        value.cell().productName(),
                        value.cell().category(),
                        value.cell().onHand(),
                        value.cell().onOrder(),
                        value.assessment().daysOfCover(),
                        value.assessment().projectedStockoutDate(),
                        value.assessment().recommendedQuantity()))
                .toList();
    }

    private ForecastRun latestForecast() {
        return jdbc.sql("""
                SELECT run_id, model_version FROM ml.forecast_run
                WHERE status = 'SUCCEEDED'
                ORDER BY finished_at DESC NULLS LAST, requested_at DESC
                LIMIT 1
                """)
                .query((rs, row) -> new ForecastRun(rs.getObject("run_id", UUID.class), rs.getString("model_version")))
                .optional()
                .orElseThrow(() -> ApiException.conflict("a SUCCEEDED forecast run is required before optimization"));
    }

    private List<Cell> loadCells() {
        // Stores sell; a hub's demand and forecast are the sums over the stores it restocks, so its safety
        // stock comes from the pooled (smoother) demand. Stores are resupplied by truck from their hub, so a
        // store's lead time is the truck ride; a hub's is its supplier's.
        List<Cell> cells = jdbc.sql("""
                WITH latest_inventory AS (
                    SELECT latest.feed_date, p.sku, w.warehouse_id, latest.on_hand, latest.on_order
                    FROM core.dim_product p
                    CROSS JOIN core.dim_warehouse w
                    CROSS JOIN LATERAL (
                        SELECT i.feed_date, i.on_hand, i.on_order
                        FROM core.fact_inventory_daily i
                        WHERE i.sku = p.sku AND i.warehouse_id = w.warehouse_id
                        ORDER BY i.feed_date DESC
                        LIMIT 1
                    ) latest
                ),
                last_date AS (
                    SELECT max(feed_date) AS as_of_date FROM latest_inventory
                ),
                daily AS (
                    SELECT s.sku, s.warehouse_id, s.feed_date, s.units_sold
                    FROM core.fact_sales_daily s CROSS JOIN last_date d
                    WHERE s.feed_date > d.as_of_date - 90 AND s.feed_date <= d.as_of_date
                ),
                demand AS (
                    SELECT sku, warehouse_id,
                        avg(units_sold)::double precision AS mean_demand,
                        COALESCE(stddev_samp(units_sold), 0)::double precision AS sd_demand
                    FROM daily GROUP BY sku, warehouse_id
                    UNION ALL
                    SELECT sku, hub_id,
                        avg(units)::double precision,
                        COALESCE(stddev_samp(units), 0)::double precision
                    FROM (
                        SELECT d.sku, w.hub_id, d.feed_date, sum(d.units_sold) AS units
                        FROM daily d JOIN core.dim_warehouse w USING (warehouse_id)
                        WHERE w.hub_id IS NOT NULL
                        GROUP BY d.sku, w.hub_id, d.feed_date
                    ) pooled
                    GROUP BY sku, hub_id
                ),
                forecast AS (
                    SELECT sku, warehouse_id, array_agg(yhat ORDER BY target_date) AS forecast_values
                    FROM ml.v_current_forecast
                    GROUP BY sku, warehouse_id
                    UNION ALL
                    SELECT sku, hub_id, array_agg(yhat ORDER BY target_date)
                    FROM (
                        SELECT f.sku, w.hub_id, f.target_date, sum(f.yhat) AS yhat
                        FROM ml.v_current_forecast f JOIN core.dim_warehouse w USING (warehouse_id)
                        WHERE w.hub_id IS NOT NULL
                        GROUP BY f.sku, w.hub_id, f.target_date
                    ) pooled
                    GROUP BY sku, hub_id
                ),
                -- Orders approved in the app against today's data are not in the feeds yet: count them as on
                -- the way to their destination, and take a transfer's units off its source, so a rerun does
                -- not suggest the same truck again.
                approved AS (
                    SELECT r.kind, r.sku, r.warehouse_id, r.source_warehouse_id, r.quantity, r.expected_arrival
                    FROM app.recommendation r
                    JOIN app.optimization_run o ON o.run_id = r.run_id
                    CROSS JOIN last_date d
                    WHERE r.status = 'APPROVED' AND o.as_of_date >= d.as_of_date
                ),
                committed AS (
                    SELECT sku, source_warehouse_id AS warehouse_id, sum(quantity) AS quantity
                    FROM approved WHERE kind = 'TRANSFER'
                    GROUP BY sku, source_warehouse_id
                ),
                open_orders AS (
                    SELECT sku, warehouse_id, array_agg(concat(eta, '|', quantity)::text) AS order_values
                    FROM (
                        SELECT sku, warehouse_id, COALESCE(eta, current_date) AS eta, quantity
                        FROM core.v_purchase_order
                        WHERE status <> 'RECEIVED'
                        UNION ALL
                        SELECT sku, warehouse_id, expected_arrival, quantity FROM approved
                    ) orders
                    GROUP BY sku, warehouse_id
                )
                SELECT i.feed_date AS as_of_date, i.sku, i.warehouse_id,
                    GREATEST(0, i.on_hand - COALESCE(c.quantity, 0)) AS on_hand, i.on_order,
                    COALESCE(d.mean_demand, 0)::double precision AS mean_demand,
                    COALESCE(d.sd_demand, 0)::double precision AS sd_demand,
                    COALESCE(s.lead_time_mean, 7)::double precision AS lead_time,
                    COALESCE(s.lead_time_sd, 0)::double precision AS lead_time_sd,
                    p.case_pack, p.unit_cost, p.supplier_id, p.product_name, p.category,
                    w.latitude, w.longitude, w.location_type, w.hub_id,
                    hub.latitude AS hub_latitude, hub.longitude AS hub_longitude,
                    COALESCE(f.forecast_values, ARRAY[]::double precision[]) AS forecast_values,
                    COALESCE(o.order_values, ARRAY[]::text[]) AS order_values,
                    NULL::integer AS shelf_life_days
                FROM latest_inventory i
                JOIN core.dim_product p ON p.sku = i.sku
                JOIN core.dim_supplier s ON s.supplier_id = p.supplier_id
                JOIN core.dim_warehouse w ON w.warehouse_id = i.warehouse_id
                LEFT JOIN core.dim_warehouse hub ON hub.warehouse_id = w.hub_id
                LEFT JOIN demand d ON d.sku = i.sku AND d.warehouse_id = i.warehouse_id
                LEFT JOIN forecast f ON f.sku = i.sku AND f.warehouse_id = i.warehouse_id
                LEFT JOIN open_orders o ON o.sku = i.sku AND o.warehouse_id = i.warehouse_id
                LEFT JOIN committed c ON c.sku = i.sku AND c.warehouse_id = i.warehouse_id
                ORDER BY i.sku, i.warehouse_id
                """)
                .query((rs, row) -> {
                    LocalDate asOfDate = rs.getObject("as_of_date", LocalDate.class);
                    boolean hub = "HUB".equals(rs.getString("location_type"));
                    double latitude = rs.getDouble("latitude");
                    double longitude = rs.getDouble("longitude");
                    double leadTime = hub
                            ? rs.getDouble("lead_time")
                            : truckDays(TransferPlanner.haversineMiles(
                                    latitude, longitude, rs.getDouble("hub_latitude"), rs.getDouble("hub_longitude")));
                    return new Cell(
                            asOfDate,
                            rs.getString("sku"),
                            rs.getString("warehouse_id"),
                            hub,
                            rs.getString("hub_id"),
                            rs.getInt("on_hand"),
                            rs.getInt("on_order"),
                            rs.getDouble("mean_demand"),
                            rs.getDouble("sd_demand"),
                            leadTime,
                            hub ? rs.getDouble("lead_time_sd") : 0,
                            rs.getInt("case_pack"),
                            rs.getObject("shelf_life_days", Integer.class),
                            rs.getBigDecimal("unit_cost"),
                            rs.getString("supplier_id"),
                            rs.getString("product_name"),
                            rs.getString("category"),
                            latitude,
                            longitude,
                            doubleArray(rs.getArray("forecast_values")),
                            parseArrivals(rs.getArray("order_values"), asOfDate));
                })
                .list();
        return cells;
    }

    private List<NewRecommendation> buildRecommendations(
            UUID runId,
            Map<CellKey, EvaluatedCell> cells,
            double freightRate,
            LocalDate dispatchDate,
            List<String> recommendedLevels) {
        List<NewRecommendation> result = new ArrayList<>();
        Map<String, List<EvaluatedCell>> bySku = cells.values().stream()
                .collect(java.util.stream.Collectors.groupingBy(value -> value.cell().sku()));
        // Units each hub has already promised in this run. A truck's load comes off its hub before the next
        // shortage is planned, so two trucks never promise the same units.
        Map<CellKey, Integer> promised = new java.util.HashMap<>();
        List<EvaluatedCell> targets = cells.values().stream()
                .filter(value -> value.assessment().recommendedQuantity() > 0
                        && recommendedLevels.contains(value.assessment().riskLevel()))
                .sorted(Comparator
                        .comparing((EvaluatedCell value) -> value.assessment().projectedStockoutDate(),
                                Comparator.nullsLast(Comparator.naturalOrder()))
                        .thenComparing(value -> value.cell().sku())
                        .thenComparing(value -> value.cell().warehouseId()))
                .toList();
        for (EvaluatedCell target : targets) {
            RiskEngine.Assessment assessment = target.assessment();
            Cell cell = target.cell();
            List<TransferPlanner.Transfer> transfers = TransferPlanner.plan(
                    cell.warehouseId(),
                    cell.latitude(),
                    cell.longitude(),
                    assessment.recommendedQuantity(),
                    truckMustBeat(cell),
                    freightRate,
                    hubSources(bySku, cell, promised),
                    transferDeadline(assessment, dispatchDate));
            for (TransferPlanner.Transfer transfer : transfers) {
                promised.merge(new CellKey(cell.sku(), transfer.sourceWarehouseId()), transfer.quantity(), Integer::sum);
                result.add(new NewRecommendation(
                        UUID.randomUUID(),
                        runId,
                        "TRANSFER",
                        cell.sku(),
                        cell.warehouseId(),
                        transfer.sourceWarehouseId(),
                        null,
                        transfer.quantity(),
                        cell.unitCost(),
                        transfer.freightCost(),
                        transfer.distanceMiles(),
                        transfer.transitDays(),
                        dispatchDate.plusDays(transfer.transitDays()),
                        assessment.riskLevel(),
                        transferReason(cell, transfer.sourceWarehouseId(), assessment.riskLevel()),
                        null));
            }
            // Trucks only: supplier buying is left to the normal buying cycle, so the app suggests no supplier
            // reorders. A hub no other hub can reach in time gets no card (and is not kept High).
        }
        result.addAll(routineStoreRestocks(runId, cells, bySku, promised, targets, freightRate, dispatchDate));
        return consolidateShipments(topUpStoreTrucks(result, cells, promised));
    }

    /** Most products on one routine store truck: the ones that run out soonest. */
    private static final int ROUTINE_LINES_PER_TRUCK = 8;

    /**
     * A store truck carries up to twice the risk engine's top-up, so the store is covered for about two review
     * periods and each card is a fuller truck. Every store first gets its normal amount; the extra comes only
     * from what the hub still has spare afterwards, so doubling one store never leaves another short.
     */
    private static final int STORE_TRUCK_MULTIPLIER = 2;

    private static List<NewRecommendation> topUpStoreTrucks(
            List<NewRecommendation> lines, Map<CellKey, EvaluatedCell> cells, Map<CellKey, Integer> promised) {
        List<NewRecommendation> result = new ArrayList<>(lines.size());
        for (NewRecommendation line : lines) {
            EvaluatedCell target = cells.get(new CellKey(line.sku(), line.warehouseId()));
            CellKey sourceKey = line.sourceWarehouseId() == null ? null : new CellKey(line.sku(), line.sourceWarehouseId());
            EvaluatedCell source = sourceKey == null ? null : cells.get(sourceKey);
            if (!"TRANSFER".equals(line.kind()) || target == null || target.cell().isHub() || source == null) {
                result.add(line);
                continue;
            }
            int left = spareFor(source, target.cell()) - promised.getOrDefault(sourceKey, 0);
            int extra = Math.min(line.quantity() * (STORE_TRUCK_MULTIPLIER - 1), Math.max(0, left));
            if (extra <= 0) {
                result.add(line);
                continue;
            }
            promised.merge(sourceKey, extra, Integer::sum);
            result.add(new NewRecommendation(line.id(), line.runId(), line.kind(), line.sku(), line.warehouseId(),
                    line.sourceWarehouseId(), line.supplierId(), line.quantity() + extra, line.unitCost(),
                    line.freightCost(), line.distanceMiles(), line.leadDays(), line.expectedArrival(),
                    line.riskLevel(), line.reason(), line.shipmentId()));
        }
        return result;
    }

    /**
     * The next delivery to each store: products that would run out by the day after this truck lands (when a
     * later truck would be too late) get a line from the store's own hub, if the hub can spare it, up to
     * {@link #ROUTINE_LINES_PER_TRUCK} per store, soonest stockout first. Lines to the same store share one
     * truck, so a planner approves one card per store. Products already covered by an urgent suggestion are
     * skipped.
     */
    private static List<NewRecommendation> routineStoreRestocks(
            UUID runId,
            Map<CellKey, EvaluatedCell> cells,
            Map<String, List<EvaluatedCell>> bySku,
            Map<CellKey, Integer> promised,
            List<EvaluatedCell> urgent,
            double freightRate,
            LocalDate dispatchDate) {
        java.util.Set<CellKey> handled = new java.util.HashSet<>();
        urgent.forEach(value -> handled.add(new CellKey(value.cell().sku(), value.cell().warehouseId())));
        List<NewRecommendation> result = new ArrayList<>();
        List<EvaluatedCell> candidates = cells.values().stream()
                .filter(value -> !value.cell().isHub() && value.cell().hubId() != null)
                .filter(value -> !handled.contains(new CellKey(value.cell().sku(), value.cell().warehouseId())))
                .filter(value -> value.assessment().recommendedQuantity() > 0)
                .filter(value -> {
                    LocalDate stockout = value.assessment().projectedStockoutDate();
                    LocalDate lands = dispatchDate.plusDays((long) Math.ceil(value.cell().leadTimeDays()));
                    // This truck lands in time, and tomorrow's would not.
                    return stockout != null && !stockout.isBefore(lands) && !stockout.isAfter(lands.plusDays(1));
                })
                .sorted(Comparator
                        .comparing((EvaluatedCell value) -> value.assessment().projectedStockoutDate())
                        .thenComparing(value -> value.cell().meanDailyDemand() * value.cell().unitCost().doubleValue(),
                                Comparator.reverseOrder())
                        .thenComparing(value -> value.cell().warehouseId())
                        .thenComparing(value -> value.cell().sku()))
                .toList();
        Map<String, Integer> linesPerStore = new java.util.HashMap<>();
        for (EvaluatedCell target : candidates) {
            if (linesPerStore.getOrDefault(target.cell().warehouseId(), 0) >= ROUTINE_LINES_PER_TRUCK) {
                continue;
            }
            Cell cell = target.cell();
            EvaluatedCell hub = cells.get(new CellKey(cell.sku(), cell.hubId()));
            if (hub == null) {
                continue;
            }
            CellKey hubKey = new CellKey(cell.sku(), cell.hubId());
            int spare = spareFor(hub, cell) - promised.getOrDefault(hubKey, 0);
            int quantity = Math.min(target.assessment().recommendedQuantity(), spare);
            if (quantity <= 0) {
                continue;
            }
            List<TransferPlanner.Transfer> plan = TransferPlanner.plan(
                    cell.warehouseId(), cell.latitude(), cell.longitude(), quantity, Double.MAX_VALUE, freightRate,
                    List.of(new TransferPlanner.WarehouseSurplus(
                            cell.hubId(), hub.cell().latitude(), hub.cell().longitude(), quantity)),
                    null);
            for (TransferPlanner.Transfer transfer : plan) {
                promised.merge(hubKey, transfer.quantity(), Integer::sum);
                linesPerStore.merge(cell.warehouseId(), 1, Integer::sum);
                result.add(new NewRecommendation(
                        UUID.randomUUID(),
                        runId,
                        "TRANSFER",
                        cell.sku(),
                        cell.warehouseId(),
                        cell.hubId(),
                        null,
                        transfer.quantity(),
                        cell.unitCost(),
                        transfer.freightCost(),
                        transfer.distanceMiles(),
                        transfer.transitDays(),
                        dispatchDate.plusDays(transfer.transitDays()),
                        // It runs out within the next delivery cycle, so it is at least a medium risk.
                        "HIGH".equals(target.assessment().riskLevel()) ? "HIGH" : "MEDIUM",
                        "Restock the store from its hub before it runs out",
                        null));
            }
        }
        return result;
    }

    /**
     * Puts transfers that share a route (same source and destination warehouse) on one truck. Each route
     * becomes a shipment that pays the truck's freight once, split across its products by units.
     */
    private static List<NewRecommendation> consolidateShipments(List<NewRecommendation> recommendations) {
        Map<String, List<NewRecommendation>> byRoute = new LinkedHashMap<>();
        for (NewRecommendation value : recommendations) {
            if ("TRANSFER".equals(value.kind())) {
                byRoute.computeIfAbsent(value.sourceWarehouseId() + ">" + value.warehouseId(), key -> new ArrayList<>())
                        .add(value);
            }
        }
        Map<UUID, NewRecommendation> replaced = new java.util.HashMap<>();
        for (List<NewRecommendation> route : byRoute.values()) {
            UUID shipmentId = UUID.randomUUID();
            java.math.BigDecimal truck = java.math.BigDecimal.valueOf(route.get(0).freightCost())
                    .setScale(2, java.math.RoundingMode.HALF_UP);
            long units = route.stream().mapToLong(NewRecommendation::quantity).sum();
            java.math.BigDecimal allocated = java.math.BigDecimal.ZERO;
            for (int i = 0; i < route.size(); i++) {
                NewRecommendation line = route.get(i);
                java.math.BigDecimal share = i == route.size() - 1
                        ? truck.subtract(allocated)
                        : truck.multiply(java.math.BigDecimal.valueOf(line.quantity()))
                                .divide(java.math.BigDecimal.valueOf(units), 2, java.math.RoundingMode.HALF_UP);
                allocated = allocated.add(share);
                String reason = route.size() == 1
                        ? line.reason()
                        : line.reason() + "; shares one truck with " + (route.size() - 1)
                                + (route.size() == 2 ? " other product" : " other products");
                replaced.put(line.id(), new NewRecommendation(
                        line.id(), line.runId(), line.kind(), line.sku(), line.warehouseId(),
                        line.sourceWarehouseId(), line.supplierId(), line.quantity(), line.unitCost(),
                        share.doubleValue(), line.distanceMiles(), line.leadDays(), line.expectedArrival(),
                        line.riskLevel(), reason, shipmentId));
            }
        }
        return recommendations.stream().map(value -> replaced.getOrDefault(value.id(), value)).toList();
    }

    private int supersedePendingRecommendations(RunContext run) {
        List<SupersededRecommendation> rows = jdbc.sql("""
                WITH existing AS (
                    SELECT recommendation_id, status FROM app.recommendation
                    WHERE status IN ('PENDING_REVIEW', 'PENDING_MANAGER')
                    FOR UPDATE
                ),
                updated AS (
                    UPDATE app.recommendation r
                    SET status = 'SUPERSEDED', version = version + 1, updated_at = now()
                    FROM existing e WHERE r.recommendation_id = e.recommendation_id
                    RETURNING r.recommendation_id
                )
                SELECT e.recommendation_id, e.status
                FROM existing e JOIN updated u USING (recommendation_id)
                """)
                .query((rs, row) -> new SupersededRecommendation(
                        rs.getObject("recommendation_id", UUID.class), rs.getString("status")))
                .list();
        if (rows.isEmpty()) {
            return 0;
        }
        Actor actor = run.actor();
        jdbcTemplate.batchUpdate("""
                INSERT INTO app.recommendation_event
                    (recommendation_id, from_status, to_status, actor, actor_roles, comment)
                VALUES (?, ?, 'SUPERSEDED', ?, CAST(? AS jsonb), 'Superseded by a new optimization run')
                """, rows, 500, (statement, recommendation) -> {
            statement.setObject(1, recommendation.id());
            statement.setString(2, recommendation.status());
            statement.setString(3, actor.username());
            statement.setString(4, writeJson(actor.roles()));
        });
        for (SupersededRecommendation recommendation : rows) {
            audit.record(actor, run.requestId(), "RECOMMENDATION_SUPERSEDED", "recommendation", recommendation.id().toString(),
                    Map.of("status", recommendation.status()), Map.of("status", "SUPERSEDED"));
        }
        return rows.size();
    }

    private void insertRecommendations(List<NewRecommendation> recommendations) {
        jdbcTemplate.batchUpdate("""
                INSERT INTO app.recommendation
                    (recommendation_id, run_id, kind, sku, warehouse_id, source_warehouse_id, supplier_id,
                     quantity, unit_cost, freight_cost, distance_miles, lead_days, expected_arrival,
                     risk_level, reason, shipment_id, status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING_REVIEW')
                """, recommendations, 500, (statement, value) -> {
            statement.setObject(1, value.id());
            statement.setObject(2, value.runId());
            statement.setString(3, value.kind());
            statement.setString(4, value.sku());
            statement.setString(5, value.warehouseId());
            statement.setString(6, value.sourceWarehouseId());
            statement.setString(7, value.supplierId());
            statement.setInt(8, value.quantity());
            statement.setBigDecimal(9, value.unitCost());
            statement.setBigDecimal(10, java.math.BigDecimal.valueOf(value.freightCost()));
            statement.setBigDecimal(11, java.math.BigDecimal.valueOf(value.distanceMiles()));
            statement.setInt(12, value.leadDays());
            statement.setObject(13, value.expectedArrival());
            statement.setString(14, value.riskLevel());
            statement.setString(15, value.reason());
            statement.setObject(16, value.shipmentId());
        });
    }

    private static final int STORE_REVIEW_DAYS = 3;
    /**
     * How far a hub sends stock to anyone but its own stores: three truck days. Hubs help their neighbors in an
     * emergency; a coast-to-coast truck is slower and dearer than expediting with the supplier, so a shortage with
     * no neighbor to help is left to a supplier reorder.
     */
    private static final double NEIGHBOR_MILES = 1000;
    private static final int HUB_REVIEW_DAYS = 7;

    /** Whole truck days for a distance: a day to load plus a day per 500 miles, as the planner counts them. */
    static int truckDays(double miles) {
        return (int) Math.ceil(1 + miles / 500);
    }

    /**
     * Units a hub can put on a truck for this target today. A hub's stock is there for its own stores, so for
     * one of them it gives everything above its safety stock. For anyone else (another hub, or a store in
     * another region whose hub is short) it gives only what sits above its own reorder point, so helping out
     * never makes it the next shortage. Stock still on order is not on the shelf and is never promised.
     */
    private static int spareFor(EvaluatedCell hub, Cell target) {
        Cell source = hub.cell();
        int keep = source.warehouseId().equals(target.hubId())
                ? hub.assessment().safetyStock()
                : hub.assessment().reorderPoint();
        return Math.max(0, source.onHand() - keep);
    }

    /**
     * Hubs that could send this product to the target: its own hub, or a neighboring hub. Stores and suppliers
     * never send trucks.
     */
    private static List<TransferPlanner.WarehouseSurplus> hubSources(
            Map<String, List<EvaluatedCell>> bySku, Cell cell, Map<CellKey, Integer> promised) {
        return bySku.getOrDefault(cell.sku(), List.of()).stream()
                .filter(other -> other.cell().isHub() && !other.cell().warehouseId().equals(cell.warehouseId()))
                .filter(other -> other.cell().warehouseId().equals(cell.hubId())
                        || TransferPlanner.haversineMiles(cell.latitude(), cell.longitude(),
                                other.cell().latitude(), other.cell().longitude()) <= NEIGHBOR_MILES)
                .map(other -> new TransferPlanner.WarehouseSurplus(
                        other.cell().warehouseId(),
                        other.cell().latitude(),
                        other.cell().longitude(),
                        spareFor(other, cell)
                                - promised.getOrDefault(new CellKey(other.cell().sku(), other.cell().warehouseId()), 0)))
                .filter(other -> other.surplus() > 0)
                .toList();
    }

    /**
     * A hub only takes a truck from another hub when it beats ordering from the supplier. A store cannot order
     * from a supplier, so any truck that lands in time will do.
     */
    private static double truckMustBeat(Cell cell) {
        return cell.isHub() ? cell.leadTimeDays() : Double.MAX_VALUE;
    }

    private static String transferReason(Cell target, String sourceId, String riskLevel) {
        String risk = riskLevel.toLowerCase();
        if (target.isHub()) {
            return "Move spare stock from another hub to cover " + risk + " risk";
        }
        if (sourceId.equals(target.hubId())) {
            return "Restock the store from its hub to cover " + risk + " risk";
        }
        return "Its own hub is short; restock from a neighboring hub to cover " + risk + " risk";
    }

    /**
     * The most truck days a transfer may take and still land on or before the stockout day. Null when there is
     * no deadline: no stockout is projected, or the shelf is already empty and any truck refills it.
     */
    private static Integer transferDeadline(RiskEngine.Assessment assessment, LocalDate dispatchDate) {
        LocalDate stockout = assessment.projectedStockoutDate();
        if (stockout == null || !stockout.isAfter(dispatchDate)) {
            return null;
        }
        return Math.toIntExact(java.time.temporal.ChronoUnit.DAYS.between(dispatchDate, stockout));
    }

    /**
     * Whether the optimizer will plan a truck for this risk: a hub (the store's own or a neighbor, or for a hub
     * another hub) with stock to spare whose truck lands before the shelf empties, or any time if it is empty.
     */
    private static boolean actionable(
            EvaluatedCell target, Map<String, List<EvaluatedCell>> bySku, double freightRate, LocalDate dispatchDate,
            boolean reachable) {
        int quantity = target.assessment().recommendedQuantity();
        if (quantity <= 0) {
            return false;
        }
        LocalDate stockout = target.assessment().projectedStockoutDate();
        if (stockout != null && stockout.isAfter(dispatchDate)) {
            // Still on the shelf today: a truck is planned only if it lands before the shelf empties.
            return reachable;
        }
        // Already empty: any hub with stock to spare refills it.
        Cell cell = target.cell();
        return !TransferPlanner.plan(cell.warehouseId(), cell.latitude(), cell.longitude(), quantity,
                truckMustBeat(cell), freightRate, hubSources(bySku, cell, Map.of()), null).isEmpty();
    }

    private static void demoteHighWithoutCard(
            Map<CellKey, EvaluatedCell> evaluated, List<NewRecommendation> recommendations) {
        java.util.Set<CellKey> withCard = recommendations.stream()
                .map(value -> new CellKey(value.sku(), value.warehouseId()))
                .collect(java.util.stream.Collectors.toSet());
        evaluated.replaceAll((key, value) -> "HIGH".equals(value.assessment().riskLevel()) && !withCard.contains(key)
                ? new EvaluatedCell(value.cell(), asMedium(value.assessment()))
                : value);
    }

    private static RiskEngine.Assessment asMedium(RiskEngine.Assessment a) {
        return new RiskEngine.Assessment("MEDIUM", a.safetyStock(), a.reorderPoint(), a.recommendedQuantity(),
                a.daysOfCover(), a.projectedStockoutDate(), a.overstocked());
    }

    /** Whether a truck from some hub with spare stock can land before this product runs out. */
    private static boolean reachableInTime(
            EvaluatedCell target, Map<String, List<EvaluatedCell>> bySku, LocalDate dispatchDate, double freightRate) {
        LocalDate stockout = target.assessment().projectedStockoutDate();
        if (stockout == null) {
            return true;
        }
        if (!stockout.isAfter(dispatchDate)) {
            return false;
        }
        Cell cell = target.cell();
        return !TransferPlanner.plan(
                cell.warehouseId(),
                cell.latitude(),
                cell.longitude(),
                Math.max(1, target.assessment().recommendedQuantity()),
                truckMustBeat(cell),
                freightRate,
                hubSources(bySku, cell, Map.of()),
                transferDeadline(target.assessment(), dispatchDate)).isEmpty();
    }

    /**
     * Keeps only the {@code limit} most urgent high risks as HIGH. Products a truck can still reach before they
     * run out come first, because a suggestion that lands after the shelf is empty does not prevent the loss;
     * among those, stores come before hubs.
     * Within each group: earliest projected stockout first, then the most demand value at risk. The rest become
     * MEDIUM, so they stay visible without a suggestion each.
     */
    private static void limitHighRisks(
            Map<CellKey, EvaluatedCell> evaluated, int limit, LocalDate dispatchDate, double freightRate) {
        Map<String, List<EvaluatedCell>> bySku = evaluated.values().stream()
                .collect(java.util.stream.Collectors.groupingBy(value -> value.cell().sku()));
        Map<CellKey, Boolean> reachable = new java.util.HashMap<>();
        Map<CellKey, Boolean> actionable = new java.util.HashMap<>();
        evaluated.forEach((key, value) -> {
            if ("HIGH".equals(value.assessment().riskLevel())) {
                boolean canReach = reachableInTime(value, bySku, dispatchDate, freightRate);
                reachable.put(key, canReach);
                actionable.put(key, actionable(value, bySku, freightRate, dispatchDate, canReach));
            }
        });
        List<Map.Entry<CellKey, EvaluatedCell>> ranked = evaluated.entrySet().stream()
                .filter(entry -> "HIGH".equals(entry.getValue().assessment().riskLevel()))
                .sorted(Comparator
                        // Risks with nothing to approve go last (and drop to Medium below).
                        .comparing((Map.Entry<CellKey, EvaluatedCell> entry) -> !actionable.get(entry.getKey()))
                        .thenComparing(entry -> !reachable.get(entry.getKey()))
                        // A store's shelf is where a customer finds it empty, so stores come before hubs.
                        .thenComparing(entry -> entry.getValue().cell().isHub())
                        .thenComparing(entry -> entry.getValue().assessment().projectedStockoutDate(),
                                Comparator.nullsLast(Comparator.naturalOrder()))
                        .thenComparing(entry -> entry.getValue().cell().meanDailyDemand()
                                        * entry.getValue().cell().unitCost().doubleValue(),
                                Comparator.reverseOrder()))
                .toList();
        // High means "act on this now", so it is kept only for risks that come with a card: the top `limit`
        // of those. A risk with nothing to approve (a late delivery already covers it, or no hub has stock to
        // spare) drops to Medium even when the list is short.
        for (int i = 0; i < ranked.size(); i++) {
            Map.Entry<CellKey, EvaluatedCell> entry = ranked.get(i);
            if (i < limit && actionable.get(entry.getKey())) {
                continue;
            }
            RiskEngine.Assessment a = entry.getValue().assessment();
            entry.setValue(new EvaluatedCell(entry.getValue().cell(), new RiskEngine.Assessment(
                    "MEDIUM",
                    a.safetyStock(),
                    a.reorderPoint(),
                    a.recommendedQuantity(),
                    a.daysOfCover(),
                    a.projectedStockoutDate(),
                    a.overstocked())));
        }
    }

    private double setting(String key, double fallback) {
        return jdbc.sql("SELECT value FROM app.setting WHERE key = :key")
                .param("key", key)
                .query(Double.class)
                .optional()
                .orElse(fallback);
    }

    private List<Double> doubleArray(Array array) throws SQLException {
        if (array == null) {
            return List.of();
        }
        Object raw = array.getArray();
        if (!(raw instanceof Object[] values)) {
            return List.of();
        }
        List<Double> result = new ArrayList<>(values.length);
        for (Object value : values) {
            if (value instanceof Number number) {
                result.add(number.doubleValue());
            }
        }
        return result;
    }

    private List<RiskEngine.Arrival> parseArrivals(Array array, LocalDate asOfDate) throws SQLException {
        if (array == null || !(array.getArray() instanceof Object[] values)) {
            return List.of();
        }
        List<RiskEngine.Arrival> result = new ArrayList<>(values.length);
        for (Object value : values) {
            String[] parts = String.valueOf(value).split("\\|", 2);
            if (parts.length == 2) {
                result.add(new RiskEngine.Arrival(LocalDate.parse(parts[0]), Integer.parseInt(parts[1])));
            }
        }
        return result;
    }

    private String writeJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (com.fasterxml.jackson.core.JsonProcessingException exception) {
            throw new IllegalStateException("optimization result could not be serialized", exception);
        }
    }

    @SuppressWarnings("unchecked")
    private Map<String, Object> readJson(String value) {
        try {
            return objectMapper.readValue(value, Map.class);
        } catch (com.fasterxml.jackson.core.JsonProcessingException exception) {
            throw new IllegalStateException("optimization result could not be read", exception);
        }
    }

    private record ForecastRun(UUID runId, String modelVersion) {}

    private record RunContext(UUID runId, ForecastRun forecast, Actor actor, String requestId) {}
    private record SupersededRecommendation(UUID id, String status) {}
    private record CellKey(String sku, String warehouseId) {}
    private record EvaluatedCell(Cell cell, RiskEngine.Assessment assessment) {}
    private record Cell(
            LocalDate asOfDate,
            String sku,
            String warehouseId,
            boolean isHub,
            String hubId,
            int onHand,
            int onOrder,
            double meanDailyDemand,
            double sdDailyDemand,
            double leadTimeDays,
            double leadTimeSdDays,
            int casePack,
            Integer shelfLifeDays,
            java.math.BigDecimal unitCost,
            String supplierId,
            String productName,
            String category,
            double latitude,
            double longitude,
            List<Double> forecastDemand,
            List<RiskEngine.Arrival> arrivals) {
    }
    private record NewRecommendation(
            UUID id,
            UUID runId,
            String kind,
            String sku,
            String warehouseId,
            String sourceWarehouseId,
            String supplierId,
            int quantity,
            java.math.BigDecimal unitCost,
            double freightCost,
            double distanceMiles,
            int leadDays,
            LocalDate expectedArrival,
            String riskLevel,
            String reason,
            UUID shipmentId) {}
}
