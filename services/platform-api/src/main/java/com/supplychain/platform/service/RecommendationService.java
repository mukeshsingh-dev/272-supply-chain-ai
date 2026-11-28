package com.supplychain.platform.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.supplychain.platform.api.Actor;
import com.supplychain.platform.api.ApiException;
import com.supplychain.platform.api.PageResponse;
import java.math.BigDecimal;
import java.time.Clock;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class RecommendationService {
    private static final List<String> STATUSES = List.of(
            "PENDING_REVIEW", "PENDING_MANAGER", "APPROVED", "REJECTED", "SUPERSEDED");
    /**
     * When a delivery lands. An open recommendation has not shipped yet, so it shows the arrival if it were
     * approved today: the later of today and the run's data date, plus the truck or supplier days. Approval
     * stores that date; decided recommendations keep the date stored then.
     */
    private static final String ARRIVAL = """
            CASE WHEN r.status IN ('PENDING_REVIEW', 'PENDING_MANAGER')
                THEN GREATEST(CAST(:today AS date), %s) + r.lead_days
                ELSE r.expected_arrival END""";
    private final JdbcClient jdbc;
    private final SettingService settings;
    private final AuditService audit;
    private final ObjectMapper objectMapper;
    private final Clock clock;

    public RecommendationService(
            JdbcClient jdbc, SettingService settings, AuditService audit, ObjectMapper objectMapper, Clock clock) {
        this.jdbc = jdbc;
        this.settings = settings;
        this.audit = audit;
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    private LocalDate today() {
        return LocalDate.now(clock);
    }

    public PageResponse<Map<String, Object>> list(
            String status, String kind, String warehouseId, String sku, String sort, int page, int size) {
        validatePage(page, size);
        List<String> statuses = parseStatuses(status);
        if (kind != null && !kind.isBlank() && !List.of("REORDER", "TRANSFER").contains(kind)) {
            throw ApiException.badRequest("kind must be REORDER or TRANSFER");
        }
        String order = switch (sort == null || sort.isBlank() ? "urgency" : sort) {
            case "urgency" -> "risk_rank, card_stockout NULLS LAST, card_value DESC";
            case "value" -> "card_value DESC";
            case "stockout" -> "card_stockout NULLS LAST, risk_rank, card_value DESC";
            default -> throw ApiException.badRequest("sort must be urgency, value or stockout");
        };
        // Pages hold whole cards: a shipment (one truck) or a single recommendation. page, size and
        // total count cards, so a truck's products are never split across two pages. stockout_date is
        // when the product runs out at the destination, from the run that made the recommendation.
        String cards = """
                WITH filtered AS (
                    SELECT r.*, COALESCE(r.shipment_id, r.recommendation_id) AS card,
                        r.quantity * r.unit_cost + COALESCE(r.freight_cost, 0) AS line_value,
                        ra.projected_stockout_date AS stockout_date, o.as_of_date AS run_as_of
                    FROM app.recommendation r
                    JOIN app.optimization_run o ON o.run_id = r.run_id
                    LEFT JOIN app.risk_assessment ra
                        ON ra.run_id = r.run_id AND ra.sku = r.sku AND ra.warehouse_id = r.warehouse_id
                    WHERE r.status IN (:statuses)
                      AND (CAST(:kind AS text) IS NULL OR r.kind = :kind)
                      AND (CAST(:warehouseId AS text) IS NULL
                           OR r.warehouse_id = :warehouseId OR r.source_warehouse_id = :warehouseId)
                ), cards AS (
                    SELECT card,
                        min(CASE risk_level WHEN 'HIGH' THEN 0 WHEN 'MEDIUM' THEN 1 ELSE 2 END) AS risk_rank,
                        sum(line_value) AS card_value,
                        min(stockout_date) AS card_stockout
                    FROM filtered
                    GROUP BY card
                    HAVING CAST(:sku AS text) IS NULL OR bool_or(sku = :sku)
                )
                """;
        long total = jdbc.sql(cards + "SELECT count(*) FROM cards")
                .param("statuses", statuses)
                .param("kind", blankToNull(kind))
                .param("warehouseId", blankToNull(warehouseId))
                .param("sku", blankToNull(sku))
                .query(Long.class)
                .single();
        List<Map<String, Object>> items = jdbc.sql(cards + """
                , page_cards AS (
                    SELECT * FROM cards ORDER BY %s, card OFFSET :offset LIMIT :size
                )
                SELECT r.recommendation_id AS "recommendationId", r.kind, r.sku,
                    p.product_name AS "productName", r.warehouse_id AS "warehouseId",
                    r.source_warehouse_id AS "sourceWarehouseId", r.supplier_id AS "supplierId",
                    r.quantity, r.unit_cost AS "unitCost", r.line_value AS "totalValue",
                    r.freight_cost AS "freightCost", r.distance_miles AS "distanceMiles",
                    r.lead_days AS "leadDays", %s AS "expectedArrival",
                    r.risk_level AS "riskLevel", r.reason, r.status, r.endorsed_by AS "endorsedBy",
                    r.decided_by AS "decidedBy", r.version, r.shipment_id AS "shipmentId",
                    r.stockout_date AS "stockoutDate", r.run_as_of AS "asOfDate"
                FROM filtered r
                JOIN page_cards c ON c.card = r.card
                JOIN core.dim_product p ON p.sku = r.sku
                ORDER BY %s, c.card, r.line_value DESC, r.created_at
                """.formatted(order, ARRIVAL.formatted("r.run_as_of"), order))
                .param("today", today())
                .param("statuses", statuses)
                .param("kind", blankToNull(kind))
                .param("warehouseId", blankToNull(warehouseId))
                .param("sku", blankToNull(sku))
                .param("offset", (long) page * size)
                .param("size", size)
                .query((rs, row) -> {
                    Map<String, Object> item = recommendationRow(rs);
                    item.put("stockoutDate", rs.getObject("stockoutDate"));
                    item.put("asOfDate", rs.getObject("asOfDate"));
                    return item;
                })
                .list();
        return PageResponse.of(items, page, size, total);
    }

    public Map<String, Object> detail(UUID recommendationId) {
        Map<String, Object> recommendation = find(recommendationId, false);
        List<Map<String, Object>> events = jdbc.sql("""
                SELECT event_id AS "eventId", from_status AS "fromStatus", to_status AS "toStatus",
                    actor, actor_roles AS "actorRoles", comment,
                    quantity_before AS "quantityBefore", quantity_after AS "quantityAfter",
                    created_at AS "createdAt"
                FROM app.recommendation_event WHERE recommendation_id = :id ORDER BY event_id
                """)
                .param("id", recommendationId)
                .query((rs, row) -> {
                    Map<String, Object> event = new java.util.LinkedHashMap<>();
                    event.put("eventId", rs.getLong("eventId"));
                    event.put("fromStatus", rs.getString("fromStatus"));
                    event.put("toStatus", rs.getString("toStatus"));
                    event.put("actor", rs.getString("actor"));
                    event.put("actorRoles", parseJsonRoles(rs.getString("actorRoles")));
                    event.put("comment", rs.getString("comment"));
                    event.put("quantityBefore", rs.getObject("quantityBefore"));
                    event.put("quantityAfter", rs.getObject("quantityAfter"));
                    event.put("createdAt", rs.getObject("createdAt"));
                    return event;
                })
                .list();
        return Map.of("recommendation", recommendation, "events", events);
    }

    @Transactional
    public Map<String, Object> approve(
            UUID id, long expectedVersion, String comment, Integer requestedQuantity, List<UUID> lineIds) {
        List<Map<String, Object>> shipment = lockShipment(id);
        var current = shipment.stream().filter(line -> id.equals(line.get("recommendationId"))).findFirst().orElseThrow();
        validateVersion(current, expectedVersion);
        Actor actor = Actor.current();
        if (actor.hasRole("ADMIN")) {
            throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "Forbidden", "ADMIN cannot approve recommendations");
        }
        boolean manager = actor.hasRole("SUPPLY_MANAGER");
        boolean planner = actor.hasRole("PLANNER");
        if (!manager && !planner) {
            throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "Forbidden", "a planner or supply manager role is required");
        }
        String from = String.valueOf(current.get("status"));
        ensureShipmentOpen(shipment, from, expectedVersion);
        List<Map<String, Object>> lines = selectLines(shipment, lineIds);
        if (!lines.contains(current)) {
            current = lines.get(0);
        }
        if (requestedQuantity != null && !manager) {
            throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "Forbidden", "only a supply manager can change the quantity");
        }
        if (requestedQuantity != null && lines.size() > 1) {
            throw ApiException.badRequest("quantities cannot be changed on a shipment with several products; reject it instead");
        }
        if ("PENDING_MANAGER".equals(from) && !manager) {
            throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "Forbidden", "this order is above the planner limit and needs a supply manager");
        }
        if (manager && actor.username().equals(current.get("endorsedBy"))) {
            throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "Forbidden", "the person who endorsed an order cannot give final approval");
        }
        int previousQuantity = ((Number) current.get("quantity")).intValue();
        int quantity = requestedQuantity == null ? previousQuantity : requestedQuantity;
        if (quantity <= 0) {
            throw ApiException.badRequest("quantity must be greater than zero");
        }
        List<BigDecimal> lineValues = new java.util.ArrayList<>();
        for (Map<String, Object> line : lines) {
            int lineQuantity = line == current ? quantity : ((Number) line.get("quantity")).intValue();
            BigDecimal freight = line.get("freightCost") == null ? BigDecimal.ZERO : (BigDecimal) line.get("freightCost");
            lineValues.add(((BigDecimal) line.get("unitCost")).multiply(BigDecimal.valueOf(lineQuantity)).add(freight));
        }
        BigDecimal value = lineValues.stream().reduce(BigDecimal.ZERO, BigDecimal::add);
        BigDecimal plannerLimit = jdbc.sql("SELECT value FROM app.setting WHERE key = 'planner_limit_usd'")
                .query(BigDecimal.class)
                .optional()
                .orElseThrow(() -> new IllegalStateException("planner_limit_usd setting is missing"));
        String to = manager || value.compareTo(plannerLimit) <= 0 ? "APPROVED" : "PENDING_MANAGER";
        String endorsedBy = "PENDING_MANAGER".equals(to) ? actor.username() : current.get("endorsedBy") == null
                ? null
                : String.valueOf(current.get("endorsedBy"));
        String decidedBy = "APPROVED".equals(to) ? actor.username() : null;
        long version = expectedVersion + 1;
        List<UUID> ids = lines.stream().map(line -> (UUID) line.get("recommendationId")).toList();
        int changed = jdbc.sql("""
                UPDATE app.recommendation
                SET status = :status,
                    quantity = CASE WHEN recommendation_id = :id THEN :quantity ELSE quantity END,
                    endorsed_by = :endorsedBy, decided_by = :decidedBy, version = version + 1, updated_at = now(),
                    expected_arrival = CASE WHEN :status = 'APPROVED'
                        THEN GREATEST(CAST(:today AS date), (SELECT o.as_of_date FROM app.optimization_run o
                            WHERE o.run_id = app.recommendation.run_id)) + lead_days
                        ELSE expected_arrival END
                WHERE recommendation_id IN (:ids) AND version = :version
                """)
                .param("status", to)
                .param("today", today())
                .param("id", current.get("recommendationId"))
                .param("quantity", quantity)
                .param("endorsedBy", endorsedBy)
                .param("decidedBy", decidedBy)
                .param("ids", ids)
                .param("version", expectedVersion)
                .update();
        if (changed != lines.size()) {
            throw ApiException.preconditionFailed("recommendation changed; reload and try again");
        }
        String orderId = null;
        if ("APPROVED".equals(to)) {
            String prefix = "TRANSFER".equals(current.get("kind")) ? "DTO" : "DPO";
            String sequence = "TRANSFER".equals(current.get("kind")) ? "app.transfer_order_number" : "app.purchase_order_number";
            long number = jdbc.sql("SELECT nextval('" + sequence + "')").query(Long.class).single();
            orderId = prefix + "-" + String.format("%06d", number);
            for (int i = 0; i < lines.size(); i++) {
                Map<String, Object> line = lines.get(i);
                jdbc.sql("""
                        INSERT INTO app.draft_order
                            (order_id, line_no, kind, recommendation_id, sku, warehouse_id, source_warehouse_id,
                             supplier_id, quantity, total_value, freight_cost, expected_arrival, created_by)
                        VALUES (:orderId, :lineNo, :kind, :recommendationId, :sku, :warehouseId, :sourceWarehouseId,
                                :supplierId, :quantity, :totalValue, :freightCost, :expectedArrival, :actor)
                        """)
                        .param("orderId", orderId)
                        .param("lineNo", i + 1)
                        .param("kind", "TRANSFER".equals(line.get("kind")) ? "TRANSFER" : "PURCHASE")
                        .param("recommendationId", line.get("recommendationId"))
                        .param("sku", line.get("sku"))
                        .param("warehouseId", line.get("warehouseId"))
                        .param("sourceWarehouseId", line.get("sourceWarehouseId"))
                        .param("supplierId", line.get("supplierId"))
                        .param("quantity", line == current ? quantity : ((Number) line.get("quantity")).intValue())
                        .param("totalValue", lineValues.get(i))
                        .param("freightCost", line.get("freightCost") == null ? BigDecimal.ZERO : line.get("freightCost"))
                        .param("expectedArrival", line.get("expectedArrival"))
                        .param("actor", actor.username())
                        .update();
            }
        }
        String action = "PENDING_MANAGER".equals(to)
                ? "RECOMMENDATION_ENDORSED"
                : requestedQuantity != null && quantity != previousQuantity
                        ? "RECOMMENDATION_OVERRIDDEN"
                        : "RECOMMENDATION_APPROVED";
        for (int i = 0; i < lines.size(); i++) {
            Map<String, Object> line = lines.get(i);
            UUID lineId = (UUID) line.get("recommendationId");
            int before = ((Number) line.get("quantity")).intValue();
            int after = line == current ? quantity : before;
            recordEvent(lineId, from, to, actor, comment, before, after);
            var afterState = new java.util.LinkedHashMap<String, Object>();
            afterState.put("status", to);
            afterState.put("quantity", after);
            afterState.put("totalValue", lineValues.get(i));
            afterState.put("endorsedBy", endorsedBy);
            afterState.put("decidedBy", decidedBy);
            afterState.put("version", version);
            afterState.put("draftOrderId", orderId);
            afterState.put("shipmentId", line.get("shipmentId"));
            afterState.put("shipmentValue", value);
            afterState.put("comment", comment);
            audit.record(action, "recommendation", lineId.toString(), state(line), afterState);
        }
        var result = new java.util.LinkedHashMap<String, Object>();
        result.put("recommendation", find((UUID) current.get("recommendationId"), false));
        result.put("draftOrderId", orderId);
        result.put("shipmentLines", lines.size());
        result.put("deferredLines", shipment.size() - lines.size());
        return result;
    }

    @Transactional
    public Map<String, Object> reject(UUID id, long expectedVersion, String comment, List<UUID> lineIds) {
        if (comment == null || comment.isBlank()) {
            throw ApiException.badRequest("comment must not be blank");
        }
        List<Map<String, Object>> shipment = lockShipment(id);
        var current = shipment.stream().filter(line -> id.equals(line.get("recommendationId"))).findFirst().orElseThrow();
        validateVersion(current, expectedVersion);
        Actor actor = Actor.current();
        if (!actor.hasRole("PLANNER") && !actor.hasRole("SUPPLY_MANAGER")) {
            throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "Forbidden", "a planner or supply manager role is required");
        }
        String from = String.valueOf(current.get("status"));
        ensureShipmentOpen(shipment, from, expectedVersion);
        if ("PENDING_MANAGER".equals(from) && !actor.hasRole("SUPPLY_MANAGER")) {
            throw new ApiException(org.springframework.http.HttpStatus.FORBIDDEN, "Forbidden", "only a supply manager can reject an endorsed order");
        }
        List<Map<String, Object>> lines = selectLines(shipment, lineIds);
        if (!lines.contains(current)) {
            current = lines.get(0);
        }
        List<UUID> ids = lines.stream().map(line -> (UUID) line.get("recommendationId")).toList();
        int changed = jdbc.sql("""
                UPDATE app.recommendation SET status = 'REJECTED', decided_by = :actor,
                    version = version + 1, updated_at = now()
                WHERE recommendation_id IN (:ids) AND version = :version
                """)
                .param("actor", actor.username())
                .param("ids", ids)
                .param("version", expectedVersion)
                .update();
        if (changed != lines.size()) {
            throw ApiException.preconditionFailed("recommendation changed; reload and try again");
        }
        for (Map<String, Object> line : lines) {
            UUID lineId = (UUID) line.get("recommendationId");
            int quantity = ((Number) line.get("quantity")).intValue();
            recordEvent(lineId, from, "REJECTED", actor, comment, quantity, quantity);
            var after = new java.util.LinkedHashMap<String, Object>();
            after.put("status", "REJECTED");
            after.put("quantity", quantity);
            after.put("version", expectedVersion + 1);
            after.put("decidedBy", actor.username());
            after.put("shipmentId", line.get("shipmentId"));
            after.put("comment", comment);
            audit.record("RECOMMENDATION_REJECTED", "recommendation", lineId.toString(), state(line), after);
        }
        var result = new java.util.LinkedHashMap<String, Object>();
        result.put("recommendation", find((UUID) current.get("recommendationId"), false));
        result.put("draftOrderId", null);
        result.put("shipmentLines", lines.size());
        result.put("deferredLines", shipment.size() - lines.size());
        return result;
    }

    /**
     * Picks the products of a shipment that this decision covers. The rest split off into a new shipment that
     * stays waiting for a later decision. Each part will need its own truck, so each pays the truck's full
     * freight, split across its products by units.
     */
    private List<Map<String, Object>> selectLines(List<Map<String, Object>> shipment, List<UUID> lineIds) {
        if (lineIds == null || lineIds.isEmpty()) {
            return shipment;
        }
        var wanted = new java.util.HashSet<>(lineIds);
        List<Map<String, Object>> selected = shipment.stream()
                .filter(line -> wanted.contains(line.get("recommendationId")))
                .toList();
        if (selected.size() != wanted.size()) {
            throw ApiException.badRequest("lineIds must name products of this shipment");
        }
        if (selected.size() == shipment.size()) {
            return shipment;
        }
        List<Map<String, Object>> deferred = shipment.stream()
                .filter(line -> !wanted.contains(line.get("recommendationId")))
                .toList();
        BigDecimal truck = shipment.stream()
                .map(line -> line.get("freightCost") == null ? BigDecimal.ZERO : (BigDecimal) line.get("freightCost"))
                .reduce(BigDecimal.ZERO, BigDecimal::add);
        List<Map<String, Object>> deferredBefore = deferred.stream().map(this::state).toList();
        splitFreight(selected, truck);
        splitFreight(deferred, truck);
        for (Map<String, Object> line : selected) {
            jdbc.sql("UPDATE app.recommendation SET freight_cost = :freight, updated_at = now() WHERE recommendation_id = :id")
                    .param("freight", line.get("freightCost"))
                    .param("id", line.get("recommendationId"))
                    .update();
        }
        UUID laterShipment = UUID.randomUUID();
        for (int i = 0; i < deferred.size(); i++) {
            Map<String, Object> line = deferred.get(i);
            jdbc.sql("""
                    UPDATE app.recommendation
                    SET freight_cost = :freight, shipment_id = :shipmentId, version = version + 1, updated_at = now()
                    WHERE recommendation_id = :id
                    """)
                    .param("freight", line.get("freightCost"))
                    .param("shipmentId", laterShipment)
                    .param("id", line.get("recommendationId"))
                    .update();
            var after = new java.util.LinkedHashMap<String, Object>(state(line));
            after.put("version", ((Number) line.get("version")).longValue() + 1);
            after.put("freightCost", line.get("freightCost"));
            after.put("shipmentId", laterShipment);
            audit.record("SHIPMENT_SPLIT", "recommendation", line.get("recommendationId").toString(),
                    deferredBefore.get(i), after);
        }
        return selected;
    }

    /** Shares one truck's freight across lines by units; the last line takes the rounding remainder. */
    private static void splitFreight(List<Map<String, Object>> lines, BigDecimal truck) {
        long units = lines.stream().mapToLong(line -> ((Number) line.get("quantity")).longValue()).sum();
        BigDecimal allocated = BigDecimal.ZERO;
        for (int i = 0; i < lines.size(); i++) {
            Map<String, Object> line = lines.get(i);
            BigDecimal share = i == lines.size() - 1 || units == 0
                    ? truck.subtract(allocated)
                    : truck.multiply(BigDecimal.valueOf(((Number) line.get("quantity")).longValue()))
                            .divide(BigDecimal.valueOf(units), 2, java.math.RoundingMode.HALF_UP);
            allocated = allocated.add(share);
            line.put("freightCost", share);
            BigDecimal goods = ((BigDecimal) line.get("unitCost"))
                    .multiply(BigDecimal.valueOf(((Number) line.get("quantity")).longValue()));
            line.put("totalValue", goods.add(share));
        }
    }

    public long version(UUID id) {
        return jdbc.sql("SELECT version FROM app.recommendation WHERE recommendation_id = :id")
                .param("id", id)
                .query(Long.class)
                .optional()
                .orElseThrow(() -> ApiException.notFound("recommendation " + id + " was not found"));
    }

    /** Locks the recommendation and every other line of its shipment, always in id order to avoid deadlocks. */
    private List<Map<String, Object>> lockShipment(UUID id) {
        List<Map<String, Object>> lines = jdbc.sql("""
                SELECT r.recommendation_id AS "recommendationId", r.run_id AS "runId", r.kind, r.sku,
                    p.product_name AS "productName", r.warehouse_id AS "warehouseId",
                    r.source_warehouse_id AS "sourceWarehouseId", r.supplier_id AS "supplierId",
                    r.quantity, r.unit_cost AS "unitCost", r.freight_cost AS "freightCost",
                    r.distance_miles AS "distanceMiles", r.lead_days AS "leadDays",
                    %s AS "expectedArrival", r.risk_level AS "riskLevel",
                    r.reason, r.status, r.endorsed_by AS "endorsedBy", r.decided_by AS "decidedBy",
                    r.version, (r.quantity * r.unit_cost + COALESCE(r.freight_cost, 0)) AS "totalValue",
                    r.shipment_id AS "shipmentId"
                FROM app.recommendation r JOIN core.dim_product p ON p.sku = r.sku
                JOIN app.optimization_run o ON o.run_id = r.run_id
                WHERE r.recommendation_id = :id
                   OR r.shipment_id = (SELECT shipment_id FROM app.recommendation WHERE recommendation_id = :id)
                ORDER BY r.recommendation_id
                FOR UPDATE OF r
                """.formatted(ARRIVAL.formatted("o.as_of_date")))
                .param("id", id)
                .param("today", today())
                .query((rs, row) -> recommendationRow(rs))
                .list();
        if (lines.isEmpty()) {
            throw ApiException.notFound("recommendation " + id + " was not found");
        }
        return lines;
    }

    private Map<String, Object> find(UUID id, boolean forUpdate) {
        String suffix = forUpdate ? " FOR UPDATE OF r" : "";
        return jdbc.sql("""
                SELECT r.recommendation_id AS "recommendationId", r.run_id AS "runId", r.kind, r.sku,
                    p.product_name AS "productName", r.warehouse_id AS "warehouseId",
                    r.source_warehouse_id AS "sourceWarehouseId", r.supplier_id AS "supplierId",
                    r.quantity, r.unit_cost AS "unitCost", r.freight_cost AS "freightCost",
                    r.distance_miles AS "distanceMiles", r.lead_days AS "leadDays",
                    %s AS "expectedArrival", r.risk_level AS "riskLevel",
                    r.reason, r.status, r.endorsed_by AS "endorsedBy", r.decided_by AS "decidedBy",
                    r.version, (r.quantity * r.unit_cost + COALESCE(r.freight_cost, 0)) AS "totalValue",
                    r.shipment_id AS "shipmentId"
                FROM app.recommendation r JOIN core.dim_product p ON p.sku = r.sku
                JOIN app.optimization_run o ON o.run_id = r.run_id
                WHERE r.recommendation_id = :id
                """.formatted(ARRIVAL.formatted("o.as_of_date")) + suffix)
                .param("id", id)
                .param("today", today())
                .query((rs, row) -> recommendationRow(rs))
                .optional()
                .orElseThrow(() -> ApiException.notFound("recommendation " + id + " was not found"));
    }

    private Map<String, Object> recommendationRow(java.sql.ResultSet rs) throws java.sql.SQLException {
        var result = new java.util.LinkedHashMap<String, Object>();
        for (String column : List.of("recommendationId", "kind", "sku", "productName", "warehouseId",
                "sourceWarehouseId", "supplierId", "quantity", "unitCost", "totalValue", "freightCost",
                "distanceMiles", "leadDays", "expectedArrival", "riskLevel", "reason", "status",
                "endorsedBy", "decidedBy", "version", "shipmentId")) {
            result.put(column, rs.getObject(column));
        }
        return result;
    }

    private List<String> parseStatuses(String value) {
        List<String> statuses = value == null || value.isBlank()
                ? List.of("PENDING_REVIEW", "PENDING_MANAGER")
                : java.util.Arrays.stream(value.split(",")).map(String::trim).distinct().toList();
        if (statuses.isEmpty() || statuses.stream().anyMatch(status -> !STATUSES.contains(status))) {
            throw ApiException.badRequest("status contains an unsupported recommendation state");
        }
        return statuses;
    }

    private List<String> parseJsonRoles(String value) {
        try {
            return objectMapper.readValue(value, new TypeReference<>() {});
        } catch (JsonProcessingException exception) {
            throw new IllegalStateException("stored recommendation roles are not valid JSON", exception);
        }
    }

    private void validateVersion(Map<String, Object> current, long expectedVersion) {
        if (((Number) current.get("version")).longValue() != expectedVersion) {
            throw ApiException.preconditionFailed("recommendation changed since version "
                    + expectedVersion + "; reload and try again");
        }
    }

    private void ensureShipmentOpen(List<Map<String, Object>> lines, String status, long expectedVersion) {
        ensureOpen(status);
        for (Map<String, Object> line : lines) {
            if (!status.equals(line.get("status")) || ((Number) line.get("version")).longValue() != expectedVersion) {
                throw ApiException.preconditionFailed("the shipment changed; reload and try again");
            }
        }
    }

    private void ensureOpen(String status) {
        if (!List.of("PENDING_REVIEW", "PENDING_MANAGER").contains(status)) {
            throw ApiException.conflict("recommendation is already " + status);
        }
    }

    private void recordEvent(
            UUID id, String from, String to, Actor actor, String comment, Integer before, Integer after) {
        try {
            jdbc.sql("""
                    INSERT INTO app.recommendation_event
                        (recommendation_id, from_status, to_status, actor, actor_roles, comment,
                         quantity_before, quantity_after)
                    VALUES (:id, :from, :to, :actor, CAST(:roles AS jsonb), :comment, :before, :after)
                    """)
                    .param("id", id)
                    .param("from", from)
                    .param("to", to)
                    .param("actor", actor.username())
                    .param("roles", objectMapper.writeValueAsString(actor.roles()))
                    .param("comment", comment)
                    .param("before", before)
                    .param("after", after)
                    .update();
        } catch (JsonProcessingException exception) {
            throw new IllegalStateException("recommendation event roles could not be serialized", exception);
        }
    }

    private Map<String, Object> state(Map<String, Object> recommendation) {
        var state = new java.util.LinkedHashMap<String, Object>();
        for (String key : List.of("status", "quantity", "totalValue", "endorsedBy", "decidedBy", "version")) {
            state.put(key, recommendation.get(key));
        }
        return state;
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value;
    }

    private static void validatePage(int page, int size) {
        if (page < 0 || page > 1_000_000 || size < 1 || size > 500) {
            throw ApiException.badRequest("page must be non-negative and size must be between 1 and 500");
        }
    }
}
